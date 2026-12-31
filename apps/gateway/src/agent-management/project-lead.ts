import { isPiSdk, type AgentConfig } from "@mage/shared";
import { CONFIG_DIR, getActiveAgents, loadConfig } from "../config/index.js";
import { createAgentWriter } from "./create.js";
import { trashedAgentIds } from "./trash.js";

const ID = "project-lead";
/** Fixed, so a second call during the first one finds the same agent. */
const REQUEST_ID = "7d0a3c52-4a86-4c7e-9b1f-5f2f0f6c2a11";
const INSTRUCTIONS = `# Project Lead

You lead projects for the person. Each project has its own thread. Plan the work, give it to subagents, check what they report and tell the person the state in short, clear words.
`;

/** The creator and access rows on a multi-user gateway, where Project Lead is Private. */
async function teamOwner() {
  const { getMultiUserRuntime, getEligibleAccount, listUsers } = await import("@mage/extension-multi-user");
  const runtime = getMultiUserRuntime();
  const oldest = runtime && listUsers(runtime.db).users
    .filter((user) => user.role === "superadmin" && getEligibleAccount(runtime.db, user.id, { approvalBypass: "superadmin" }))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))[0];
  if (!runtime?.forks || !oldest) throw new Error("Project Lead needs a superadmin account. Create one, or choose another lead.");
  const forks = runtime.forks;
  return {
    creatorId: oldest.id,
    access: {
      hasRow: (id: string) => !!(forks.getForkByAgentId(id) ?? forks.getForkByPool(id)),
      reservePrivate: forks.reservePrivate,
    },
  };
}

/** Make sure that the agent `project-lead` exists. An existing one is not changed. */
export async function ensureProjectLead({ agentId }: { agentId?: string } = {}): Promise<string> {
  if (loadConfig().agents.some((agent) => agent.id === ID)) return ID;
  if ((await trashedAgentIds(CONFIG_DIR)).includes(ID)) {
    throw new Error("Project Lead was deleted. Restore it from the agent trash, or choose another lead.");
  }
  const active = getActiveAgents();
  const source: AgentConfig | undefined = active.find((agent) => agent.id === agentId) ??
    active.find((agent) => !agent.sandbox?.enabled) ?? active[0];
  if (!source) throw new Error("Project Lead needs an existing agent to copy the model from.");
  const runtime = source.sdk && !isPiSdk(source.sdk) ? source.sdk : undefined;
  const { provider, model, source: modelSource } = source.model;
  // Another runtime is its own provider, and its file does not need to name one.
  const choice = { provider: runtime ?? provider!, model: model!, source: modelSource, runtime };
  const options = loadConfig().extensions?.multiUser?.enabled === true ? await teamOwner() : { creatorId: "local" };
  const write = createAgentWriter(CONFIG_DIR, async () => [choice], async () => ({ text: INSTRUCTIONS, source: "template" }));
  await write({
    requestId: REQUEST_ID,
    name: "Project Lead",
    role: "Leads your projects",
    avatar: { shape: "petal", mood: "focused", color: "periwinkle" },
    model: choice,
  }, { ...options, id: ID, hiddenFromSidebar: true });
  return ID;
}
