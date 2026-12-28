// @vitest-environment jsdom
import { A, Route, Router } from "@solidjs/router";
import { getByRole, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { clearCached, peekCached, putCached } from "../api/cache";
import { chatFeedKey, prefetchChat } from "../lib/chat-prefetch";
import { ChatView } from "./ChatView";
import { ToolbarOnlyShell } from "./ChatView.test-shell";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const agents = { quince: "Quince", medlar: "Medlar" };
let held: Set<string>;
let failed: Set<string>;
let refusal: number | undefined;
let requests: string[];
let dispose: (() => void) | undefined;

beforeEach(() => {
  held = new Set();
  failed = new Set();
  refusal = undefined;
  requests = [];
  setCapabilitiesForTests({ multiUser: false });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 0; send() {} close() {} });
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), location.origin);
    requests.push(pathname);
    const [, id, part] = pathname.match(/^\/api\/agents\/(\w+)(?:\/(.+))?$/) ?? [];
    if (failed.has(pathname)) return Promise.resolve(new Response(null, { status: 503 }));
    if (held.has(pathname)) return new Promise<Response>(() => {});
    if (pathname === "/api/me/durable-mode") return Promise.resolve(json({ enabled: true }));
    if (id && !part) return Promise.resolve(json({ id, name: agents[id as keyof typeof agents], durable: true, queueMode: "steer", sdk: "pi" }));
    if (part === "feed" && refusal) return Promise.resolve(new Response(null, { status: refusal }));
    if (part === "feed") return Promise.resolve(json({
      items: [{ id: "m_1", role: "assistant", text: `Notes from ${id}`, timestamp: 1, toolCallCount: 0 }],
      hasBefore: false, hasAfter: false, live: null,
    }));
    if (part === "suggestions" || part?.startsWith("threads")) return Promise.resolve(json([]));
    return Promise.resolve(json({}));
  }));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

function open(path: string) {
  window.history.replaceState({}, "", path);
  const view = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <Router root={(props) => <><nav><A href="/chat/quince">Open Quince</A><A href="/chat/medlar">Open Medlar</A></nav>
    <ToolbarOnlyShell>{props.children}</ToolbarOnlyShell></>}><Route path="/chat/:agentId" component={ChatView} /></Router>, view);
  return view;
}

it("shows a chat that was open before without waiting for the gateway", async () => {
  const view = open("/chat/quince");
  await waitFor(() => expect(view.textContent).toContain("Notes from quince"));
  getByRole(view, "link", { name: "Open Medlar" }).click();
  await waitFor(() => expect(view.textContent).toContain("Notes from medlar"));

  held = new Set(["/api/agents/quince", "/api/agents/quince/feed", "/api/agents/quince/suggestions"]);
  requests = [];
  getByRole(view, "link", { name: "Open Quince" }).click();
  await waitFor(() => expect(view.textContent).toContain("Notes from quince"));
  expect(view.textContent).not.toContain("Notes from medlar");
  // It still asks for news about the agent. The live subscription does that for the messages.
  expect(requests).toContain("/api/agents/quince");
});

it("keeps a known chat and its draft when the refresh of the agent fails for a moment", async () => {
  const view = open("/chat/quince");
  await waitFor(() => expect(view.textContent).toContain("Notes from quince"));
  getByRole(view, "link", { name: "Open Medlar" }).click();
  await waitFor(() => expect(view.textContent).toContain("Notes from medlar"));
  failed = new Set(["/api/agents/quince"]);
  requests = [];
  getByRole(view, "link", { name: "Open Quince" }).click();
  await waitFor(() => expect(requests).toContain("/api/agents/quince"));
  await new Promise((done) => setTimeout(done, 20));
  expect(view.textContent).toContain("Notes from quince");
});

it("opens a prefetched chat with no second feed request", async () => {
  const view = open("/chat/quince");
  await waitFor(() => expect(view.textContent).toContain("Notes from quince"));
  prefetchChat("medlar");
  prefetchChat("medlar");
  await waitFor(() => expect(requests).toContain("/api/agents/medlar/feed"));
  getByRole(view, "link", { name: "Open Medlar" }).click();
  await waitFor(() => expect(view.textContent).toContain("Notes from medlar"));
  expect(requests.filter((path) => path === "/api/agents/medlar/feed")).toHaveLength(1);
});

it.each([
  { status: 404, kept: true, name: "keeps the other threads when the main chat is not found" },
  { status: 403, kept: false, name: "forgets every thread of an agent that this viewer may no longer read" },
])("$name", async ({ status, kept }) => {
  clearCached();
  const tail = { items: [], hasBefore: false, hasAfter: false, live: null };
  for (const [agent, thread] of [["quince"], ["quince", "t_1"], ["medlar", "t_2"]]) putCached(chatFeedKey(agent, thread), tail);
  // An old answer: the chat must read again.
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
  refusal = status;
  open("/chat/quince");
  await waitFor(() => expect(requests).toContain("/api/agents/quince/feed"));
  await waitFor(() => expect(peekCached(chatFeedKey("quince"))).toBeUndefined());
  expect(peekCached(chatFeedKey("quince", "t_1")) !== undefined).toBe(kept);
  dispose?.();
  dispose = undefined;
  expect(peekCached(chatFeedKey("quince", "t_1")) !== undefined).toBe(kept);
  expect(peekCached(chatFeedKey("medlar", "t_2"))).toBeDefined();
  vi.restoreAllMocks();
});

it("does not bring back the cached messages of a thread that is gone", async () => {
  clearCached();
  const key = chatFeedKey("quince", "t_1");
  putCached(key, {
    items: [{ id: "m_1", role: "assistant", text: "Deleted notes", timestamp: 1, toolCallCount: 0 }],
    hasBefore: false, hasAfter: false, live: null,
  });
  // An old answer: the chat must read again.
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
  refusal = 404;
  open("/chat/quince?thread=t_1");
  await waitFor(() => expect(requests).toContain("/api/agents/quince/feed"));
  await waitFor(() => expect(peekCached(key)).toBeUndefined());
  dispose?.();
  dispose = undefined;
  expect(peekCached(key)).toBeUndefined();
  vi.restoreAllMocks();
});

function seedOld(key: string) {
  clearCached();
  putCached(key, {
    items: [{ id: "m_1", role: "assistant", text: "Old notes", timestamp: 1, toolCallCount: 0 }],
    hasBefore: true, hasAfter: false, live: null,
  });
  // An old answer: the chat must read again.
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
}

function close() {
  dispose?.();
  dispose = undefined;
}

it.each([
  { status: 404, kept: false, name: "does not write back a thread that paging reports as gone" },
  { status: 503, kept: true, name: "keeps a thread when paging fails for another reason" },
])("$name", async ({ status, kept }) => {
  const key = chatFeedKey("quince", "t_1");
  seedOld(key);
  let older!: (response: Response) => void;
  const base = fetch;
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
    const url = new URL(String(input), location.origin);
    if (!url.pathname.endsWith("/feed")) return base(input);
    if (url.searchParams.has("before")) return new Promise<Response>((resolve) => { older = resolve; });
    return Promise.resolve(json({
      items: [{ id: "m_1", role: "assistant", text: "New notes", timestamp: 2, toolCallCount: 0 }],
      hasBefore: true, hasAfter: false, live: null,
    }));
  }));
  const view = open("/chat/quince?thread=t_1");
  await waitFor(() => expect(view.textContent).toContain("New notes"));
  await waitFor(() => {
    view.querySelector(".messages")!.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
    expect(older).toBeDefined();
  });
  older(new Response(null, { status }));
  await new Promise((done) => setTimeout(done, 20));
  close();
  expect(peekCached(key) !== undefined).toBe(kept);
  vi.restoreAllMocks();
});

it.each([
  { leaveFirst: false, name: "drops the seed when the shared prefetch of an open thread reports it gone" },
  { leaveFirst: true, name: "drops the seed when the shared prefetch reports it gone after the chat closed" },
])("$name", async ({ leaveFirst }) => {
  const key = chatFeedKey("quince", "t_1");
  seedOld(key);
  let answer!: (response: Response) => void;
  const base = fetch;
  const feedFetch = vi.fn((input: RequestInfo | URL) => String(input).includes("/feed?")
    ? new Promise<Response>((resolve) => { answer = resolve; })
    : base(input));
  vi.stubGlobal("fetch", feedFetch);
  prefetchChat("quince", "t_1");
  const view = open("/chat/quince?thread=t_1");
  await waitFor(() => expect(view.textContent).toContain("Old notes"));
  if (leaveFirst) {
    const before = peekCached(key);
    close();
    // The unread seed is left as it was, not stored again as a fresh answer.
    expect(peekCached(key)).toBe(before);
  }
  answer(new Response(null, { status: 404 }));
  await waitFor(() => expect(peekCached(key)).toBeUndefined());
  close();
  expect(peekCached(key)).toBeUndefined();
  expect(feedFetch.mock.calls.filter(([input]) => String(input).includes("/feed?"))).toHaveLength(1);
  vi.restoreAllMocks();
});
