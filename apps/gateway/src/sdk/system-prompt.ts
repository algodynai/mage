import os from "node:os";
import path from "node:path";
import { renderAgentContext, type AgentConfig, type AgentContext } from "@mage/shared";
import { filterDisabledWorkspaceSkills } from "@mage/shared/node/skills";
import { resolveSystemFiles } from "@mage/shared/node/system-files";
import { selfImprovementPrompt } from "../agents/self-improvement.js";
import { FIRST_RUN_BOOTSTRAP_PROMPT } from "../agents/workspace.js";
import { logWarn } from "../logging.js";

export function loadAgentSystemFiles(agent: AgentConfig, workspaceDir: string) {
  return resolveSystemFiles({
    workspaceDir,
    systemFiles: agent.system_files,
    warn: (message) => logWarn(message),
  });
}

export function agentPromptAdditions(context: AgentContext | undefined, firstRun: boolean, name: string) {
  return {
    renderedContext: context ? renderAgentContext(context, name) : "",
    bootstrap: firstRun ? FIRST_RUN_BOOTSTRAP_PROMPT : undefined,
  };
}

export function globalSkillsDirectory(): string {
  return path.join(os.homedir(), ".agents", "skills");
}

export function filterAgentPromptSkills<T extends { name: string; filePath: string }>(
  skills: T[],
  agent: AgentConfig,
  workspaceSkillsDir: string,
): T[] {
  const globalSkillsDir = globalSkillsDirectory();
  const available = agent.globalSkills === true
    ? skills
    : skills.filter((skill) => !skill.filePath.startsWith(globalSkillsDir));
  return filterDisabledWorkspaceSkills(available, workspaceSkillsDir, agent.skills?.disabled);
}

export async function buildRuntimeSystemPrompt(
  agent: AgentConfig,
  workspaceDir: string,
  displayName: string,
  context: AgentContext | undefined,
  firstRun: boolean,
  name: string,
  tools: { contributions: string[]; runtimePath: string; deferredToolsSummary?: string },
  /** A fixed text. It goes before the text of the extensions, which changes, so that the prompt cache holds. */
  drawing?: string,
): Promise<{
  text: string;
  /** The part of `text` that changes only when a person changes the agent or Mage. */
  fixed: string;
  renderedContext?: string;
}> {
  const { loadSkillsFromDir } = await import("@earendil-works/pi-coding-agent");
  const workspaceSkillsDir = path.join(workspaceDir, "skills");
  const skills = loadSkillsFromDir({ dir: workspaceSkillsDir, source: "workspace" }).skills;
  if (agent.globalSkills === true) {
    skills.push(...loadSkillsFromDir({ dir: globalSkillsDirectory(), source: "global" }).skills);
  }
  const available = filterAgentPromptSkills(skills, agent, workspaceSkillsDir);
  const files = await loadAgentSystemFiles(agent, workspaceDir);
  const { renderedContext, bootstrap } = agentPromptAdditions(context, firstRun, name);
  const preamble = [
    `You are ${agent.name}, a ${name} agent.`,
    agent.role && `Role: ${agent.role}`,
    agent.description,
    `Workspace: ${workspaceDir}`,
    `Runtime: ${displayName}`,
  ].filter(Boolean).join("\n");
  const skillList = available.map((skill) => `- ${skill.name}: ${skill.description} (${skill.filePath})`).join("\n");
  const selfImprovement = selfImprovementPrompt(agent);
  // Agents edit memory.md themselves.
  const fixed = [
    preamble,
    ...files.filter((file) => path.basename(file.path).toLowerCase() !== "memory.md").map((file) => file.content),
    drawing,
    selfImprovement,
  ].filter(Boolean).join("\n\n");
  const text = [
    preamble,
    ...files.map((file) => file.content),
    renderedContext,
    drawing,
    bootstrap,
    ...tools.contributions,
    tools.deferredToolsSummary,
    selfImprovement,
    `Conversation files: ${tools.runtimePath}. Download and edit files here; use send_file to share the result with the user.`,
    skillList && `Available skills:\n${skillList}`,
  ].filter(Boolean).join("\n\n");
  return { text, fixed, renderedContext: renderedContext || undefined };
}
