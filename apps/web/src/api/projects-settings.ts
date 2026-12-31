import type { PermissionLevel } from "../components/settings/PermissionRow";
import { apiFetch, httpError } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";

export type ProjectsSettingsData = {
  use: PermissionLevel;
  chooseFolder: PermissionLevel;
  projectsFolder?: string;
  /** `projectsFolder` with `~` for the home folder. */
  projectsFolderShort?: string;
};

export async function fetchProjectsSettings(gateway?: GatewayName): Promise<ProjectsSettingsData> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/projects"), { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw httpError(response, "Could not load project settings.");
  return response.json();
}

export async function saveProjectsSettings(change: Partial<Pick<ProjectsSettingsData, "use" | "chooseFolder" | "projectsFolder">>, gateway?: GatewayName): Promise<ProjectsSettingsData> {
  const response = await apiFetch(gatewayApiPath(gateway, "/api/admin/projects"), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change), signal: AbortSignal.timeout(40_000),
  });
  if (!response.ok) {
    // A 400 carries a message for the person, such as why a folder cannot be used.
    const refused = response.status === 400 ? (await response.json().catch(() => undefined))?.error : undefined;
    throw httpError(response, typeof refused === "string" ? refused : "Couldn't save. Try again.");
  }
  return response.json();
}
