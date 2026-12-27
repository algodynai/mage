import { trackerScopeKey } from "../tracker/client.js";
import type { ProjectDescriptor } from "../types.js";
import { WorkflowLoader } from "../workflow/loader.js";
import { InvalidProjectsError, resolveProjects } from "./registry.js";

/** The projects that the daemon can run. Each issue of the `InvalidProjectsError` names its folder. */
export async function checkProjects(
  input: { paths: string[]; dataDir: string },
  loader = new WorkflowLoader(input.dataDir)
): Promise<ProjectDescriptor[]> {
  const projects = await resolveProjects(input);
  const issues: string[] = [];
  const scopes = new Map<string, string>();
  for (const project of projects) {
    try {
      const workflow = await loader.loadProjectWorkflow({ projectPath: project.path });
      const key = trackerScopeKey(workflow.config.tracker);
      const existing = scopes.get(key);
      if (existing) issues.push(`duplicate tracker scope ${key}: ${existing}, ${project.path}`);
      else scopes.set(key, project.path);
    } catch (error) {
      issues.push(`cannot use WORKFLOW.md in ${project.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (issues.length) throw new InvalidProjectsError(issues);
  return projects;
}
