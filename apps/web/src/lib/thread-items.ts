/* When the open threads are items of the sidebar, and the pages of their agent or room have no tabs. */
import { threadsAsItems } from "../api/durable-mode";
import type { GatewayName } from "../api/gateway";
import { openThreads } from "./agent-activity";

/**
 * A linked gateway that sends no thread list keeps its tabs: version 0.34 or older,
 * or Natural conversations off there.
 */
export const threadsInSidebar = (gateway: GatewayName) =>
  threadsAsItems() && (gateway === undefined || openThreads().threadGateways[gateway] !== false);
