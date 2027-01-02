// The model of a project's Lead: the agent that its turns run as, and the models that a person can give it.
import { isPiSdk, type AgentConfig, type LeadDefault, type LeadModel, type ModelChoice, type ThinkLevel } from "@mage/shared";
import { modelListResponse, type createModelAccess } from "../desktop/model-access.js";
import { getAgent, loadConfig } from "../config/index.js";
import { getExtensionRuntime } from "../extensions/registry.js";
import { validateAgentRuntime } from "../sdk/runtime-features.js";
import { readCliRuntimesMode } from "./cli-runtimes.js";
import { matchesModelChoice, modelSelection } from "./files.js";
import { agentManagementRequest } from "./request.js";

/**
 * The agent with the model, runtime and thinking level of a project. The choice replaces `sdk` and `model` as a save in
 * the agent settings does. Sandbox, tools, skills, prompt and permissions stay those of the agent.
 */
export function leadAgent(agent: AgentConfig, model?: ModelChoice, thinking?: ThinkLevel): AgentConfig {
  let next = agent;
  if (model) {
    const selection = modelSelection(model);
    const { provider, model: id, source } = selection.model;
    // A CLI runtime refuses a fallback, and a fallback that is the model itself is none.
    const drop = selection.sdk !== undefined ||
      (agent.fallback_model?.provider === provider && agent.fallback_model.model === id);
    next = {
      ...agent,
      sdk: selection.sdk,
      model: { ...agent.model, provider, model: id, source },
      ...(drop && { fallback_model: undefined }),
      // The way to sign in belongs to the provider of the agent.
      ...(agent.auth && provider !== agent.model.provider && { auth: { ...agent.auth, mode: undefined } }),
    };
  }
  return thinking ? { ...next, reasoning: undefined, thinkLevel: thinking } : next;
}

function leadDefault(agent: AgentConfig): LeadDefault {
  const runtime = agent.sdk && !isPiSdk(agent.sdk) ? agent.sdk : undefined;
  const { provider, model, source } = agent.model;
  return {
    model: { provider: runtime ?? provider!, model, ...(runtime ? { runtime } : source && { source }) },
    thinking: agent.reasoning ?? agent.thinkLevel ?? null,
  };
}

/** The setting of a Lead agent now, for the feed of a project thread. */
export function leadDefaultOf(agentId: string): LeadDefault | undefined {
  const agent = getAgent(agentId);
  return agent && leadDefault(agent);
}

export function createProjectLeadModels(listModels: ReturnType<typeof createModelAccess>["listModels"]) {
  return async ({ agentId, userId, choice }: { agentId: string; userId: string; choice?: LeadModel }) => {
    const agent = getAgent(agentId);
    if (!agent) throw new Error(`The lead agent "${agentId}" does not exist or is not active.`);
    const config = loadConfig();
    const multiUser = config.extensions?.multiUser?.enabled === true;
    const { cliRuntimes } = await agentManagementRequest(multiUser, multiUser ? userId : undefined);
    const model = choice?.model;
    const rows = await listModels({ fresh: model ? [model.provider] : [], singleUserOnly: cliRuntimes });
    const runtimes = getExtensionRuntime().getAgentRuntimes();
    const mayUseCli = readCliRuntimesMode(config).mode !== "off";
    const check = (next: AgentConfig) =>
      validateAgentRuntime(next, next.sdk === undefined ? undefined : runtimes.get(next.sdk), multiUser, mayUseCli);
    const models = rows.filter((row) => check(leadAgent(agent, row)).valid);
    if (model && !models.some((row) => matchesModelChoice(row, model))) {
      const sameProvider = models.filter((row) => row.provider === model.provider).map((row) => row.model);
      const known = sameProvider.length
        ? `Models of ${model.provider}: ${[...new Set(sameProvider)].join(", ")}.`
        : `Providers: ${[...new Set(models.map((row) => row.provider))].join(", ")}.`;
      throw new Error(`You cannot give this project the model "${model.provider}/${model.model}". ${known}`);
    }
    if (choice) {
      const result = check(leadAgent(agent, model, choice.thinking));
      if (!result.valid) throw new Error(result.errors.join(" "));
    }
    return { ...modelListResponse(models), leadDefault: leadDefault(agent) };
  };
}
