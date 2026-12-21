import { onMount } from "solid-js";
import { useLocation, useParams } from "@solidjs/router";
import { decodeRouteParam, withBase } from "../lib/path";

/** Permanent redirect from the retired Edit agent page to the agent's chat with the matching right panel. */
export function EditAgentRedirect() {
  const routeParams = useParams<{ agentId: string }>();
  const location = useLocation();
  const target = () => {
    const agentId = encodeURIComponent(decodeRouteParam(routeParams.agentId));
    const tab = new URLSearchParams(location.search).get("tab");
    if (tab === "schedules") return `/chat/${agentId}?panel=jobs`;
    if (tab === "connections") return `/chat/${agentId}?panel=extensions&tab=connections`;
    if (tab === "dashboards") return `/chat/${agentId}?panel=artifacts&tab=dashboards`;
    return `/chat/${agentId}?panel=extensions`;
  };
  onMount(() => window.location.replace(withBase(target())));
  return null;
}
