import { DURABLE_MAIN_SESSION_ID, codemodeGuidance, piSystemPrompt, platformName, type AgentConfig, type GatewayConfig } from "@mage/shared";
import { resolveSystemFiles } from "@mage/shared/node/system-files";
import { selfImprovementPrompt } from "../agents/self-improvement.js";
import { ensureWorkspaceFiles, FIRST_RUN_BOOTSTRAP_PROMPT } from "../agents/workspace.js";
import { resolveWorkspaceDir } from "../config/index.js";
import type { ExtensionRuntime } from "../extensions/runtime.js";
import type { AskableAgent } from "./agent-runs.js";
import { MAX_FILE_MB } from "./run-files.js";
import { durableExtensionEnv } from "./env.js";
import { hopLines, type AgentHops } from "./hop-limit.js";
import type { mainPrincipal } from "./principal.js";

export const activityInstructions = "## Activity labels\n" +
  "Before each tool call, or before a batch of parallel tool calls, write one plain-text line starting with `» ` describing what you are doing in 3 to 7 words using a present-participle phrase (e.g. `» Reading the chat styles`, `» Checking open pull requests`). Put it on its own line with no bold, list marker, code block, or trailing punctuation. Match the user's language. Never write a `» ` line before your final answer.";

const turnPlanInstructions = [
  "## Turn plan",
  "Call `turn_plan` directly before the first action of a multi-step task (edits plus commands, or three or more steps). Use a top-level call outside Code Mode.",
  "Send the full checklist on each update. Keep exactly one step `in_progress` while working and leave none `in_progress` at the end.",
  "Add a short step `note` when a mid-task user message changes that step. If a step may be unfinished, for example after a restart, set it to `attention` with a short note and leave it out of completed steps.",
  "Single-command answers and plain conversation need no plan. Use `plan_update` for long-lived goals and `turn_plan` for this turn's steps.",
].join("\n");

function agentLine({ id, name, role }: AskableAgent) {
  return `- ${id}: ${name}${role ? `, ${role}` : ""}`;
}

/** The agents of a room that the reader can mention, followed by the hop rule. */
export function roomAgentsBlock(agents: readonly AskableAgent[], limit: number) {
  return [
    "<room_agents>",
    "These agents are in this room. To ask one, write @ and its id in your message. It answers in the room.",
    "If it already works here, it reads your message in that run.",
    ...agents.map(agentLine),
    "Only your final message is posted. Put the mention there, with all that the agent needs.",
    "To write about an agent without asking it, use its name without @.",
    "When the agents that you asked are done, you get one message and can go on.",
    "</room_agents>",
    "",
    hopsBlock({ limit, pairs: [] }),
  ].join("\n");
}

/** The agents block of the prompt, followed by the hop rule. */
export function askAgentsBlock(agents: readonly AskableAgent[], hops: AgentHops) {
  return [
    "<available_agents>",
    "You can ask these agents for help with ask_agent.",
    "When the user writes @ and one of these ids, bring that agent in with ask_agent. If you think that asking it will not help, say why and ask the user to confirm first. Never ignore a mention silently.",
    "Use mode sync for a short answer that you need now. Use mode async for long work: say who you asked, end your turn, and one later message brings all reports.",
    ...agents.filter((agent) => !agent.gateway).map(agentLine),
    ...[...new Set(agents.flatMap(({ gateway }) => gateway ? [gateway] : []))].flatMap((gateway) => [
      `These agents run on another computer, ${gateway}. They can't open files from here. Attach the files they need with \`files\`, up to ${MAX_FILE_MB} MB each.` +
        (agents.some((agent) => agent.gateway === gateway && agent.needsApproval)
          ? " The user must approve each request to them. The answer can take up to 1 hour." : ""),
      ...agents.filter((agent) => agent.gateway === gateway).map(agentLine),
    ]),
    "</available_agents>",
    "",
    hopsBlock(hops),
  ].join("\n");
}

function hopsBlock(hops: AgentHops) {
  return [
    "<agent_hops>",
    "A hop is one message to another agent and its reply.",
    `You can go back and forth with the same agent ${hops.limit} ${hops.limit === 1 ? "time" : "times"} in one conversation.`,
    ...hopLines(hops),
    "After the last hop, don't ask that agent again. Answer with what you have and say what is missing.",
    "</agent_hops>",
  ].join("\n");
}

export function durablePromptContributions(
  agent: AgentConfig, config: GatewayConfig, principal: ReturnType<typeof mainPrincipal>, runtime: ExtensionRuntime, shared: boolean,
) {
  return runtime.getPromptContributions(agent, config, principal.userId, { ...principal, env: durableExtensionEnv(agent, config) }, shared ? "deviceTools" : undefined);
}

export async function durableInstructions(
  agent: AgentConfig,
  config: GatewayConfig,
  principal: ReturnType<typeof mainPrincipal>,
  runtime: ExtensionRuntime,
  shared: boolean,
  deferralSummary?: string,
  room?: { files: string; instructions?: string; notes: string; agents?: string },
  agentsBlock?: string,
  drawing?: string,
) {
  const workspaceDir = resolveWorkspaceDir(agent.workspaceDir ?? agent.workspace);
  const firstRun = await ensureWorkspaceFiles(workspaceDir);
  const [files, contributions] = await Promise.all([
    resolveSystemFiles({ workspaceDir, systemFiles: agent.system_files }),
    durablePromptContributions(agent, config, principal, runtime, shared),
  ]);
  return [
    piSystemPrompt(platformName(config.branding)),
    ...files.map(({ content }) => content),
    // Before the text of the extensions, which changes: the prompt cache holds up to here.
    drawing,
    firstRun && FIRST_RUN_BOOTSTRAP_PROMPT,
    ...contributions,
    selfImprovementPrompt(agent),
    `Conversation files: ${principal.conversationFiles.runtimePath}. Download and edit files here; ` + (room
      ? "Share results with room_file_create or room_file_attach. send_file also adds the file to the room files."
      : "use send_file to share the result with the user."),
    room?.instructions && `## Room instructions\n${room.instructions}`,
    room?.notes && `## Room notes\n${room.notes}`,
    room?.files && `## Room files\n${room.files}`,
    agent.codemode && codemodeGuidance(),
    deferralSummary,
    agentsBlock,
    room?.agents,
    principal.sessionId === DURABLE_MAIN_SESSION_ID && turnPlanInstructions,
    "User messages carry a [from <name> via web] header.",
    activityInstructions,
  ].filter(Boolean).join("\n\n");
}
