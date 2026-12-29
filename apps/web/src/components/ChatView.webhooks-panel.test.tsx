// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getByRole, getByText, queryByRole, waitFor } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import { Suspense } from "solid-js";
import { ChatView } from "./ChatView";
import { ToolbarOnlyShell } from "./ChatView.test-shell";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";

vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));

// The lazy panel module loads once per file, so only the first case can hold its code back.
// The other cases release it first, so that each one also runs alone.
const panelCode = vi.hoisted(() => {
  let release!: () => void;
  const loaded = new Promise<void>((resolve) => { release = resolve; });
  return { loaded, release };
});
vi.mock("../pages/WebhooksConfig", async (original) => {
  await panelCode.loaded;
  return await original();
});

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
let fallbacks = 0;

/** A held answer: the test decides when it arrives. */
function held(body: unknown) {
  let release!: () => void;
  const response = new Promise<Response>((resolve) => { release = () => resolve(Response.json(body)); });
  return { response, release };
}

/** Mounts the chat of one agent under a page boundary, as the app does. */
async function openChat(agentId: string, slow: { agentList?: Promise<Response>; webhooks?: Promise<Response> } = {}) {
  const agent = { id: agentId, name: "Sage", model: { provider: "openai", model: "gpt-4o-mini" }, ...(agentId.includes("@") ? { gateway: "ams" } : {}) };
  const capabilities = { multiUser: false, extensions: { webhooks: true } };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/capabilities")) return Response.json(capabilities);
    if (path === "/api/agents") return slow.agentList ?? Response.json([agent]);
    if (path === `/api/agents/${encodeURIComponent(agentId)}`) return Response.json(agent);
    if (path.endsWith("/webhooks")) return slow.webhooks ?? Response.json([]);
    if (path.includes("/history")) return Response.json({ messages: [], isStreaming: false, activeTurn: null });
    if (path.startsWith("/api/agents/sessions")) return Response.json({ items: [] });
    if (path === "/api/agents/status") return Response.json({ statuses: { [agentId]: "idle" } });
    if (path === "/api/me/durable-mode") return Response.json({ enabled: false });
    if (path.endsWith("/suggestions") || path.endsWith("/threads")) return Response.json([]);
    if (path.endsWith("/extensions")) return Response.json({ extensions: [] });
    return Response.json({});
  }));
  setCapabilitiesForTests(capabilities);
  history.replaceState({}, "", `/chat/${encodeURIComponent(agentId)}`);
  const Fallback = () => { fallbacks++; return <p>Page fallback</p>; };
  dispose = render(() => <Router>
    <Route path="/chat/:agentId/:view?" component={() => <Suspense fallback={<Fallback />}>
      <ToolbarOnlyShell><ChatView /></ToolbarOnlyShell>
    </Suspense>} />
  </Router>, container);
  const button = await waitFor(() => getByRole(container, "button", { name: /^Webhooks/ }));
  await waitFor(() => expect(container.querySelector("textarea")).toBeTruthy());
  fallbacks = 0;
  button.click();
}

const panel = () => getByRole(container, "region", { name: "Webhooks" });
const expectChatAndLoadingPanel = async () => {
  await waitFor(() => expect(getByRole(panel(), "status").textContent?.trim()).toBe("Loading webhooks…"));
  expect(container.querySelector("textarea")).toBeTruthy();
  expect(queryByRole(panel(), "button", { name: "Close panel" })).toBeTruthy();
};
const expectLoadedPanel = async () => {
  await waitFor(() => {
    expect(getByText(panel(), /starts a run of Sage with the prompt you set/)).toBeTruthy();
    expect(queryByRole(panel(), "status")).toBeNull();
  });
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readonly readyState = 0;
    close() {}
  });
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

describe("opening the Webhooks panel", () => {
  it("keeps the chat on screen while the panel code loads", async () => {
    await openChat("sage");
    await expectChatAndLoadingPanel();
    expect(fallbacks).toBe(0);
    panelCode.release();
    await expectLoadedPanel();
    expect(fallbacks).toBe(0);
  });

  it("does not wait for a slow agent list to show the panel of a local agent", async () => {
    panelCode.release();
    const list = held([{ id: "sage", name: "Sage" }]);
    await openChat("sage", { agentList: list.response });
    await expectLoadedPanel();
    expect(fallbacks).toBe(0);
  });

  it("keeps the chat on screen while the webhook list is slow", async () => {
    panelCode.release();
    const webhooks = held([]);
    await openChat("sage", { webhooks: webhooks.response });
    await expectChatAndLoadingPanel();
    webhooks.release();
    await expectLoadedPanel();
    expect(fallbacks).toBe(0);
  });

  it("keeps the chat on screen while the agent list of a linked agent is slow", async () => {
    panelCode.release();
    const list = held([{ id: "sage@ams", name: "Sage", gateway: "ams" }]);
    await openChat("sage@ams", { agentList: list.response });
    await expectChatAndLoadingPanel();
    list.release();
    await expectLoadedPanel();
    expect(fallbacks).toBe(0);
  });
});
