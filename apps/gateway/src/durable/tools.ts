import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import { AgentDoc, defineExtension, hook, NestedCallDoc, ToolTask, type ConversationId, type HookApi, type Registry, type TaskId, type ToolNamespace } from "@earendil-works/pi-durable";
import { renderToolSignature } from "@earendil-works/pi-codemode";
import { createToolDeferralCatalog } from "@mage/shared/tool-deferral";
import { DURABLE_MAIN_SESSION_ID, type ExtensionAgentTool, type ExtensionAgentToolContext, type ExtensionRunInfo, type LeadModel, type McpAppViewReference, type PrivateThreadScope } from "@mage/shared";
import { leadAgent } from "../agent-management/lead-models.js";
import { isSafeChatProjectId } from "../chat-projects/store.js";
import { getAgent, loadConfig } from "../config/index.js";
import { durableAgentEligible, durableModeFor } from "../durable-mode/resolve.js";
import { requireActorExecution, type ExtensionRuntime } from "../extensions/runtime.js";
import { createSubagentToolScope } from "../extensions/subagent-tool-scope.js";
import { executeExtensionAgentTool, getExtensionAgentTools } from "../extensions/tools.js";
import { oneLine } from "../history/condense.js";
import { getMcpAppView, mageFileView } from "../mcp-apps/capture.js";
import { withRoomFileSource } from "./room-file-source.js";
import { snapshotRunFiles, type RunFileSource } from "./run-files.js";
import type { AgentRunsService } from "./agent-runs.js";
import { roomFileTools, roomNotesTool } from "../rooms/file-tools.js";
import type { RuntimeTool } from "../runtime-tools/server.js";
import type { RoomStore } from "../rooms/store.js";
import { canUseRooms } from "../rooms/access.js";
import { executeUserRoomTool, userRoomToolGroup, userRoomTools } from "../rooms/user-tools.js";
import type { AskableAgent } from "./agent-runs.js";
import { durableCoreTools, executeDurableCoreTool } from "./core-tools.js";
import { memoryToolDefinitions } from "./memory-tools.js";
import { durableExtensionEnv } from "./env.js";
import { ContainerExecutionEnv } from "./sandbox/container-env.js";
import { sandboxWorkdir } from "./sandbox/launch.js";
import { mainPrincipal } from "./principal.js";
import { getConversationFiles } from "../media/conversation-files.js";
import { claimToolDescriptor, defineGatewayTool, gatewayToolResult } from "./tool-definition.js";
import { TURN_PLAN, turnPlanNudge } from "./turn-plan.js";

type ReplyTarget = NonNullable<ReturnType<AgentRunsService["replyTarget"]>>;

/** `send_file` in an agent run: the file joins the reply, with the limits of a request file. */
async function attachToReply(args: unknown, reply: ReplyTarget, folder: { hostPath: string; runtimePath: string }, agentId: string, signal?: AbortSignal) {
  const requested = (args as { path?: unknown } | undefined)?.path;
  if (typeof requested !== "string" || !requested.trim()) return { isError: true, error: "Provide a file path." };
  if (reply.refusal) return { isError: true, error: reply.refusal };
  // A sandboxed agent names the file inside its sandbox.
  const file = requested.startsWith(`${folder.runtimePath}/`) ? folder.hostPath + requested.slice(folder.runtimePath.length) : requested;
  try {
    const [snapshot] = await snapshotRunFiles([file], { workspace: folder.hostPath, conversationFiles: folder.hostPath, sandboxRequired: false, signal },
      { agentId, userId: reply.userId });
    await reply.attach(snapshot!);
    return "File attached to your reply";
  } catch (error) {
    return { isError: true, error: error instanceof Error ? error.message : "Could not attach the file." };
  }
}

/** A relative path names a conversation file when one exists there. The result is a path that the agent can read. */
async function conversationFilePath(requested: unknown, folder: { hostPath: string; runtimePath: string }) {
  if (typeof requested !== "string" || !requested.trim() || path.isAbsolute(requested)) return requested;
  const candidate = path.join(folder.hostPath, requested);
  if (path.relative(folder.hostPath, candidate).startsWith(`..${path.sep}`)) return requested;
  const isFile = await fs.stat(candidate).then((stat) => stat.isFile(), (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
    // The system message holds the host path, which a sandboxed agent must not see.
    throw new Error(`Could not read ${requested} in the conversation files folder.`);
  });
  return isFile ? path.join(folder.runtimePath, requested) : requested;
}

export class DurableAccessDenied extends Error {
  constructor(message = "Agent access denied") { super(message); }
}

/** The extension of a private thread refuses it. */
export class ThreadScopeRefused extends DurableAccessDenied {}

/** `session_history` in a room. With `ownerHistory`, the room owner's direct chat and private threads are open too. */
function roomHistoryDescription(parameters: ExtensionAgentTool["parameters"], ownerHistory: boolean) {
  const id = ownerHistory ? "r_<n> or m_<n>" : "r_<n>";
  return {
    description: (ownerHistory ? "Read-only history for this room and the conversations that its owner opened to it." : "Read-only history for this room only.") +
      " List the room, search with a case-insensitive substring and role/date filters, or read by r_<n> message IDs. Use from/to for an inclusive range, around+n for neighbors, or full for one message. Follow more: lines to continue." +
      (ownerHistory ? " The room owner opened their own conversations with you: their direct chat is durable-main and their private threads are thread:<id>. list and search include them. Their message IDs are m_<n>, and a read of one needs `session`. Room members can see your replies, so think before you repeat private content. A turn from an external channel has no access to them." : ""),
    parameters: {
      ...parameters,
      properties: {
        ...parameters.properties as Record<string, unknown>,
        session: { type: "string", description: ownerHistory
          ? "Optional room:<roomId>, durable-main or thread:<id> reference. A read without it means this room."
          : "Optional room:<roomId> reference. Defaults to this room." },
        from: { type: "string", description: `read: first ${id} message ID, inclusive` },
        to: { type: "string", description: `read: last ${id} message ID, inclusive` },
        around: { type: "string", description: `read: center ${id} message ID` },
        full: { type: "string", description: `read: expand the text of one ${id} message ID` },
      },
    },
  };
}

export function createDurableTools(
  agentId: string,
  runtime: ExtensionRuntime,
  registry: Registry,
  ownerOf: (id: ConversationId) => string | undefined,
  sessionRef: (id: ConversationId) => string,
  isBackground: (id: ConversationId) => boolean,
  isPersonal: (id: ConversationId) => boolean,
  deviceTurnToken: (id: ConversationId) => string | undefined,
  roomMembership: (id: ConversationId) => boolean | undefined,
  onInterrupted: () => void,
  sessionHistory: (id: ConversationId, args: unknown, background: boolean) => Promise<unknown>,
  rooms?: RoomStore,
  teamMembership?: (id: ConversationId) => boolean | undefined,
  /** Whether the running turn includes an input no person typed (extension input, subagent report). */
  runHasNonHumanInput?: (id: ConversationId) => Promise<boolean>,
  reportConversationRef?: (id: ConversationId) => Promise<string | undefined>,
  containerEnvironment?: (id: ConversationId) => Promise<ContainerExecutionEnv | undefined>,
  memoryTool?: (id: ConversationId, name: string, args: unknown) => Promise<unknown>,
  askAgent?: (id: ConversationId, args: unknown, callId: string, signal: AbortSignal | undefined, fileAccess: RunFileSource) => Promise<unknown>,
  askableFor?: (id: ConversationId) => Promise<readonly AskableAgent[] | undefined>,
  /** The agent that asked for this run with ask_agent. */
  askedBy?: (id: ConversationId) => Promise<string | undefined>,
  /** Set in an agent run: `send_file` attaches to the reply of that run. */
  replyTarget?: (id: ConversationId) => Promise<ReplyTarget | undefined>,
  closeThread?: (id: ConversationId, args: unknown) => Promise<unknown>,
  /** The member who started the running room turn. */
  roomRequester?: (id: ConversationId) => Promise<string | undefined>,
  openLoopsReader?: (id: ConversationId) => Promise<{ userId: string; roomId?: string } | undefined>,
  /** Whether a room conversation can also read the direct chat and private threads of the room owner. */
  ownerHistory?: (id: ConversationId) => boolean,
  /**
   * The scope of a private thread of an extension. Throws `DurableAccessDenied` when the extension refuses it. While a
   * turn runs, its model and thinking level are those of the turn. With `next`, they are those of the next turn.
   */
  checkThreadScope?: (id: ConversationId, next?: boolean) => Promise<PrivateThreadScope | undefined>,
  toolTurn?: (id: ConversationId) => Promise<ExtensionRunInfo["turn"]>,
) {
  /** The user's Main and private threads. A room-bound channel thread is personal too, but has a membership. */
  const mayCloseThreads = (id: ConversationId) => isPersonal(id) && roomMembership(id) === undefined;

  async function authority(id: ConversationId, next = false) {
    const owner = ownerOf(id);
    const session = sessionRef(id);
    const agent = getAgent(agentId);
    const room = roomMembership(id);
    const team = room ?? teamMembership?.(id);
    if (!agent || (team === undefined
      ? owner === undefined || !await durableModeFor(owner === "local" ? undefined : owner, agent)
      : !team || !durableAgentEligible(agent))) {
      throw new DurableAccessDenied();
    }
    const scope = await checkThreadScope?.(id, next);
    const config = loadConfig();
    const sessionId = sessionRef(id);
    const background = isBackground(id);
    const shared = team === true && !background;
    const sandboxed = agent.sandbox?.enabled === true;
    const caller = await askedBy?.(id);
    // Set for a sandboxed agent in a thread with a sandbox scope: that thread keeps its files to itself.
    const project = sandboxed ? scope?.sandbox : undefined;
    const principal = team
      ? mainPrincipal(agentId, "local", config, background, sessionId, sandboxed, caller)
      : { ...mainPrincipal(agentId, owner!, config, background, DURABLE_MAIN_SESSION_ID, sandboxed, caller), sessionId };
    if (project) principal.conversationFiles = getConversationFiles(agentId, sessionId, principal.userId, true);
    if (principal.background) {
      await requireActorExecution(agentId, config, principal.userId, principal).catch(() => { throw new DurableAccessDenied(); });
    }
    const legacyHistoryEnabled = !shared && isPersonal(id) && config.sessionHistory?.enabled !== false &&
      runtime.isEnabled("sessionHistory", config) && agent.extensions?.sessionHistory?.enabled !== false;
    const roomId = room && sessionId.startsWith("room:") ? sessionId.slice("room:".length) : "";
    const roomProject = rooms && owner !== undefined && isSafeChatProjectId(roomId) ? rooms.projectAccess(roomId, owner, agentId, sandboxed ? "container" : "host") : undefined;
    // The chat's user only: a Main or private thread. A room-bound channel thread is also personal, but has a room scope.
    const userId = owner === "local" ? undefined : owner;
    const userRooms = rooms && owner !== undefined && team === undefined && !background && isPersonal(id) && canUseRooms(userId)
      ? { rooms, userId: owner } : undefined;
    // A thread can be deleted during the waits above. Without its mapping, its conversation reads as Main.
    if (ownerOf(id) !== owner || sessionRef(id) !== session) throw new DurableAccessDenied();
    // A thread of an extension can have its own model. All that follows takes the agent from here.
    const lead: LeadModel | undefined = scope && {
      ...(scope.model && { model: scope.model }), ...(scope.thinking && { thinking: scope.thinking }),
    };
    return {
      agent: lead ? leadAgent(agent, lead.model, lead.thinking) : agent,
      config, principal, legacyHistoryEnabled, roomProject, room, shared, userRooms, project, lead,
    };
  }

  async function describe(id: ConversationId, next = false) {
    const { agent, config, principal, legacyHistoryEnabled, roomProject, room, shared, userRooms } = await authority(id, next);
    const descriptors = await getExtensionAgentTools(agent, config, runtime, principal.userId, { ...principal, env: durableExtensionEnv(agent, config) });
    const names = new Set(["read", "write", "edit", "bash", "tool_search", "codemode", "topics_get", "topics_update", "memory_keeper_run", "plan_get", "plan_update", TURN_PLAN]);
    // Not in a room, and not for an agent with nobody to ask and no run of its own.
    const canAsk = !!askAgent && descriptors.some(({ extensionId }) => extensionId === "agentConversations") &&
      !!await askableFor?.(id).catch(() => undefined);
    const all: Array<Omit<ExtensionAgentTool, "execute"> & { extensionId: string; extensionDescription?: string; kind: "extension" | "core" | "room" | "userRooms" }> = [
      ...(userRooms ? userRoomTools : []).map((tool) => ({ ...tool, ...userRoomToolGroup, kind: "userRooms" as const })),
      ...(roomProject ? [...roomFileTools, roomNotesTool] : []).map((tool) => ({ ...tool, kind: "room" as const, extensionId: "roomFiles" })),
      ...descriptors.filter(({ extensionId }) =>
        !(shared && extensionId === "deviceTools") &&
        !(extensionId === "agentConversations" && !canAsk) &&
        runtime.isEnabled(extensionId, config) && agent.extensions?.[extensionId]?.enabled !== false)
        .map((tool) => {
          const descriptor = { ...tool, kind: "extension" as const };
          if (tool.extensionId !== "sessionHistory" || tool.name !== "session_history") return descriptor;
          if (room) return { ...descriptor, ...roomHistoryDescription(tool.parameters, !!ownerHistory?.(id)) };
          if (legacyHistoryEnabled) descriptor.description += " Older chats from before Durable are in legacy_history.";
          return descriptor;
        }),
      ...durableCoreTools(config, legacyHistoryEnabled, mayCloseThreads(id))
        .map((tool) => ({ ...tool, kind: "core" as const, extensionId: "core", core: true })),
    ];
    return all.map(({ name, description, parameters, outputSchema, extensionId, kind, core, namespace, extensionDescription, mcp }) => claimToolDescriptor(
      { name, description, parameters, outputSchema, extensionId, kind, core, namespace, extensionDescription, mcp }, names,
    ));
  }

  type Descriptor = Awaited<ReturnType<typeof describe>>[number];
  type Registered = Descriptor & { deferred: boolean };
  const registered = new Map<string, Registered[]>();

  async function execute(id: ConversationId, tool: Descriptor, args: unknown, {
    callId, signal, emitProgress, sandboxFileAccess, inheritedBackground,
  }: {
    callId: string;
    signal?: AbortSignal;
    emitProgress?: ExtensionAgentToolContext["emitProgress"];
    sandboxFileAccess?: () => ReturnType<ContainerExecutionEnv["fileAccess"]> | undefined;
    inheritedBackground?: boolean;
  }) {
    const { agent, config, principal, legacyHistoryEnabled, roomProject, room, shared, userRooms, project } = await authority(id);
    const { kind, canonicalName, extensionId } = tool;
    const mayWrite = () => roomMembership(id) === true && !signal?.aborted;
    async function attachToRoom(input: unknown) {
      try {
        return await withRoomFileSource(await input, {
          workspace: agent.workspaceDir ?? agent.workspace,
          conversationFiles: principal.conversationFiles.hostPath,
          sandbox: sandboxFileAccess?.(),
          sandboxRequired: agent.sandbox?.enabled === true,
          signal,
        }, (source, name) => roomProject!.attach(source, name, mayWrite, signal));
      } catch (error) {
        return { isError: true, error: error instanceof Error ? error.message : "Could not attach the file." };
      }
    }
    if (kind === "userRooms") {
      if (!userRooms) return { isError: true, error: "Tool is no longer available." };
      signal?.throwIfAborted();
      return executeUserRoomTool(canonicalName, args, { ...userRooms, agent, config });
    }
    if (kind === "room") {
      if (!roomProject) return { isError: true, error: "Tool is no longer available." };
      signal?.throwIfAborted();
      if (canonicalName === "room_file_attach") return attachToRoom(args);
      return roomProject.execute(canonicalName, args, agent.name, mayWrite);
    }
    if (kind === "core") {
      if (canonicalName === "legacy_history" && !legacyHistoryEnabled) {
        return { isError: true, error: "Tool is no longer available." };
      }
      if (canonicalName === "thread_close") {
        if (!closeThread || !mayCloseThreads(id)) return { isError: true, error: "Tool is no longer available." };
        signal?.throwIfAborted();
        return closeThread(id, args);
      }
      const instructionEdit = canonicalName === "agent_update_instructions" || canonicalName === "shared_update_system_file";
      if (instructionEdit && shared && config.extensions?.multiUser?.enabled !== true) {
        throw new Error("Instruction changes require a human chat requester.");
      }
      const reply = canonicalName === "send_file" ? await replyTarget?.(id) : undefined;
      if (reply) return attachToReply(args, reply, principal.conversationFiles, agent.id, signal);
      if (canonicalName === "send_file" && roomProject) {
        signal?.throwIfAborted();
        // The room file takes the basename of the path: `title` does not apply.
        return attachToRoom(conversationFilePath((args as { path?: unknown } | undefined)?.path, principal.conversationFiles)
          .then((file) => ({ path: file })));
      }
      const nonHumanInput = instructionEdit ? await runHasNonHumanInput?.(id) : undefined;
      return executeDurableCoreTool(canonicalName, args, config, { ...principal, nonHumanInput }, agent.id, callId, signal);
    }
    if (!runtime.isEnabled(extensionId, config) || agent.extensions?.[extensionId]?.enabled === false) {
      return { isError: true, error: "Tool is no longer available." };
    }
    if (extensionId === "agentConversations" && canonicalName === "ask_agent") {
      if (!askAgent) return { isError: true, error: "Tool is no longer available." };
      // No abort check here: the service uses the signal to end only the wait.
      try {
        return await askAgent(id, args, callId, signal, {
          workspace: agent.workspaceDir ?? agent.workspace,
          conversationFiles: principal.conversationFiles.hostPath,
          sandbox: sandboxFileAccess?.(),
          sandboxRequired: agent.sandbox?.enabled === true,
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        return { isError: true, error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (extensionId === "sessionHistory" && canonicalName === "session_history") {
      signal?.throwIfAborted();
      return sessionHistory(id, args, !!inheritedBackground);
    }
    const sandboxFiles = sandboxFileAccess?.();
    if (agent.sandbox?.enabled && !sandboxFiles) return { isError: true, error: "Sandbox container is unavailable." };
    // The Harness may have resolved a container before the current config was read.
    const sandboxed = sandboxFiles !== undefined || agent.sandbox?.enabled === true;
    const environment = sandboxed && containerEnvironment ? () => containerEnvironment(id) : undefined;
    // A background call can outlive its turn, and the live run can then belong to another member.
    const requesterTool = (extensionId === "canvas" && canonicalName !== "dashboard_delete") || extensionId === "openLoops";
    const roomUserId = room && requesterTool &&
      config.extensions?.multiUser?.enabled && !inheritedBackground && !principal.background
      ? await requesterWithAccess(id, config) : undefined;
    const { found, result } = await executeExtensionAgentTool(
      agent, canonicalName, args, config, runtime, principal.sessionId, principal.userId,
      emitProgress, signal,
      { ...principal, sandboxFiles, env: durableExtensionEnv(agent, config), toolCallId: callId, expectedExtensionId: extensionId,
        roomUserId,
        ...(inheritedBackground ? { background: true } : { deviceTurnToken: deviceTurnToken(id) }),
        ...((extensionId === "webhooks" || extensionId === "subagents" || extensionId === "openLoops") && { reportConversationRef: await reportConversationRef?.(id) }),
        ...(extensionId === "subagents" && {
          reportConversationOwner: ownerOf(id),
          subagent: { sandboxed, environment, ...(sandboxed && { cwd: sandboxWorkdir(project), isolated: !!project }), parentTools: (mode: "sync" | "async") => inheritedTools(id, mode === "async", environment, signal) },
        }),
        ...(await runHasNonHumanInput?.(id) ? { nonHumanInput: true } : {}),
        ...(extensionId === "projects" && { turn: await toolTurn?.(id) }),
        // A background call can outlive its turn, so it has no person.
        ...(["open_loops_list", "open_loops_withdraw", "open_loops_tag"].includes(canonicalName) && !inheritedBackground &&
          { openLoopsReader: await openLoopsReader?.(id) }) },
    );
    return found ? result : { isError: true, error: "Tool is no longer available." };
  }

  /** Without agent access, a requester would lose the dashboards shared with everyone. */
  async function requesterWithAccess(id: ConversationId, config: ReturnType<typeof loadConfig>) {
    const userId = await roomRequester?.(id);
    return userId && await requireActorExecution(agentId, config, userId).then(() => userId, () => undefined);
  }

  async function checkCall(id: ConversationId, descriptor?: Descriptor) {
    if (roomMembership(id) === false) return { block: "Room agent membership changed." };
    const { agent, config, principal } = await authority(id);
    await requireActorExecution(agent.id, config, principal.userId, principal);
    if (descriptor && !(await describe(id)).some(({ canonicalName, extensionId, kind }) =>
      canonicalName === descriptor.canonicalName && extensionId === descriptor.extensionId && kind === descriptor.kind)) {
      return { block: "Tool is no longer available." };
    }
    return { agent };
  }

  function inheritedTools(
    id: ConversationId, background: boolean,
    environment: (() => Promise<ContainerExecutionEnv | undefined>) | undefined,
    parentSignal?: AbortSignal,
  ) {
    return createSubagentToolScope(
      async () => (await describe(id)).filter(({ kind }) => kind === "extension"),
      async (tool, args, call) => {
        const signal = !background && parentSignal ? AbortSignal.any([parentSignal, call.signal]) : call.signal;
        const { block } = await checkCall(id, tool);
        if (block) return { isError: true, error: block };
        signal.throwIfAborted();
        const env = await environment?.().catch(() => undefined);
        if (environment && !env) return { isError: true, error: "Sandbox container is unavailable." };
        return execute(id, tool, args, {
          callId: call.toolCallId, signal, inheritedBackground: background,
          sandboxFileAccess: () => env?.fileAccess(withAbortSignal(signal, BACKGROUND_CONTEXT)),
        });
      },
      background,
    );
  }

  async function runtimeTools(
    id: ConversationId,
    emitProgress: (id: string, event: Parameters<NonNullable<ExtensionAgentToolContext["emitProgress"]>>[0]) => void,
  ) {
    const { principal } = await authority(id);
    const descriptors = await describe(id);
    const { tools: metadata } = createToolDeferralCatalog(descriptors.filter(({ kind }) => kind !== "room"));
    // The Lead of a project must always see these tools, however large the other direct tools are.
    const leadThread = descriptors.some((tool) => tool.extensionId === "projects" && tool.canonicalName === "project_task");
    const leadTool = ({ extensionId, canonicalName }: Descriptor) => extensionId === "projects"
      ? canonicalName === "project_task" || canonicalName === "project_memory"
      : extensionId === "subagents" && canonicalName === "subagent";
    // Memory tools run in the gateway, not through an extension descriptor. Background runs keep none.
    const memoryTools: RuntimeTool[] = memoryTool && !isBackground(id) ? memoryToolDefinitions.map((def): RuntimeTool => ({
      name: def.name, description: def.description, inputSchema: def.parameters, hidden: true,
      async call(args, _callId, signal) {
        const { block } = await checkCall(id);
        if (block) throw new Error(block);
        signal.throwIfAborted();
        try {
          const result = await memoryTool(id, def.name, args);
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch (error) {
          return { content: [{ type: "text", text: error instanceof Error ? error.message : "Memory tool failed." }], isError: true };
        }
      },
    })) : [];
    return {
      tools: [...descriptors.map((tool): RuntimeTool => {
        const meta = metadata.get(tool.name);
        return {
          name: tool.name, description: tool.description, inputSchema: tool.parameters,
          deferred: meta?.exposure === "deferred",
          pinned: leadThread && leadTool(tool),
          group: meta?.namespace?.aliases?.[0] ?? tool.extensionId,
          aliases: meta?.namespace && [meta.namespace.name, ...meta.namespace.aliases ?? []],
          hidden: tool.extensionId === "taskLifecycle",
          view: tool.kind === "core" && tool.canonicalName === "send_file" ? mageFileView
            : tool.mcp?.ui?.resourceUri ? { server: tool.mcp.server, tool: tool.mcp.tool, resourceUri: tool.mcp.ui.resourceUri } : undefined,
          async call(args, callId, signal) {
            const { block } = await checkCall(id, tool);
            if (block) throw new Error(block);
            signal.throwIfAborted();
            const result = await execute(id, tool, args, {
              callId, signal, emitProgress: (event) => { if (!signal.aborted) emitProgress(callId, event); },
            });
            const { output, isError } = gatewayToolResult(result);
            return { content: output, isError };
          },
        };
      }), ...memoryTools],
      resultView: (callId: string) => getMcpAppView({ ...principal, agentId }, callId),
    };
  }

  async function extensions(id: ConversationId, next = false) {
    const { agent } = await authority(id, next);
    const descriptors = await describe(id, next);
    const catalog = createToolDeferralCatalog(descriptors.filter(({ kind }) => kind !== "room"), agent.toolDeferral, { codemode: agent.codemode });
    const groups = new Map<string, { namespace: ToolNamespace; tools: Registered[] }>();
    for (const tool of descriptors) {
      const meta = catalog.tools.get(tool.name);
      const key = meta?.namespace?.name ?? tool.extensionId;
      const group = groups.get(key) ?? {
        namespace: { name: key, description: meta?.namespace?.description ?? tool.extensionDescription ?? "", instructions: meta?.namespace?.instructions },
        tools: [],
      };
      group.tools.push({ ...tool, deferred: meta?.exposure === "deferred" });
      groups.set(key, group);
    }
    const installed = [...groups.values()].map(({ namespace, tools: descriptors }) => {
      // A change to a descriptor must leave other conversations' selections intact.
      const name = "mage-tools-" + createHash("sha256").update(JSON.stringify({ namespace, descriptors })).digest("hex");
      const existing = registry.snapshot().extension(name);
      if (existing) return existing;
      const extension = defineExtension({
        name,
        namespace,
        tools: descriptors.map((tool) => defineGatewayTool(tool, async (args, api, context) => {
          let reportedProgress = false;
          let acceptingProgress = true;
          try {
            return await execute(api.conversationId, tool, args, {
              callId: api.callId, signal: context.abortSignal,
              emitProgress: ({ label }) => {
                if (!acceptingProgress) return;
                reportedProgress = true;
                const progress = [...oneLine(label)].slice(0, 100).join("");
                void api.details({ progress }, context).catch(() => undefined);
              },
              sandboxFileAccess: () => api.env instanceof ContainerExecutionEnv ? api.env.fileAccess(context) : undefined,
            });
          } catch (error) {
            acceptingProgress = false;
            // A thrown tool has no result details to replace the running details.
            if (reportedProgress) await api.details({}, context).catch(() => undefined);
            throw error;
          } finally {
            acceptingProgress = false;
          }
        })),
      });
      registered.set(name, descriptors);
      registry.install(extension);
      return extension;
    });
    return { installed, summary: catalog.summary };
  }

  async function selectedDescriptors(api: HookApi, context: Context) {
    const selected = (await api.snapshot(AgentDoc, api.conversationId, context))?.extensions;
    return Array.isArray(selected) ? selected.flatMap((name) => registered.get(name) ?? []) : [];
  }

  // Durable keeps nested results out of the transcript. The parent records their public trace.
  type NestedCall = {
    task: TaskId; id: string; name: string; startedAt?: number; endedAt: number; view?: McpAppViewReference; preview?: string;
  };
  const nestedCalls = new Map<TaskId, { starts: Map<string, number>; calls: Map<string, NestedCall> }>();
  const gate = defineExtension({
    name: "mage-tool-permission",
    hooks: [hook(ToolTask, {
      async beforeTool(call, api, context) {
        const descriptor = (await selectedDescriptors(api, context)).find(({ name }) => name === call.name);
        const access = await checkCall(api.conversationId, descriptor);
        if (access.block !== undefined) return { block: access.block };
        const { agent } = access;
        if ((call.name === "codemode" && !agent.codemode) || (call.name === "tool_search" && agent.toolDeferral?.enabled === false)) {
          return { block: "Tool is no longer available." };
        }
        if (call.parent) {
          const starts = nestedCalls.get(call.parent.taskId)?.starts;
          if (starts && !starts.has(call.id)) starts.set(call.id, api.now());
        } else if (call.name === "codemode" && !nestedCalls.has(api.taskId)) {
          nestedCalls.set(api.taskId, { starts: new Map(), calls: new Map() });
        }
      },
      async afterTool(call, result, api, context) {
        const endedAt = api.now();
        if (!call.parent && result.diagnostics?.some(({ code }) => code === "interrupted")) onInterrupted();
        const unloaded = result.diagnostics?.some(({ code }) => code === "tool_unavailable");
        const descriptors = await selectedDescriptors(api, context);
        const descriptor = descriptors.find(({ name }) => name === call.name);
        const owner = roomMembership(api.conversationId) === undefined ? ownerOf(api.conversationId) : undefined;
        const userId = owner === "local" ? undefined : owner;
        const view = descriptor && !result.isError && owner !== undefined && getMcpAppView({ agentId, sessionId: sessionRef(api.conversationId), userId }, call.id);
        const hidden = descriptor?.extensionId === "taskLifecycle";
        const parent = call.parent && nestedCalls.get(call.parent.taskId);
        if (parent && !hidden) {
          const startedAt = parent.starts.get(call.id);
          const details = result.details;
          const content = details && typeof details === "object" && "content" in details && Array.isArray(details.content)
            ? details.content : result.output ?? [];
          const text = content.flatMap((block) => block && typeof block === "object" && "type" in block &&
            block.type === "text" && "text" in block && typeof block.text === "string" ? [block.text] : []).join("\n");
          const preview = text.length > 2_000 ? text.slice(0, 2_000) + "…" : text;
          parent.calls.set(call.id, { task: api.taskId, id: call.id, name: call.name, endedAt,
            ...(startedAt !== undefined ? { startedAt } : {}), ...(preview ? { preview } : {}), ...(view ? { view } : {}),
          });
        }
        const nested = nestedCalls.get(api.taskId);
        nestedCalls.delete(api.taskId);
        const settledNested = await Promise.all([...(nested?.calls.values() ?? [])].sort((a, b) => a.task - b.task).map(async ({ task, view, preview, ...row }) => {
          // The nested hook runs before Durable validates structured output.
          const key = row.id.slice(call.id.length + 1);
          const settled = (await api.snapshot(NestedCallDoc, api.taskId, key, context))?.result;
          const isError = settled?.taskId !== task || settled.isError;
          return { ...row, isError, ...(!isError && view ? { view } : {}), ...(!isError && preview ? { preview } : {}) };
        }));
        let projected = !call.parent && (descriptor || settledNested.length) ? {
          ...result,
          // Durable stores persist these identifiers across upgrades.
          details: {
            kind: "yoplai.tool", result: result.details ?? null,
            ...(hidden ? { hidden } : {}),
            ...(view ? { view } : {}),
            ...(settledNested.length ? { nested: settledNested } : {}),
          },
        } : result;
        if (!call.parent && call.name !== TURN_PLAN && sessionRef(api.conversationId) === DURABLE_MAIN_SESSION_ID) {
          const nudge = await turnPlanNudge(api, context);
          if (nudge) projected = { ...projected, diagnostics: [...(projected.diagnostics ?? []), nudge] };
        }
        if (!unloaded && call.name !== "codemode") return projected === result ? undefined : projected;
        const catalog = createToolDeferralCatalog(descriptors.filter(({ deferred }) => deferred));
        const message = {
          role: "toolResult", toolName: call.name, isError: result.isError, details: result.details,
          content: unloaded ? [{ type: "text" as const, text: `Tool ${call.name} not found` }] : result.output,
        };
        const hinted = catalog.hintUnloadedToolResult(message) ?? catalog.hintCodemodeSignatures(message, (name) => {
          const tool = descriptors.find((item) => item.name === name);
          if (tool) return renderToolSignature({ name, inputSchema: tool.parameters, outputSchema: tool.outputSchema });
        });
        if (hinted) return { ...projected, output: hinted.content, diagnostics: projected.diagnostics?.filter(({ code }) => code !== "tool_unavailable") };
        return projected === result ? undefined : projected;
      },
    })],
  });

  return {
    authority, extensions, gate, runtimeTools,
    invisibleNames(selected: readonly string[]) {
      return new Set([TURN_PLAN, ...selected.flatMap((name) => registered.get(name) ?? [])
        .filter(({ extensionId }) => extensionId === "taskLifecycle")
        .map(({ name }) => name)]);
    },
  };
}
