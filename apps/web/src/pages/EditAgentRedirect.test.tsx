// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { MemoryRouter, Route } from "@solidjs/router";
import { EditAgentRedirect } from "./EditAgentRedirect";

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
const replace = vi.fn();

function mount(path: string) {
  const history = {
    get: () => path,
    set: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    go: vi.fn(),
    listen: () => () => {},
    entries: () => [path],
    index: 0,
  };
  dispose = render(() => (
    <MemoryRouter history={history}>
      <Route path="/agents/:agentId/edit" component={EditAgentRedirect} />
    </MemoryRouter>
  ), container);
}

beforeEach(() => {
  replace.mockReset();
  vi.stubGlobal("location", { replace, href: "http://localhost/agents/pif/edit" });
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  ["/agents/pif/edit", "/chat/pif?panel=extensions"],
  ["/agents/pif/edit?tab=extensions", "/chat/pif?panel=extensions"],
  ["/agents/pif/edit?tab=schedules", "/chat/pif?panel=jobs"],
  ["/agents/pif/edit?tab=connections", "/chat/pif?panel=extensions&tab=connections"],
  ["/agents/pif/edit?tab=dashboards", "/chat/pif?panel=artifacts&tab=dashboards"],
  ["/agents/pif/edit?tab=unknown", "/chat/pif?panel=extensions"],
  ["/agents/pom%40mac-studio/edit", "/chat/pom%40mac-studio?panel=extensions"],
])("redirects %s to %s with a location replace", async (from, to) => {
  mount(from);
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith(to));
});

it("uses location.replace so Back skips the edit URL", async () => {
  mount("/agents/pif/edit");
  await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/chat/pif?panel=extensions"));
  // location.replace replaces the current history entry; the router's navigate/push is not used.
  expect(replace).toHaveBeenCalledOnce();
});

it("keeps the deployment base path in the redirect target", async () => {
  vi.stubEnv("BASE_URL", "/mage/");
  vi.resetModules();
  const root = document.createElement("div");
  document.body.appendChild(root);
  try {
    const [{ render: renderFresh }, { MemoryRouter: FreshMemoryRouter, Route: FreshRoute }, { EditAgentRedirect: FreshRedirect }] = await Promise.all([
      import("solid-js/web"),
      import("@solidjs/router"),
      import("./EditAgentRedirect"),
    ]);
    const history = {
      get: () => "/agents/pif/edit",
      set: vi.fn(), back: vi.fn(), forward: vi.fn(), go: vi.fn(),
      listen: () => () => {}, entries: () => ["/agents/pif/edit"], index: 0,
    };
    const disposeFresh = renderFresh(() => (
      <FreshMemoryRouter history={history}>
        <FreshRoute path="/agents/:agentId/edit" component={FreshRedirect} />
      </FreshMemoryRouter>
    ), root);
    try {
      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/mage/chat/pif?panel=extensions"));
    } finally {
      disposeFresh();
    }
  } finally {
    root.remove();
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});
