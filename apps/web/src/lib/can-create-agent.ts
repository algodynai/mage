import { createResource, type Accessor } from "solid-js";
import { fetchCreationGateways } from "../api/agent-management";
import { isDesktopWindow } from "./desktop-window";

/**
 * Whether this person may create agents: `true` at once in the desktop window (your own computer always allows it),
 * `undefined` while the gateways answer (up to 5 s), then whether any gateway lets them create.
 * Callers show "New agent" only on `true`, so it never flashes in and out.
 */
export function createCanCreateAgent(): Accessor<boolean | undefined> {
  if (isDesktopWindow()) return () => true;
  const [gateways] = createResource(fetchCreationGateways);
  return () => gateways.loading ? undefined : !gateways.error && (gateways()?.length ?? 0) > 0;
}
