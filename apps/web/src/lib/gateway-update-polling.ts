import { createEffect, onCleanup } from "solid-js";
import { GATEWAY_UPDATE_POLL_MS, gatewayUpdateKey, needsStatusRead, readGatewayUpdate } from "./gateway-update";
import { useAdminGateways } from "./settings-nav";

/**
 * While Settings is open: reads each linked gateway that has updates once, for the dots, and then polls those
 * with an update in progress.
 */
export function useGatewayUpdatePolling() {
  const gateways = useAdminGateways();
  const updatable = () => gateways.names().filter((name) => {
    const requester = gateways.requesterFor(name);
    return requester?.isSuperadmin && requester.gatewayUpdate;
  });
  const read = new Set<string>();
  createEffect(() => {
    for (const name of updatable()) {
      const key = gatewayUpdateKey(name);
      if (read.has(key)) continue;
      read.add(key);
      void readGatewayUpdate(name);
    }
  });
  const timer = setInterval(() => {
    for (const name of updatable()) if (needsStatusRead(name)) void readGatewayUpdate(name);
  }, GATEWAY_UPDATE_POLL_MS);
  onCleanup(() => clearInterval(timer));
}
