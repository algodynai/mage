import type { ReleaseCatalogAgentRef, ReleaseCatalogErrorCode, ReleaseCatalogRow, ReleaseCatalogRuntime, ReleaseCatalogView } from "@mage/shared";
import { apiFetch, httpError } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";
import { refusalMessage } from "./oauth";

const path = "/api/admin/extension-catalog";

type WireCatalogRow = ReleaseCatalogRow & { minYoplai?: string };
type WireCatalogView = Omit<ReleaseCatalogView, "entries"> & { entries: WireCatalogRow[] };

export class ReleaseCatalogError extends Error {
  readonly code?: ReleaseCatalogErrorCode;
  readonly inUseBy?: ReleaseCatalogAgentRef[];
  constructor(message: string, options?: { code?: ReleaseCatalogErrorCode; inUseBy?: ReleaseCatalogAgentRef[] }) {
    super(message);
    this.code = options?.code;
    this.inUseBy = options?.inUseBy;
  }
}

/** A call whose result is unknown: a dropped connection, or a relay 502 after a timeout or unreadable reply. */
export const lostCatalogResponse = (error: unknown) => error instanceof TypeError ||
  (error instanceof Error && (error.message === "gateway_offline" || error.message === "invalid_remote_response"));

function isErrorCode(value: unknown): value is ReleaseCatalogErrorCode {
  return value === "busy" || value === "in_use" || value === "download" || value === "start" || value === "off";
}

function parseInUseBy(value: unknown): ReleaseCatalogAgentRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const refs = value.filter((item): item is ReleaseCatalogAgentRef =>
    typeof item === "object" && item !== null &&
    typeof (item as { id?: unknown }).id === "string" &&
    typeof (item as { name?: unknown }).name === "string");
  return refs.length > 0 ? refs : undefined;
}

function catalogRowFromWire({ minYoplai, ...row }: WireCatalogRow): ReleaseCatalogRow {
  // A linked gateway can still return the older version field.
  return row.minMage === undefined && minYoplai !== undefined ? { ...row, minMage: minYoplai } : row;
}

export async function fetchReleaseCatalog(gateway: GatewayName, refresh = false): Promise<ReleaseCatalogView | undefined> {
  const response = await apiFetch(gatewayApiPath(gateway, refresh ? `${path}/refresh` : path), { method: refresh ? "POST" : "GET" });
  if (response.status === 404) return undefined;
  if (!response.ok) throw httpError(response, await refusalMessage(response, "Could not read the catalog."));
  const view: WireCatalogView = await response.json();
  return { ...view, entries: view.entries.map(catalogRowFromWire) };
}

export async function changeReleaseCatalog(
  gateway: GatewayName,
  id: string,
  remove: boolean,
  options?: { now?: boolean },
): Promise<ReleaseCatalogRow | undefined> {
  const query = !remove && options?.now ? "?now=1" : "";
  const target = `${path}/${encodeURIComponent(id)}${remove ? "" : "/install"}${query}`;
  const response = await apiFetch(gatewayApiPath(gateway, target), { method: remove ? "DELETE" : "POST" });
  if (!response.ok) {
    const body: { error?: unknown; code?: unknown; inUseBy?: unknown } | undefined = await response.json().catch(() => undefined);
    const message = typeof body?.error === "string" && body.error.trim() ? body.error : "The extension operation failed.";
    throw new ReleaseCatalogError(message, {
      code: isErrorCode(body?.code) ? body.code : undefined,
      inUseBy: parseInUseBy(body?.inUseBy),
    });
  }
  if (!remove) return catalogRowFromWire(await response.json());
}

export { releaseCatalogChanged } from "../lib/release-catalog-events";

export async function fetchCatalogRuntime(gateway: GatewayName, id: string, signal: AbortSignal): Promise<ReleaseCatalogRuntime> {
  const response = await apiFetch(gatewayApiPath(gateway, `${path}/${encodeURIComponent(id)}/runtime`), { method: "GET", signal });
  if (!response.ok) throw new Error(await refusalMessage(response, "Could not read the binary path."));
  return response.json();
}

export async function saveCatalogRuntimePath(gateway: GatewayName, id: string, value: string | null): Promise<void> {
  const response = await apiFetch(gatewayApiPath(gateway, `${path}/${encodeURIComponent(id)}/runtime`), {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: value }),
  });
  if (!response.ok) throw new Error(await refusalMessage(response, "Could not save the binary path."));
}
