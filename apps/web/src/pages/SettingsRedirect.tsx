import { onCleanup, onMount } from "solid-js";
import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { loadAgents } from "../lib/agent-list";
import { decodeRouteParam } from "../lib/path";

/** The addresses of the former extension, MCP server and Webhooks pages. Old messages and the gateway still link to them. */
export const SETTINGS_REDIRECT_PATHS = [
  "/agents/:agentId/extensions/:extensionId",
  "/agents/:agentId/extensions/:extensionId/config",
  "/agents/:agentId/mcp-servers/:serverName",
];

/** Opens the chat of the agent with the settings in its Extensions panel, in place of the old history entry. */
export function SettingsRedirect() {
  const params = useParams<{ agentId: string; extensionId?: string; serverName?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const target = () => {
    const query = new URLSearchParams({ panel: "extensions" });
    if (params.serverName === undefined) query.set("ext", decodeRouteParam(params.extensionId!));
    else query.set("mcp", decodeRouteParam(params.serverName));
    // The panel shows the result of a sign-in that returns here.
    const asked = new URLSearchParams(location.search);
    for (const key of ["oauth", "oauth_error", "oauth_scope"]) {
      const value = asked.get(key);
      if (value !== null) query.set(key, value);
    }
    return `/chat/${encodeURIComponent(decodeRouteParam(params.agentId))}?${query}`;
  };
  // The chat cannot mount before the agent list is here: it then reads its own state inside the route change and fails.
  let left = false;
  onCleanup(() => { left = true; });
  onMount(() => void loadAgents().catch(() => undefined).then(() => { if (!left) navigate(target(), { replace: true }); }));
  return null;
}
