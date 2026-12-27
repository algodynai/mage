// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { SETTINGS_REDIRECT_PATHS, SettingsRedirect } from "./SettingsRedirect";

let container: HTMLDivElement;
let dispose: (() => void) | undefined;

function mount(path: string, base = "") {
  history.replaceState({}, "", path);
  dispose = render(() => <Router base={base}>
    <Route path={SETTINGS_REDIRECT_PATHS} component={SettingsRedirect} />
    <Route path="/chat/:agentId" component={() => <p>chat</p>} />
  </Router>, container);
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  ["/agents/sage/extensions/exa", "/chat/sage?panel=extensions&ext=exa"],
  ["/agents/sage/extensions/exa/config", "/chat/sage?panel=extensions&ext=exa"],
  ["/agents/sage/extensions/webhooks", "/chat/sage?panel=extensions&ext=webhooks"],
  ["/agents/sage/mcp-servers/docs", "/chat/sage?panel=extensions&mcp=docs"],
  ["/agents/pom%40ams/extensions/exa", "/chat/pom%40ams?panel=extensions&ext=exa"],
  ["/agents/pom%40ams/mcp-servers/my%20docs%20%2F%20100%25", "/chat/pom%40ams?panel=extensions&mcp=my+docs+%2F+100%25"],
  ["/agents/sage/extensions/exa?oauth=connected&oauth_scope=team&keep=no#top", "/chat/sage?panel=extensions&ext=exa&oauth=connected&oauth_scope=team"],
  ["/agents/sage/mcp-servers/docs?oauth=error&oauth_error=Access%20refused", "/chat/sage?panel=extensions&mcp=docs&oauth=error&oauth_error=Access+refused"],
])("redirects %s to %s", async (from, to) => {
  mount(from);
  await vi.waitFor(() => expect(location.pathname + location.search).toBe(to));
  expect(container.textContent).toBe("chat");
});

it("replaces the history entry, so Back skips the old address", async () => {
  history.pushState({}, "", "/chat/before");
  history.pushState({}, "", "/chat/before");
  const entries = history.length;
  mount("/agents/sage/extensions/exa");
  await vi.waitFor(() => expect(location.pathname).toBe("/chat/sage"));
  expect(history.length).toBe(entries);
});

it("keeps the deployment base path", async () => {
  mount("/mage/agents/sage/extensions/exa", "/mage");
  await vi.waitFor(() => expect(location.pathname + location.search).toBe("/mage/chat/sage?panel=extensions&ext=exa"));
});
