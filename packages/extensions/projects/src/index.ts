import path from "node:path";
import type { AgentConfig, Extension, ExtensionAgentTool, ExtensionContext } from "@mage/shared";
import { checkProjectFolder } from "@mage/shared/node/project-folder";
import { z } from "zod";
import { projectAccount, projectOwner, type RunContext } from "./access.js";
import { checkNotes, createProjectStore, MAX_TITLE, type Project, type ProjectStore } from "./store.js";
import { assertLocalMachine, prepareFolder, readRepoUrl, resolveFolder } from "./workspace.js";

const LEAD = "project-lead";
const ProjectsExtensionConfigSchema = z.object({ enabled: z.boolean().optional() }).passthrough();

let context: ExtensionContext | undefined;
let store: ProjectStore | undefined;

function running() {
  if (!context || !store) throw new Error("Projects extension not started");
  return { context, store };
}

const optedOut = (agent: AgentConfig) => agent.extensions?.projects?.enabled === false;
const chatLink = (project: Project) => `/chat/${project.leadAgentId}?thread=${project.threadId}`;
const summary = (project: Project) => ({ ...project, link: chatLink(project) });

/** The project whose own thread this run is in, with the lead agent and the owner of the run. */
async function threadProject(agent: AgentConfig, owner: string, sessionId: string | undefined) {
  if (!sessionId?.startsWith("thread:")) return undefined;
  return (await running().store.list(owner)).find((project) =>
    project.leadAgentId === agent.id && `thread:${project.threadId}` === sessionId);
}

const inputs = {
  project_create: z.object({
    title: z.string().trim().min(1).max(MAX_TITLE),
    folder: z.string().trim().min(1).optional(),
    lead: z.string().trim().min(1).optional(),
    goal: z.string().trim().optional(),
    machine: z.string().optional(),
  }).strict(),
  project_list: z.object({ includeArchived: z.boolean().optional() }).strict(),
  project_get: z.object({ project: z.string().optional() }).strict(),
  project_archive: z.object({ project: z.string().optional(), archived: z.boolean().optional() }).strict(),
  project_memory: z.object({ action: z.enum(["add_rule", "remove_rule", "set_notes"]), text: z.string() }).strict(),
};
type ToolName = keyof typeof inputs;

function checkLead(leadId: string): AgentConfig {
  const { context } = running();
  const lead = context.getAgent(leadId);
  if (!lead || !context.isAgentActive(leadId)) throw new Error(`The lead agent "${leadId}" does not exist or is not active.`);
  if (optedOut(lead)) throw new Error(`The agent "${leadId}" has Projects turned off. Choose another lead.`);
  if (lead.sandbox?.enabled && !lead.sandbox.durable) {
    throw new Error(`The agent "${leadId}" runs in a sandbox without sandbox.durable: true, so it cannot lead a project. Set it, or choose another lead.`);
  }
  return lead;
}

/** A sandbox mounts the folder, so it must stay apart from the data of Mage. Checked before anything is created. */
function checkSandboxFolder(folder: string): void {
  const { context } = running();
  checkProjectFolder(folder, {
    dataDir: context.getDataDir(),
    workspaces: context.getConfig().agents.map((agent) => context.resolveWorkspaceDir(agent)),
  });
}

async function createProject(input: z.infer<typeof inputs.project_create>, owner: string, chatAgentId: string) {
  const { context, store } = running();
  const machine = input.machine ?? "local";
  assertLocalMachine(machine);
  const notes = input.goal ? `Goal: ${input.goal}\n` : "";
  checkNotes(notes);
  const leadAgentId = input.lead ?? LEAD;
  if (leadAgentId === LEAD) await context.ensureProjectLead!({ agentId: chatAgentId });
  const lead = checkLead(leadAgentId);
  if (lead.sandbox?.enabled && input.folder !== undefined) checkSandboxFolder(resolveFolder(machine, input.folder));
  const projectDir = input.folder === undefined ? undefined : await prepareFolder(machine, input.folder);
  const repoUrl = projectDir === undefined ? undefined : await readRepoUrl(machine, projectDir);
  let threadId: string;
  try {
    threadId = await context.createPrivateThread!(leadAgentId, owner, { title: input.title, hiddenFromSidebar: true });
  } catch (error) {
    if (error instanceof Error && error.message === "Agent not found") {
      throw new Error(`You cannot use the agent "${leadAgentId}" as lead. Choose another lead.`);
    }
    throw error;
  }
  const project = await store.create(
    { title: input.title, leadAgentId, threadId, owner, machine, projectDir, repoUrl },
    notes,
  );
  context.notifySidebarChanged?.(owner);
  return summary(project);
}

async function runTool(name: ToolName, args: unknown, owner: string, agent: AgentConfig, sessionId?: string) {
  // First, before any registry read: a refused create reads nothing.
  if (name === "project_create") return createProject(inputs.project_create.parse(args), owner, agent.id);
  const { store } = running();
  const own = await threadProject(agent, owner, sessionId);
  const idOf = (project?: string) => {
    const id = project ?? own?.id;
    if (!id) throw new Error("Give the project ID. project_list shows your projects.");
    return id;
  };
  if (name === "project_list") {
    const { includeArchived } = inputs.project_list.parse(args);
    return (await store.list(owner)).filter((project) => includeArchived || project.status === "active").map(summary);
  }
  if (name === "project_get") {
    const id = idOf(inputs.project_get.parse(args).project);
    return { ...summary(await store.get(owner, id)), ...await store.memory(owner, id) };
  }
  if (name === "project_archive") {
    const input = inputs.project_archive.parse(args);
    const project = await store.setArchived(owner, idOf(input.project), input.archived ?? true);
    running().context.notifySidebarChanged?.(owner);
    return summary(project);
  }
  const { action, text } = inputs.project_memory.parse(args);
  if (!own) throw new Error("project_memory works only in the thread of a project.");
  if (action === "add_rule") return store.addRule(owner, own.id, text);
  if (action === "remove_rule") return store.removeRule(owner, own.id, text);
  return store.setNotes(owner, own.id, text);
}

const text = { type: "string" };
const flag = { type: "boolean" };
const tools: Array<{ name: ToolName; description: string; properties: Record<string, unknown>; required?: string[] }> = [
  {
    name: "project_create",
    description: "Create a project for this person, with a lead agent in its own thread. It does not start the lead: give the person the link, where they give the goal or say start.",
    properties: {
      title: text,
      folder: { ...text, description: "Working folder: an absolute path or ~/... Created when missing." },
      lead: { ...text, description: "Agent ID of the lead. Default: project-lead." },
      goal: text,
      machine: { ...text, description: "Only \"local\"." },
    },
    required: ["title"],
  },
  { name: "project_list", description: "List this person's projects.", properties: { includeArchived: flag } },
  { name: "project_get", description: "Read one project: its record, rules, notes and chat link.", properties: { project: text } },
  {
    name: "project_archive",
    description: "Archive a project, or make it active again with archived: false. Files and thread stay.",
    properties: { project: text, archived: flag },
  },
  {
    name: "project_memory",
    description: "Save the standing rules and notes of this project. set_notes replaces all notes.",
    properties: { action: { type: "string", enum: ["add_rule", "remove_rule", "set_notes"] }, text },
    required: ["action", "text"],
  },
];

/** A sandboxed lead sees its folder at /project, and its workers start there. */
async function promptText(project: Project, sandboxed: boolean): Promise<string> {
  const { rules, notes } = await running().store.memory(project.owner, project.id);
  return [
    "<project>",
    `This conversation is the thread of the project "${project.title}" (ID ${project.id}). You lead it.`,
    `Folder: ${project.projectDir === undefined ? "none" : sandboxed ? "/project" : project.projectDir}`,
    ...(project.repoUrl ? [`Repository: ${project.repoUrl}`] : []),
    "Standing rules:",
    ...(rules.length ? rules.map((rule) => `- ${rule}`) : ["(none)"]),
    "Notes:",
    notes || "(none)",
    "",
    "How to lead:",
    `- Start workers with the subagent tool, mode "async"${!project.projectDir ? "" : sandboxed ? ". They start in /project" : " and cwd set to the project folder"}. Put each rule that matters into the brief: a worker does not see this text.`,
    "- Tell each worker in its brief not to push unless the person asked for it.",
    "- Save a new standing rule with project_memory at once. Keep the notes current: goal, state, decisions, open questions.",
    "- Save project facts with project_memory, not in your agent memory (topics_update). Put no Mage file into the project folder.",
    "</project>",
  ].join("\n");
}

export const projectsExtension: Extension = {
  id: "projects",
  displayName: "Projects",
  description: "Projects with a lead agent in its own thread and their own memory",
  dependencies: [],
  factory: true,
  configSchema: ProjectsExtensionConfigSchema,
  routePrefixes: [],
  validateConfig(raw) {
    const result = ProjectsExtensionConfigSchema.safeParse(raw);
    return { valid: result.success, errors: result.success ? [] : result.error.issues.map((issue) => issue.message) };
  },
  registerRoutes() {},
  async start(ctx) {
    context = ctx;
    // Always the gateway data folder, also with another extensionsPath.
    store = createProjectStore(path.join(ctx.getDataDir(), "extensions", "projects"));
    // Not awaited: the call waits until the gateway is up.
    void ctx.ensureProjectLead?.().catch((error: unknown) => {
      ctx.logger.warn(`[projects] Project Lead is not set up: ${error instanceof Error ? error.message : String(error)}`);
    });
  },
  async stop() {
    context = undefined;
    store = undefined;
  },
  capabilities: () => [],
  async getSidebar({ userId }) {
    const { context, store } = running();
    const owner = await projectAccount(context.getConfig(), userId);
    const projects = owner ? (await store.list(owner)).filter((project) => project.status === "active") : [];
    return {
      types: [{ id: "project", name: "Project", icon: "square-kanban" }],
      items: projects.map((project) => ({
        type: "project",
        id: project.id,
        title: project.title,
        thread: { agentId: project.leadAgentId, id: project.threadId, ...(project.leadAgentId === LEAD && { role: "Lead" }) },
        canRename: true,
        actions: [{ id: "archive", name: "Archive", icon: "archive", confirm: `Archive “${project.title}”? You can ask an agent to bring it back.` }],
      })),
    };
  },
  async runSidebarAction({ userId }, action) {
    const { context, store } = running();
    const owner = await projectAccount(context.getConfig(), userId);
    if (!owner) throw new Error("This person cannot use Projects.");
    // The owner route would write a note in Main, so the thread stays open.
    if ("rename" in action) await store.rename(owner, action.id, action.rename);
    else await store.setArchived(owner, action.id, true);
    context.notifySidebarChanged?.(owner);
  },
  // The switch of one agent does not count here: it takes the tools away, not the thread.
  async getPrivateThreadScope(agent, { owner, threadId }) {
    if (!await projectAccount(running().context.getConfig(), owner)) {
      throw new Error("You cannot use Projects now. Ask an admin for access.");
    }
    const project = await threadProject(agent, owner, `thread:${threadId}`).catch(() => {
      throw new Error("Projects cannot read its project list. Ask an admin for help.");
    });
    if (!project) throw new Error("This thread has no project.");
    // Also for an archived project: its thread must never get the workspace of a sandboxed lead back.
    return { sandbox: project.projectDir === undefined ? {} : { folder: project.projectDir } };
  },
  async getSystemPromptContributions(agent, hook) {
    if (!hook || optedOut(agent)) return [];
    const sessionId = hook.run?.sessionId;
    const owner = await projectOwner({ ...hook, sessionId });
    const project = owner && await threadProject(agent, owner, sessionId);
    return project ? promptText(project, agent.sandbox?.enabled === true) : [];
  },
  async getAgentTools(agent, hook) {
    if (!hook || optedOut(agent)) return [];
    const sessionId = hook.run?.sessionId;
    const owner = await projectOwner({ ...hook, sessionId });
    if (!owner) return [];
    // An unreadable registry must not hide the tools that do not need it, such as project_create.
    const own = await threadProject(agent, owner, sessionId).catch((error: unknown) => {
      running().context.logger.warn(`[projects] Cannot read the registry: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    });
    return tools
      .filter(({ name }) => name !== "project_memory" || own)
      .map(({ name, description, properties, required }): ExtensionAgentTool => ({
        name,
        description,
        parameters: { type: "object", properties, ...(required && { required }), additionalProperties: false },
        async execute(args, call) {
          // Checked again at the call, from the context of the call.
          const caller: RunContext = call;
          const verified = await projectOwner(caller);
          if (!verified || optedOut(call.agent)) throw new Error("You cannot use Projects here.");
          return runTool(name, args, verified, call.agent, call.sessionId);
        },
      }));
  },
};
