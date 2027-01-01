// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, getByRole, queryByRole, queryByText, waitFor } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import type { AgentContextDetails } from "@mage/shared/types";
import { ChatView } from "./ChatView";
import { ToolbarOnlyShell } from "./ChatView.test-shell";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { saveDurableMode } from "../api/durable-mode";
import { PageNavigationContext } from "../api/core";

vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));

const context = (usedTokens: number): AgentContextDetails => ({
  refreshedAt: null, counted: { unit: "request", count: 5 }, model: { id: "lantern-1", contextWindow: null },
  context: { usedTokens, limitTokens: 250_000, estimated: false, parts: null },
  cache: { lastRequest: null, all: null }, cost: null,
});

type Socket = { onopen?: () => void; onmessage?: (event: { data: string }) => void };
let sockets: Socket[];
let requests: string[];
let access: boolean;
/** What the context route answers, per chat. */
let answer: (thread: string | null) => Response | Promise<Response>;
let container: HTMLDivElement;
let dispose: (() => void) | undefined;

function installFetch() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), location.origin);
    const path = decodeURIComponent(url.pathname);
    requests.push(path + url.search);
    const chat = "/api/agents/pif";
    if (path === chat) return Response.json({ id: "pif", name: "Pif", durable: true, model: { provider: "openai", model: "gpt" } });
    if (path === "/api/me/durable-mode") return Response.json({ enabled: true });
    if (path === `${chat}/memory`) return Response.json({ topics: [], plan: { goals: [], nextSteps: [], updatedAt: null },
      gauge: { inputTokens: 1_000, ceilingTokens: 250_000 }, ...(access && { contextDetails: true }) });
    if (path === `${chat}/context`) return answer(url.searchParams.get("thread"));
    if (path === `${chat}/threads`) return Response.json([{ id: "t1", title: "Lantern repair", closed: false, unread: false, createdAt: 1, updatedAt: 1 }]);
    if (path.endsWith("/feed")) return Response.json({ items: [], hasBefore: false, hasAfter: false, live: null });
    if (path.endsWith("/history")) return Response.json({ messages: [], isStreaming: false, activeTurn: null });
    if (path.endsWith("/extensions")) return Response.json({ extensions: [] });
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.endsWith("/artifacts")) return Response.json({ items: [], total: 0, agentTotal: 0, nextCursor: null });
    if (/\/(suggestions|dashboards|webhooks|schedules)$/.test(path)) return Response.json([]);
    if (path === "/api/agents/sessions") return Response.json({ items: [] });
    return Response.json({});
  }));
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
  sockets = [];
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readyState = 0;
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor() { sockets.push(this); queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
    send() {}
    close() {}
  });
  vi.stubGlobal("fetch", async () => Response.json({ enabled: true }));
  await saveDurableMode(true);
  setCapabilitiesForTests({ multiUser: true, user: { id: "operator", role: "member" }, extensions: {} });
  requests = [];
  access = true;
  answer = (thread) => Response.json(context(thread ? 25_000 : 100_000));
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  resetCapabilitiesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => getByRole(container, "button", { name });
const tab = (name: string) => getByRole(container, "tab", { name });
const views = () => queryByRole(container, "tablist", { name: "Show" });
const panel = () => getByRole(container, "region", { name: "Memory" });
const contextReads = () => requests.filter((path) => path.startsWith("/api/agents/pif/context"));
const shows = (text: string) => waitFor(() => expect(panel().textContent).toContain(text));

async function openMemory() {
  installFetch();
  history.replaceState({}, "", "/chat/pif");
  dispose = render(() => <PageNavigationContext.Provider value={() => false}>
    <Router><Route path="/chat/:agentId/:view?" component={() => <ToolbarOnlyShell><ChatView /></ToolbarOnlyShell>} /></Router>
  </PageNavigationContext.Provider>, container);
  await waitFor(() => button(/^Memory/));
  fireEvent.click(button(/^Memory/));
  await shows("Plenty of room");
}

it("has the Memory and Context tabs with access, and reads the context only while its tab shows", async () => {
  await openMemory();
  await waitFor(() => expect(views()).toBeTruthy());
  expect(tab("Memory").getAttribute("aria-selected")).toBe("true");
  expect(contextReads()).toEqual([]);
  fireEvent.click(tab("Context"));
  await shows("40% full");
  expect(panel().textContent).toContain("Main chat");
  expect(contextReads()).toEqual(["/api/agents/pif/context"]);
  fireEvent.click(tab("Memory"));
  await shows("Plenty of room");
  expect(queryByText(container, "Main chat", { selector: ".memory-gauge-scope" })).toBeNull();
});

it("is the Memory panel of before without access", async () => {
  access = false;
  await openMemory();
  expect(views()).toBeNull();
  expect(panel().textContent).not.toContain("Main chat");
  expect(contextReads()).toEqual([]);
});

const open = (thread?: string) => {
  history.pushState({}, "", `/chat/pif${thread ? `?thread=${thread}` : ""}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
};
const title = () => panel().querySelector("header strong")?.textContent;

it("shows the numbers of the open thread under its title, and never those of Main", async () => {
  let late!: () => void;
  answer = (thread) => thread ? Response.json(context(25_000))
    : new Promise<Response>((resolve) => { late = () => resolve(Response.json(context(100_000))); });
  await openMemory();
  await waitFor(() => tab("Context"));
  fireEvent.click(tab("Context"));
  await waitFor(() => expect(contextReads()).toHaveLength(1));
  open("t1");
  await shows("10% full");
  expect(title()).toBe("Lantern repair");
  late();
  await new Promise((resolve) => setTimeout(resolve));
  expect(panel().textContent).toContain("10% full");
  expect(panel().textContent).not.toContain("40% full");
  expect(contextReads()).toEqual(["/api/agents/pif/context", "/api/agents/pif/context?thread=t1"]);
  fireEvent.click(tab("Memory"));
  await shows("Plenty of room");
  expect(queryByText(container, "Main chat", { selector: ".memory-gauge-scope" })).toBeTruthy();
});

const finishReply = (sessionId?: string) => {
  for (const socket of sockets) socket.onmessage?.({ data: JSON.stringify({ type: "history_updated", agentId: "pif", sessionId }) });
};

it.each([
  [undefined, "durable-main", "thread:t1"],
  ["t1", "thread:t1", "durable-main"],
])("reads again after a finished reply of the open chat only (thread %s)", async (thread, mine, other) => {
  await openMemory();
  await waitFor(() => tab("Context"));
  fireEvent.click(tab("Context"));
  await shows("40% full");
  if (thread) { open(thread); await shows("10% full"); }
  const before = contextReads().length;
  answer = () => Response.json(context(150_000));
  finishReply(other);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(contextReads()).toHaveLength(before);
  finishReply(mine);
  await shows("60% full");
  expect(contextReads()).toHaveLength(before + 1);
  // After a reconnect, the gateway names no chat.
  finishReply();
  await waitFor(() => expect(contextReads()).toHaveLength(before + 2));
});

it("does nothing on a click on the active tab", async () => {
  await openMemory();
  await waitFor(() => tab("Context"));
  fireEvent.click(tab("Context"));
  await shows("40% full");
  const scroller = getByRole(container, "tabpanel", { name: "Context" });
  scroller.scrollTop = 120;
  fireEvent.click(tab("Context"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(contextReads()).toHaveLength(1);
  expect(scroller.scrollTop).toBe(120);
});

it("takes the tabs away when the access ends while the tab is open", async () => {
  await openMemory();
  await waitFor(() => tab("Context"));
  fireEvent.click(tab("Context"));
  await shows("40% full");
  open("t1");
  await shows("10% full");
  // A reply in a thread does not read the memory again, so only the 403 can do it.
  access = false;
  answer = () => Response.json({ error: "forbidden" }, { status: 403 });
  finishReply("thread:t1");
  await waitFor(() => expect(views()).toBeNull());
  await shows("Plenty of room");
});
