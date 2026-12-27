// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { McpServerDetails } from "./McpServerDetails";
import { ToastHost } from "../lib/toast";
import { useRequester } from "../lib/requester";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { createExtensionsView } from "../components/chat/extensions-view";
import type { OAuthResult } from "../lib/oauth-return";

vi.mock("../auth/client", () => ({
  useSession: () => () => ({ isPending: false, data: { user: { id: "alice" } } }),
}));
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  resetCapabilitiesForTests();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** The settings view, opened by a link with a sign-in result. The chat reads the address and gives the result. */
function SettingsView(props: { result: OAuthResult }) {
  setCapabilitiesForTests({ multiUser: true });
  const requester = useRequester(() => undefined);
  const view = createExtensionsView();
  view.open("webflow", { kind: "mcp", result: props.result });
  return <McpServerDetails panel={{ id: "oauth-return", name: "webflow", gateway: undefined, agentName: "Pif", requester,
    view, toggle: () => undefined, onChanged: () => {} }} />;
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("MCP OAuth return", () => {
  it("shows Connected before cold-load server data arrives, then selects Whole team", async () => {
    const response = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn(() => response.promise));

    dispose = render(() => <><SettingsView result={{ status: "connected", scope: "team" }} /><ToastHost /></>, document.body);

    expect(document.querySelector('[data-testid="toast-success"]')?.textContent).toContain("Connected to Webflow");
    response.resolve(Response.json({ servers: [{ name: "webflow", type: "http", auth: "oauth", state: "connected", personalState: "connected", teamState: "connected" }] }));
    await tick(); await tick();
    expect(document.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain("Whole team");
  });

  it("shows a denied sign-in immediately and keeps it visible when status loading fails", async () => {
    const response = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn(() => response.promise));
    dispose = render(() => <SettingsView result={{ status: "error", scope: "personal", error: "Access denied" }} />, document.body);

    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Access denied");
    response.resolve(new Response("Unavailable", { status: 503 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Access denied");
    expect(document.body.textContent).toContain("Failed to load extension.");
  });
});
