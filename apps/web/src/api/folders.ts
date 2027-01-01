import { ask } from "./new-project";
import type { GatewayName } from "./gateway";

/** `/api/admin/projects/folders` is the address of the Projects settings page, for its superadmin. */
export type FoldersEndpoint = "/api/projects/folders" | "/api/admin/projects/folders";

export type Folder = { path: string; git?: true; blocked?: true };
export type FoldersStart = { recent: (Folder & { by?: string; at: string })[]; places: Folder[] };
export type FolderListing = {
  path: string; found: boolean; git?: { branch?: string }; project?: string;
  folders: Folder[]; cut?: true; problem?: "macos" | "permission" | "timeout";
};
export type FolderSearch = { folders: Folder[]; cut?: true };

/** No answer in 15 s counts as no answer of the gateway. `signal` cancels an older request. */
function read<T>(gateway: GatewayName, endpoint: FoldersEndpoint, query: Record<string, string>, signal: AbortSignal) {
  const search = new URLSearchParams(query).toString();
  return ask<T>(gateway, search ? `${endpoint}?${search}` : endpoint, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
}

export const fetchFoldersStart = (gateway: GatewayName, endpoint: FoldersEndpoint, signal: AbortSignal) =>
  read<FoldersStart>(gateway, endpoint, {}, signal);
export const fetchFolderListing = (gateway: GatewayName, endpoint: FoldersEndpoint, path: string, signal: AbortSignal) =>
  read<FolderListing>(gateway, endpoint, { path }, signal);
export const fetchFolderSearch = (gateway: GatewayName, endpoint: FoldersEndpoint, search: string, path: string | undefined, signal: AbortSignal) =>
  read<FolderSearch>(gateway, endpoint, { search, ...(path !== undefined && { path }) }, signal);
