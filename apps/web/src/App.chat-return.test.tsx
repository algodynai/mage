// @vitest-environment jsdom
import { findByRole, findByText, getByRole, queryByText, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

// The chat has no slow read of its own now, so the test puts one next to the real chat page.
const page = vi.hoisted(() => ({ slowRead: undefined as (() => Promise<string>) | undefined }));
vi.mock("./components/ChatView", async (importOriginal) => {
  const { ChatView } = await importOriginal<typeof import("./components/ChatView")>();
  const { createResource } = await import("solid-js");
  function SlowRead() {
    const [text] = createResource(() => page.slowRead, (read) => read());
    return <span hidden>{text()}</span>;
  }
  return { ChatView: () => <><ChatView /><SlowRead /></> };
});

const agent = { id: "demo", name: "Demo agent", durable: true, queueMode: "steer", sdk: "pi" };
const emptyFeed = { items: [], hasBefore: false, hasAfter: false, live: null };

class Socket {
  static readonly OPEN = 1;
  static open = new Set<Socket>();
  readonly readyState = 1;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  constructor() {
    Socket.open.add(this);
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() { Socket.open.delete(this); }
  static deliver(frame: object) {
    for (const socket of Socket.open) socket.onmessage?.({ data: JSON.stringify(frame) });
  }
}

let seq: number;
let root: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeAll(async () => {
  await Promise.all([
    import("./components/ChatView"),
    import("./pages/AgentCatalog"),
  ]);
});

beforeEach(() => {
  seq = 0;
  page.slowRead = undefined;
  Socket.open.clear();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState({}, "", "/chat/demo");
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), location.origin);
    switch (pathname) {
      case "/api/capabilities": return Response.json({ multiUser: false, extensions: {}, agents: [agent.id] });
      case "/api/me/agent-focus": return Response.json({ agentId: "demo", thread: null });
      case "/api/me/durable-mode": return Response.json({ enabled: true });
      case "/api/agents": return Response.json([agent]);
      case "/api/agents/demo": return Response.json(agent);
      case "/api/agents/demo/feed": return Response.json(emptyFeed);
      case "/api/agents/demo/suggestions": return Response.json([]);
      case "/api/agents/demo/threads": return Response.json([]);
      case "/api/agents/sessions": return Response.json({ items: [] });
      case "/api/chat-projects": return Response.json({ items: [] });
      case "/api/top-extensions": return Response.json({ extensions: [], mcp: [] });
      default: return Response.json({});
    }
  }));
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  dispose?.();
  root.remove();
  resetCapabilitiesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function snapshot(live: object | null, items: object[] = []) {
  Socket.deliver({ type: "feed_snapshot", agentId: "demo", seq: ++seq, items, hasBefore: false, live });
}

it.each([
  ["the Chats link", () => getByRole(root, "link", { name: "Chats" }).click()],
  ["the Back button", () => history.back()],
])("opens the chat from Agents with %s while a read is slow and the agent streams", async (_name, goBack) => {
  vi.spyOn(console, "error");
  dispose = render(() => <App />, root);
  await findByRole(root, "region", { name: "Chat transcript" });
  getByRole(root, "link", { name: "Agents" }).click();
  await findByRole(root, "link", { name: "Chat with Demo agent" });
  // The router writes the history entry after the page is on screen.
  await waitFor(() => expect(location.pathname).toBe("/agents"));

  const read = Promise.withResolvers<string>();
  const reading = Promise.withResolvers<void>();
  page.slowRead = () => { reading.resolve(); return read.promise; };
  goBack();
  await reading.promise;
  await new Promise((resolve) => setTimeout(resolve, 20));
  snapshot({ text: "Working on it", reasoning: "", toolCalls: [] });
  snapshot(null);
  read.resolve("done");

  await findByRole(root, "region", { name: "Chat transcript" });
  expect(queryByText(root, "This page hit an error")).toBeNull();
  snapshot(null, [{ id: "m_1", role: "assistant", text: "Pears are counted", timestamp: 1, toolCallCount: 0 }]);
  await findByText(root, "Pears are counted");

  const composer = getByRole<HTMLTextAreaElement>(root, "textbox");
  composer.value = "Thanks";
  composer.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await waitFor(() => expect(getByRole<HTMLButtonElement>(root, "button", { name: "Send message" }).disabled).toBe(false));
});
