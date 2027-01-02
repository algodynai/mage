// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { queryByRole } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { SessionSearch, openSessionSearch } from "./SessionSearch";
import { saveDurableMode } from "../api/durable-mode";
import { forgetGatewayList } from "../api/gateway";
import { clearCached } from "../api/cache";
import { startAgentActivity } from "../lib/agent-activity";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { resetExtensionItemsForTests } from "../lib/extension-items";
import { resetSidebarArrangementForTests } from "../lib/sidebar-arrangement";
import { defaultAvatarSources, defaultAvatarUrl } from "../lib/default-avatar.fixture";

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
const fetchMock = vi.fn<typeof fetch>();

beforeAll(async () => {
  await import("./SearchPalette");
});

const LOCAL = "/api/chat-search?q=";
const linkedSearch = (gateway: string, query: string) => `/api/relay/gateways/${gateway}/api/chat-search?q=${query}`;
const chatHit = (snippet: string, timestamp: number, more: object = {}) =>
  ({ kind: "chat", agentId: "pif", agentName: "Pif", id: "m_1", role: "assistant", snippet, timestamp, ...more });
const answer = (items: object[], capped = false) => Response.json({ items, capped });

async function naturalConversations(enabled: boolean) {
  fetchMock.mockResolvedValueOnce(Response.json({ enabled }));
  await saveDurableMode(enabled);
  fetchMock.mockClear();
}

beforeEach(async () => {
  history.replaceState({}, "", "/agents");
  container = document.createElement("div");
  document.body.appendChild(container);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  forgetGatewayList();
  // Most tests here are about session search only.
  await naturalConversations(false);
  fetchMock.mockImplementation(async (url) => Response.json(String(url) === "/api/agents" ? [] : { items: [] }));
});

afterEach(() => {
  dispose?.();
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount() {
  dispose = render(
    () => (
      <Router
        root={(props) => (
          <>
            <SessionSearch />
            {props.children}
          </>
        )}
      >
        <Route
          path="*"
          component={() => <button onClick={openSessionSearch}>Search</button>}
        />
      </Router>
    ),
    container
  );
}

function input() {
  return container.querySelector<HTMLInputElement>(
    '[aria-label="Search chats"]'
  )!;
}

function key(value: string, modifier: "metaKey" | "ctrlKey" = "metaKey") {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: value,
      [modifier]: true,
      bubbles: true,
      cancelable: true,
    })
  );
}

function typeQuery(value: string) {
  input().value = value;
  input().dispatchEvent(new Event("input", { bubbles: true }));
}

describe("session search", () => {
  it("shows an esc chip with an empty query and a Clear button that empties it and keeps focus", async () => {
    mount();
    key("k");
    await vi.waitFor(() => expect(document.activeElement).toBe(input()));
    expect(container.querySelector("kbd")?.textContent).toBe("esc");
    expect(container.querySelector('[aria-label="Clear search"]')).toBeNull();
    typeQuery("pears");
    expect(container.querySelector('.session-search-field kbd')).toBeNull();
    const clear = container.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!;
    expect(clear.tabIndex).toBe(-1);
    clear.click();
    expect(input().value).toBe("");
    expect(document.activeElement).toBe(input());
    expect(container.querySelector('.session-search-field kbd')?.textContent).toBe("esc");
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("has no visible close button and dismisses with a downward touch swipe", async () => {
    mount();
    key("k");
    await vi.waitFor(() => expect(document.activeElement).toBe(input()));
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(queryByRole(dialog, "button", { name: /cancel|close/i })).toBeNull();
    const touch = (type: "touchstart" | "touchend", x: number, y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "touches", { value: type === "touchstart" ? [{ clientX: x, clientY: y }] : [] });
      Object.defineProperty(event, "changedTouches", { value: type === "touchend" ? [{ clientX: x, clientY: y }] : [] });
      dialog.dispatchEvent(event);
    };
    touch("touchstart", 100, 100);
    touch("touchend", 104, 130);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    touch("touchstart", 100, 100);
    touch("touchend", 100, 220);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("ignores a downward swipe that starts in a scrolled results list", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      Response.json({
        items: [{ agentId: "sage", sessionId: "one", title: "Chat", lastActivity: Date.now() }],
      })
    );
    mount();
    key("k");
    typeQuery("chat");
    await vi.advanceTimersByTimeAsync(200);
    const list = container.querySelector(".session-search-results")!;
    const touch = (type: "touchstart" | "touchend", y: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "touches", { value: type === "touchstart" ? [{ clientX: 100, clientY: y }] : [] });
      Object.defineProperty(event, "changedTouches", { value: type === "touchend" ? [{ clientX: 100, clientY: y }] : [] });
      list.dispatchEvent(event);
    };
    list.scrollTop = 120;
    touch("touchstart", 100);
    list.scrollTop = 0;
    touch("touchend", 220);
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it("shows Searching… while nothing has answered", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    mount();
    key("k");
    typeQuery("pears");
    await vi.advanceTimersByTimeAsync(200);
    const status = container.querySelector('[role="status"]')!;
    expect(status.textContent).toBe("Searching…");
  });

  it("offers Try again after a failure and runs the same query again", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => new Response(null, { status: 503 }));
    mount();
    key("k");
    typeQuery("pears");
    await vi.advanceTimersByTimeAsync(200);
    const searches = () => fetchMock.mock.calls.filter(([url]) => String(url) === "/api/agents/sessions/search?q=pears").length;
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t search your chats.");
    expect(searches()).toBe(1);
    fetchMock.mockImplementation(async (url) => Response.json(String(url) === "/api/agents" ? [] : { items: [
      { agentId: "sage", sessionId: "one", title: "Pear notes", lastActivity: Date.now() },
    ] }));
    Array.from(container.querySelectorAll<HTMLButtonElement>('[role="alert"] button')).find((button) => button.textContent === "Try again")!.click();
    await vi.advanceTimersByTimeAsync(200);
    expect(searches()).toBe(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="option"]')?.textContent).toContain("Pear notes");
  });

  it("opens from any page with a focused, explanatory input and no recent sessions", async () => {
    mount();
    key("k");
    await vi.waitFor(() => expect(document.activeElement).toBe(input()));
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(input().placeholder).toBe("Search your chats");
    expect(container.querySelector('[role="option"]')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("debounces words and shows highlighted titles and snippets as safe text", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      Response.json({
        items: [
          {
            agentId: "sage",
            sessionId: "chat-1",
            title: "PgBouncer notes",
            firstUserMessage: "",
            lastActivity: Date.now(),
            match: "content",
            snippet: "Use pgbouncer with <script>alert(1)</script> pools",
          },
        ],
      })
    );
    mount();
    key("k");
    typeQuery("PgBouncer pools");
    await vi.advanceTimersByTimeAsync(199);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agents/sessions/search?q=PgBouncer+pools",
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    const option = container.querySelector('[role="option"]')!;
    expect(option.textContent).toContain("sage");
    expect(option.textContent).toContain("now");
    expect(option.textContent).toContain("<script>alert(1)</script>");
    expect(option.querySelector("script")).toBeNull();
    expect(
      Array.from(option.querySelectorAll("mark"), (mark) => mark.textContent)
    ).toEqual(["PgBouncer", "pgbouncer", "pools"]);
  });

  it("merges the hits of all gateways newest first and opens each kind of conversation at its message", async () => {
    vi.useFakeTimers();
    await naturalConversations(true);
    fetchMock.mockImplementation(async (input) => {
      switch (String(input)) {
        case "/api/agents/sessions/search?q=pears": return Response.json({ items: [{ agentId: "pif", sessionId: "old", title: "Old pears", lastActivity: 900 }] });
        case "/api/agents": return Response.json([{ id: "pif", name: "Pif", durable: true }]);
        case "/api/relay/gateways": return Response.json({ gateways: [{ name: "mbp" }] });
        case LOCAL + "pears": return answer([
          chatHit("Main pears", 600, { role: "user", id: "m_3" }),
          chatHit("Thread pears", 400, { id: "m_4", threadId: "th 1", threadTitle: "Harvest" }),
          { kind: "room", roomId: "r1", roomName: "Orchard", sender: "Alice", id: "r_2", role: "user", snippet: "Room pears", timestamp: 200 },
        ]);
        case linkedSearch("mbp", "pears"): return answer([
          chatHit("Linked pears", 500, { agentId: "grug@mbp", agentName: "Grug", id: "m_5", threadId: "th2", threadTitle: "Chords" }),
          { kind: "room", roomId: "r9@mbp", roomName: "Band", sender: "Grug", threadId: "th3", threadTitle: "Tour", id: "t_1", role: "assistant", snippet: "Linked room pears", timestamp: 100 },
          chatHit("Linked main pears", 50, { agentId: "grug@mbp", agentName: "Grug", id: "m_6" }),
        ]);
        default: return Response.json({ items: [] });
      }
    });
    mount();
    const search = async () => {
      key("k");
      typeQuery("pears");
      await vi.advanceTimersByTimeAsync(200);
    };
    const options = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    await search();
    expect(options().map((option) => option.querySelector(".session-search-line")?.textContent?.replace(/(now|[A-Z][a-z]{2} \d+(, \d{4})?)$/, ""))).toEqual([
      "Pif· You", "Grug@mbp· Chords", "Pif· Harvest", "Orchard· Alice", "Band@mbp· Tour· Grug", "Grug@mbp", "Old pears· Pif",
    ]);
    expect(options()[3]!.querySelector(".session-search-avatar")?.textContent).toBe("#");
    const links = [
      "/chat/pif#m=m_3", "/chat/grug%40mbp?thread=th2#m=m_5", "/chat/pif?thread=th%201#m=m_4", "/rooms/r1#m=r_2",
      "/rooms/mbp/r9?thread=th3#m=t_1", "/chat/grug%40mbp#m=m_6",
    ];
    for (const [index, link] of links.entries()) {
      if (index) await search();
      options()[index]!.click();
      await vi.advanceTimersByTimeAsync(0);
      expect(location.pathname + location.search + location.hash).toBe(link);
      history.replaceState({}, "", "/agents");
      window.dispatchEvent(new PopStateEvent("popstate"));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/feed/search"))).toEqual([]);
  });

  it("sends one chat search per gateway and shows local hits while a linked gateway is pending, then names it when it times out", async () => {
    vi.useFakeTimers();
    await naturalConversations(true);
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [{ name: "mbp" }, { name: "old" }] }));
      if (url === LOCAL + "pears") return Promise.resolve(answer([chatHit("Local pears", 100)]));
      if (url === linkedSearch("old", "pears")) return Promise.resolve(new Response(null, { status: 404 }));
      if (url === linkedSearch("mbp", "pears")) return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
      });
      return Promise.resolve(Response.json(url === "/api/agents" ? [] : { items: [] }));
    });
    mount();
    key("k");
    typeQuery("pears");
    await vi.advanceTimersByTimeAsync(200);
    const footer = () => container.querySelector(".session-search-footer")!.textContent;
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Still searching mbp…");
    expect(footer()).toContain("Could not search old.");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(footer()).not.toContain("Could not search mbp.");
    await vi.advanceTimersByTimeAsync(1);
    expect(footer()).toContain("Could not search mbp.");
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("chat-search")).sort())
      .toEqual([LOCAL + "pears", linkedSearch("mbp", "pears"), linkedSearch("old", "pears")]);
  });

  it("names a failed linked gateway when there are no hits, and offers Try again only for a local failure", async () => {
    vi.useFakeTimers();
    await naturalConversations(true);
    let localStatus = 200;
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/relay/gateways") return Response.json({ gateways: [{ name: "mbp" }] });
      if (url.startsWith(LOCAL)) return localStatus === 200 ? answer([]) : new Response(null, { status: localStatus });
      if (url.startsWith("/api/relay/gateways/")) return new Response(null, { status: 502 });
      return Response.json(url === "/api/agents" ? [] : { items: [] });
    });
    mount();
    key("k");
    typeQuery("pears");
    await vi.advanceTimersByTimeAsync(200);
    expect(container.textContent).toContain("No chat or message matches “pears”");
    expect(container.textContent).toContain("Could not search mbp.");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    localStatus = 500;
    typeQuery("plums");
    await vi.advanceTimersByTimeAsync(200);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t search your chats.");
    expect(container.textContent).toContain("Could not search mbp.");
  });

  it("sends no chat search when Natural conversations is off", async () => {
    vi.useFakeTimers();
    mount();
    key("k");
    typeQuery("pears");
    await vi.advanceTimersByTimeAsync(200);
    expect(fetchMock.mock.calls.map(([url]) => String(url)).sort()).toEqual(["/api/agents", "/api/agents/sessions/search?q=pears"]);
    expect(container.textContent).toContain("No chat mentions “pears”");
  });

  it("shows the default avatar for a result whose agent has no avatar", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      Response.json({
        items: [{ agentId: "sage", sessionId: "chat-1", title: "Notes", firstUserMessage: "", lastActivity: Date.now(), match: "title" }],
      })
    );
    mount();
    key("k");
    typeQuery("Notes");
    await vi.advanceTimersByTimeAsync(200);
    expect(defaultAvatarSources(container)).toContain(defaultAvatarUrl("sage"));
  });

  it("aborts immediately on input and only the latest request can change results or loading", async () => {
    vi.useFakeTimers();
    const pending: Array<{
      resolve: (response: Response) => void;
      signal: AbortSignal;
    }> = [];
    fetchMock.mockImplementation(
      (url, init) =>
        String(url) === "/api/agents" ? Promise.resolve(Response.json([])) : new Promise((resolve) => {
          pending.push({ resolve, signal: init!.signal as AbortSignal });
        })
    );
    mount();
    key("k");
    typeQuery("old");
    await vi.advanceTimersByTimeAsync(200);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Searching"
    );
    typeQuery("new");
    expect(pending[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    pending[0].resolve(
      Response.json({
        items: [
          { agentId: "old", sessionId: "old", firstUserMessage: "Old result" },
        ],
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector('[role="option"]')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Searching"
    );
    pending[1].resolve(Response.json({ items: [] }));
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "No chat mentions “new”. Try fewer or different words."
    );
  });

  it("moves selection with arrows and opens the selected chat with Enter", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      Response.json({
        items: [
          { agentId: "first", sessionId: "one", title: "First chat" },
          {
            agentId: "sage/one",
            sessionId: "project chat&two",
            title: "Second chat",
          },
        ],
      })
    );
    mount();
    key("k", "ctrlKey");
    typeQuery("chat");
    await vi.advanceTimersByTimeAsync(200);
    const selected = () =>
      container.querySelector('[role="option"][aria-selected="true"]')
        ?.textContent;
    expect(selected()).toContain("First chat");
    input().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      })
    );
    expect(selected()).toContain("Second chat");
    input().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowUp",
        bubbles: true,
        cancelable: true,
      })
    );
    expect(selected()).toContain("First chat");
    input().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      })
    );
    input().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(location.pathname + location.search).toBe(
      "/chat/sage%2Fone?session=project%20chat%26two"
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps keyboard focus in search and consumes Escape before the chat below it", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      Response.json({
        items: [{ agentId: "sage", sessionId: "one", title: "Chat" }],
      })
    );
    mount();
    const trigger = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Search"
    )!;
    trigger.focus();
    trigger.click();
    await vi.advanceTimersByTimeAsync(0);
    typeQuery("chat");
    await vi.advanceTimersByTimeAsync(200);
    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    input().dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input());
    const chatEscape = vi.fn();
    window.addEventListener("keydown", chatEscape);
    input().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    );
    window.removeEventListener("keydown", chatEscape);
    expect(chatEscape).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("ignores stale failures, reports current failures and recovers on the next query", async () => {
    vi.useFakeTimers();
    let rejectOld: (error: Error) => void = () => {};
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject;
        })
    );
    mount();
    key("k");
    typeQuery("old");
    await vi.advanceTimersByTimeAsync(200);
    typeQuery("current");
    fetchMock.mockResolvedValueOnce(
      Response.json({
        items: [
          {
            agentId: "sage",
            sessionId: "assistant-only-42",
            firstUserMessage: "",
            lastActivity: Date.now(),
          },
        ],
      })
    );
    await vi.advanceTimersByTimeAsync(200);
    rejectOld(new Error("Late failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="option"]')?.textContent).toContain(
      "assistant-only-42"
    );
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    typeQuery("unavailable");
    await vi.advanceTimersByTimeAsync(200);
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.querySelector("span")?.textContent).toBe("Couldn’t search your chats.");
    expect(alert.querySelector("button")?.textContent).toBe("Try again");
    typeQuery("retry");
    await vi.advanceTimersByTimeAsync(200);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "No chat mentions “retry”"
    );
    typeQuery("   ");
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("opens clicked results and leaves Cmd/Ctrl+K inactive on login", async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(
      Response.json({
        items: [
          {
            agentId: "sage",
            sessionId: "one",
            title: "Chat",
            lastActivity: Date.now(),
          },
        ],
      })
    );
    mount();
    key("k");
    typeQuery("chat");
    await vi.advanceTimersByTimeAsync(200);
    container.querySelector<HTMLButtonElement>('[role="option"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(location.pathname + location.search).toBe("/chat/sage?session=one");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    dispose?.();
    history.replaceState({}, "", "/login");
    mount();
    key("k");
    key("k", "ctrlKey");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
});

it("says Searching… with hits when only the session search is pending", async () => {
  vi.useFakeTimers();
  await naturalConversations(true);
  fetchMock.mockImplementation((request) => {
    const url = String(request);
    if (url === "/api/agents") return Promise.resolve(Response.json([]));
    if (url.startsWith("/api/agents/sessions/search")) return new Promise(() => {});
    if (url === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [] }));
    return Promise.resolve(answer([chatHit("Revolut main", 100)]));
  });
  mount();
  key("k");
  typeQuery("revolut");
  await vi.advanceTimersByTimeAsync(200);
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Searching messages…");
});

it("stays silent about a failed source when the other one has hits", async () => {
  vi.useFakeTimers();
  await naturalConversations(true);
  fetchMock.mockImplementation(async (request) => {
    const url = String(request);
    if (url.startsWith("/api/agents/sessions/search")) return new Response(null, { status: 500 });
    if (url === "/api/agents") return Response.json([]);
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    return answer([chatHit("Revolut main", 100)]);
  });
  mount();
  key("k");
  typeQuery("revolut");
  await vi.advanceTimersByTimeAsync(200);
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("says which gateway has more matches than the palette shows", async () => {
  vi.useFakeTimers();
  await naturalConversations(true);
  fetchMock.mockImplementation(async (request) => {
    const url = String(request);
    if (url.startsWith("/api/agents/sessions/search")) return Response.json({ items: [] });
    if (url === "/api/agents") return Response.json([]);
    if (url === "/api/relay/gateways") return Response.json({ gateways: [{ name: "mbp" }] });
    return answer([chatHit("Pear", 100)], true);
  });
  mount();
  key("k");
  typeQuery("pear");
  await vi.advanceTimersByTimeAsync(200);
  expect(Array.from(container.querySelectorAll(".session-search-capped"), (line) => line.textContent)).toEqual([
    "Showing the 50 latest matches. Add a word to narrow them.",
    "Showing the 50 latest matches of mbp. Add a word to narrow them.",
  ]);
});

it("shows the move, open and close keys under the results and no Capped line otherwise", async () => {
  vi.useFakeTimers();
  fetchMock.mockResolvedValue(Response.json({ items: [{ agentId: "sage", sessionId: "one", title: "Chat", lastActivity: Date.now() }] }));
  mount();
  key("k");
  typeQuery("chat");
  await vi.advanceTimersByTimeAsync(200);
  const footer = container.querySelector(".session-search-footer")!;
  expect(Array.from(footer.querySelectorAll("kbd"), (chip) => chip.textContent)).toEqual(["↑", "↓", "↵", "esc"]);
  expect(footer.textContent).toContain("Move");
  expect(footer.textContent).toContain("Open");
  expect(footer.textContent).toContain("Close");
  expect(footer.textContent).not.toContain("latest matches");
});

it("shows the full date on hover and a short date for old hits", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 20, 12, 0), toFake: ["Date", "setTimeout", "clearTimeout"] });
  fetchMock.mockResolvedValue(Response.json({ items: [{ agentId: "sage", sessionId: "one", title: "Chat", lastActivity: new Date(2026, 10, 14, 19, 53).getTime() }] }));
  mount();
  key("k");
  typeQuery("chat");
  await vi.advanceTimersByTimeAsync(200);
  const time = container.querySelector("time")!;
  expect(time.textContent).toBe("Nov 14");
  expect(time.title).toBe("November 14, 2026 at 7:53 PM");
});

it("walks current results and Older chats in order and opens the exact legacy anchor", async () => {
  vi.useFakeTimers();
  await naturalConversations(true);
  fetchMock.mockImplementation(async (request) => {
    switch (String(request)) {
      case "/api/agents/sessions/search?q=tiles":
        return Response.json({ items: [
          { agentId: "orchard", sessionId: "catalog", title: "Tiles in the catalog", legacy: true },
          { agentId: "remote@studio", sessionId: "remote", title: "Linked tiles", legacy: true, messageIndex: 5 },
          { agentId: "bench", sessionId: "live", title: "Live tiles" },
          { agentId: "orchard", sessionId: "tile#plan%23", title: "Old samples", legacy: true, messageIndex: 0 },
        ] });
      case "/api/agents": return Response.json([{ id: "orchard", name: "Orchard", durable: true }]);
      case LOCAL + "tiles":
        return answer([chatHit("Today's tiles", 100, { agentId: "orchard", agentName: "Orchard", id: "m_3", role: "user" })]);
      case "/api/relay/gateways": return Response.json({ gateways: [] });
      default: throw new Error("Unexpected request");
    }
  });
  mount();
  const search = async () => {
    key("k");
    typeQuery("tiles");
    await vi.advanceTimersByTimeAsync(200);
  };
  const press = (key: string) => input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const options = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="option"]'));
  const group = () => container.querySelector('[role="group"]:last-of-type');
  const active = () => document.getElementById(input().getAttribute("aria-activedescendant") ?? "");

  await search();
  expect(group()?.textContent).toContain("Older chats");
  expect(options().map((option) => option.querySelector(".session-search-title")?.textContent)).toEqual([
    "Orchard", "Linked tiles", "Live tiles", "Tiles in the catalog", "Old samples",
  ]);
  expect(options().map((option) => option.querySelector(".session-search-muted")?.textContent)).toEqual([
    "· You", "· remote@studio", "· bench", "· Orchard", "· Orchard",
  ]);
  expect(group()?.querySelector(".session-search-group-head")?.textContent).toBe("Older chatsBefore Natural conversations · open read-only");
  expect(options().map((option) => group()?.contains(option))).toEqual([false, false, false, true, true]);
  expect(active()).toBe(options()[0]);
  for (const index of [1, 2, 3]) {
    press("ArrowDown");
    expect(active()).toBe(options()[index]);
  }
  press("Enter");
  await vi.advanceTimersByTimeAsync(0);
  expect(location.pathname + location.search + location.hash).toBe("/chat/orchard?session=catalog");

  await search();
  press("ArrowUp");
  expect(active()).toBe(options()[4]);
  press("Enter");
  await vi.advanceTimersByTimeAsync(0);
  expect(location.pathname + location.search + location.hash).toBe("/chat/orchard?session=tile%23plan%2523#legacy-message=0");

  await search();
  options()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(location.pathname + location.search + location.hash).toBe("/chat/remote%40studio?session=remote");
});

it("keeps the previous hits while the query changes, and does not open them with Enter", async () => {
  vi.useFakeTimers();
  const answers = new Map<string, (response: Response) => void>();
  fetchMock.mockImplementation((request) => {
    const url = String(request);
    if (url === "/api/agents") return Promise.resolve(Response.json([]));
    return new Promise((resolve) => { answers.set(new URL(url, "http://x").searchParams.get("q")!, resolve); });
  });
  const answer = async (query: string, titles: string[]) => {
    answers.get(query)!(Response.json({ items: titles.map((title) => ({ agentId: "sage", sessionId: title, title })) }));
    await vi.advanceTimersByTimeAsync(0);
  };
  const titles = () => Array.from(container.querySelectorAll('[role="option"] .session-search-title'), (title) => title.textContent);
  const list = () => container.querySelector('[role="listbox"]');
  mount();
  key("k");
  typeQuery("pear");
  await vi.advanceTimersByTimeAsync(200);
  await answer("pear", ["Pear notes", "Pear pie"]);

  typeQuery("pears");
  expect(titles()).toEqual(["Pear notes", "Pear pie"]);
  expect(list()?.getAttribute("aria-busy")).toBe("true");
  input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  await vi.advanceTimersByTimeAsync(200);
  expect(titles()).toEqual(["Pear notes", "Pear pie"]);
  await answer("pears", ["Pears in May"]);
  expect(titles()).toEqual(["Pears in May"]);
  expect(list()?.getAttribute("aria-busy")).toBe("false");

  typeQuery("pears x");
  await vi.advanceTimersByTimeAsync(200);
  await answer("pears x", []);
  expect(list()).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain("No chat mentions “pears x”");

  typeQuery("");
  expect(container.querySelector('[role="status"]')).toBeNull();
});

describe("command palette", () => {
  const now = Date.now();
  const ago = (minutes: number) => now - minutes * 60_000;
  const quiet = { running: false, lastResponseAt: 0, excerpt: "", unread: false, mainUnread: false };
  const main = (minutes: number) => ({ ...quiet, mainMessageAt: ago(minutes), lastMessageAt: ago(minutes) });
  const thread = (id: string, title: string, minutes: number, more: object) =>
    ({ id, title, lastActivityAt: ago(minutes), excerpt: "Said", unread: false, working: false, ...more });
  const room = (id: string, name: string, minutes?: number) => ({ id, name, role: "owner", ownerUserId: "local",
    pinned: false, unread: false, working: false, roomWorking: false, ...(minutes ? { lastMessageAt: ago(minutes) } : {}) });

  type World = {
    agents: object[]; activity: Record<string, object>; threads: object[]; threadGateways: Record<string, boolean>;
    rooms: object[]; linkedRooms: object[]; extensions: object[]; tabs: boolean;
    chat: (url: string) => Promise<Response> | Response;
  };
  let world: World;
  let feed: ReturnType<typeof startAgentActivity> | undefined;

  beforeEach(() => {
    setCapabilitiesForTests({ multiUser: false });
    world = {
      agents: [{ id: "iris", name: "Iris", role: "Assistant" }, { id: "jony", name: "Jony", role: "Design Agent" },
        { id: "pom", name: "Pom" }],
      activity: { iris: main(12), jony: main(64) },
      threads: [thread("t1", "New sidebar", 8, { agentId: "jony" }),
        thread("t2", "Empty thread", 1, { agentId: "jony", excerpt: undefined })],
      threadGateways: {}, rooms: [room("web", "website", 20)], linkedRooms: [], extensions: [], tabs: false,
      chat: () => answer([]),
    };
    let stored: object = { items: [], pinned: [], groups: [] };
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs: world.tabs });
      if (url === "/api/me/sidebar-arrangement") {
        if (init?.method === "PUT") stored = JSON.parse(String(init.body));
        return Response.json(stored);
      }
      if (url === "/api/me/agent-activity") {
        return Response.json({ agents: world.activity, threads: world.threads, threadGateways: world.threadGateways });
      }
      if (url === "/api/agents") return Response.json(world.agents);
      if (url === "/api/rooms") return Response.json({ items: world.rooms });
      if (url === "/api/relay/gateways/mbp/api/rooms") return Response.json({ items: world.linkedRooms });
      if (url === "/api/relay/gateways") {
        return Response.json({ gateways: world.linkedRooms.length ? [{ name: "mbp" }] : [] });
      }
      if (url === "/api/me/sidebar-extensions") return Response.json({ extensions: world.extensions });
      if (url.includes("chat-search")) return world.chat(url);
      return Response.json({ items: [] });
    });
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    feed?.stop();
    feed = undefined;
    localStorage.clear();
    clearCached();
    resetSidebarArrangementForTests();
    resetExtensionItemsForTests();
    resetCapabilitiesForTests();
  });

  const options = () => Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
  const names = () => options().map((option) => option.querySelector(".session-search-name, .session-search-title")?.textContent);
  const selected = () => container.querySelector('[role="option"][aria-selected="true"] .session-search-name, [role="option"][aria-selected="true"] .session-search-title')?.textContent;
  const press = (key: string) => input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  const url = () => location.pathname + location.search + location.hash;

  /** The palette on a page, with Natural conversations on and the activity read as the app does it. */
  async function openPalette(path = "/chat/iris") {
    history.replaceState({}, "", path);
    const base = globalThis.fetch;
    await saveDurableMode(true);
    vi.stubGlobal("fetch", base);
    feed = startAgentActivity(() => {});
    mount();
    key("k");
    await vi.waitFor(() => expect(input()).not.toBeNull());
  }
  const listed = (expected: string[]) => vi.waitFor(() => expect(names()).toEqual(expected));

  it("opens with the chats, newest message first, without the open one, and Enter opens the newest", async () => {
    await openPalette();
    await listed(["New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    expect(input().placeholder).toBe("Go to a chat or search messages");
    expect(container.querySelector('[role="listbox"]')?.getAttribute("aria-label")).toBe("Recent");
    expect(container.querySelector('[role="group"]')).toBeNull();
    expect(options().map((option) => option.textContent)).toEqual([
      "New sidebarThread with Jony8m", "#websiteRoom20m", "JonyDesign Agent1h", "Empty threadThread with Jony", "PomAgent",
    ]);
    expect(options().map((option) => option.getAttribute("href"))).toEqual([
      "/chat/jony?thread=t1", "/rooms/web", "/chat/jony", "/chat/jony?thread=t2", "/chat/pom",
    ]);
    expect(selected()).toBe("New sidebar");
    press("Enter");
    await vi.waitFor(() => expect(url()).toBe("/chat/jony?thread=t1"));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each([false, true])("opens the main chat of a typed agent, also with a newer thread (tabs on: %s)", async (tabs) => {
    world.tabs = tabs;
    world.activity = { iris: main(12), jony: { ...main(64), unread: true, focusThread: "t1", lastResponseAt: ago(8) } };
    await openPalette();
    await listed(["New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    // The dot of the thread is not a dot of the main chat.
    expect(options()[2]!.querySelector('[role="img"]')).toBeNull();
    typeQuery("jony");
    await listed(["Jony", "New sidebar", "Empty thread"]);
    expect(container.querySelector('[role="listbox"]')?.getAttribute("aria-label")).toBe("Results");
    expect(container.querySelector('[role="group"] h2')?.textContent).toBe("Go to");
    press("Enter");
    await vi.waitFor(() => expect(url()).toBe("/chat/jony"));
  });

  it("shows five of seven or more name matches, and Show more opens the rest and selects the first new row", async () => {
    world.agents = [];
    world.threads = [];
    world.rooms = Array.from({ length: 7 }, (_, index) => room(`r${index}`, `plan ${index}`, index + 1));
    await openPalette("/agents");
    await listed(["plan 0", "plan 1", "plan 2", "plan 3", "plan 4", "plan 5", "plan 6"]);
    typeQuery("plan");
    expect(options().map((option) => option.textContent).at(-1)).toBe("Show 2 more");
    expect(options()).toHaveLength(6);
    press("ArrowUp");
    press("Enter");
    expect(names()).toEqual(["plan 0", "plan 1", "plan 2", "plan 3", "plan 4", "plan 5", "plan 6"]);
    expect(selected()).toBe("plan 5");
    typeQuery("plan ");
    typeQuery("pla");
    expect(options()).toHaveLength(6);
    world.rooms = world.rooms.slice(0, 6);
    window.dispatchEvent(new Event("focus"));
    await listed(["plan 0", "plan 1", "plan 2", "plan 3", "plan 4", "plan 5"]);
  });

  it("shows name matches while the message search runs, and late hits do not move the selection", async () => {
    let reply!: (response: Response) => void;
    world.chat = () => new Promise((resolve) => { reply = resolve; });
    await openPalette();
    await listed(["New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    typeQuery("jony");
    expect(names()).toEqual(["Jony", "New sidebar", "Empty thread"]);
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Searching messages…");
    press("ArrowDown");
    await vi.waitFor(() => expect(reply).toBeDefined());
    reply(answer([chatHit("Ask Jony", ago(1))]));
    await listed(["Jony", "New sidebar", "Empty thread", "Pif"]);
    expect(Array.from(container.querySelectorAll('[role="group"] h2'), (title) => title.textContent)).toEqual(["Go to", "Messages"]);
    expect(selected()).toBe("New sidebar");

    // The old hits are dimmed and do not open. A name match opens.
    typeQuery("jony s");
    expect(container.querySelector(".session-search-stale")?.textContent).toContain("Ask Jony");
    expect(selected()).toBe("New sidebar");
    press("ArrowDown");
    press("Enter");
    expect(url()).toBe("/chat/iris");
    press("ArrowUp");
    press("Enter");
    await vi.waitFor(() => expect(url()).toBe("/chat/jony?thread=t1"));
  });

  it("keeps the name matches when the message search fails, and offers Try again", async () => {
    world.chat = () => new Response(null, { status: 500 });
    await openPalette();
    await listed(["New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    typeQuery("web");
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t search your chats."));
    expect(names()).toEqual(["website"]);
    typeQuery("zzz");
    world.chat = () => answer([]);
    await vi.waitFor(() => expect(container.querySelector('[role="status"]')?.textContent)
      .toBe("No chat or message matches “zzz”. Try fewer or different words."));
  });

  it("moves a chat to the top on a new message, and not when it opens", async () => {
    await openPalette();
    await listed(["New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    press("ArrowDown");
    world.activity = { iris: main(12), jony: main(64), pom: main(1) };
    feed!.refresh();
    await listed(["Pom", "New sidebar", "website", "Jony", "Empty thread"]);
    expect(selected()).toBe("website");
    options()[3]!.click();
    await vi.waitFor(() => expect(url()).toBe("/chat/jony"));
    key("k");
    // Iris is not open now, so it is back at the place of its last message.
    await listed(["Pom", "New sidebar", "Iris", "website", "Empty thread"]);
  });

  const projects = { id: "projects", name: "Projects", status: "ok", entries: [],
    types: [{ id: "project", name: "Project", icon: "square-kanban" }],
    items: [
      { type: "project", id: "p1", key: "ext/projects/project/p1", title: "Billing tests", lastMessage: "Passed",
        activityAt: Date.now() - 300_000, question: "Ship it?", thread: { agentId: "lead", id: "th1" } },
      { type: "project", id: "all", key: "ext/projects/list", title: "Projects", list: "project" },
    ] };

  it("shows a project once and opens its chat, and no list row", async () => {
    world.extensions = [projects];
    await openPalette();
    await listed(["Billing tests", "New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    expect(options()[0]!.textContent).toBe("Billing testsProject5m");
    expect(options()[0]!.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Needs you");
    typeQuery("proj");
    expect(names()).toEqual([]);
    typeQuery("bill");
    press("Enter");
    await vi.waitFor(() => expect(url()).toBe("/chat/lead?thread=th1"));
  });

  it("shows and opens an agent, a room and a thread of a linked gateway", async () => {
    world.agents = [{ id: "scout@mbp", name: "Scout", role: "Scouting", gateway: "mbp" }];
    world.activity = { "scout@mbp": main(2) };
    world.threadGateways = { mbp: true };
    world.threads = [thread("t9", "Probe logs", 3, { agentId: "scout@mbp", gateway: "mbp", unread: true })];
    world.rooms = [];
    world.linkedRooms = [room("r9", "band", 4)];
    const targets = ["/chat/scout%40mbp", "/chat/scout%40mbp?thread=t9", "/rooms/mbp/r9"];
    await openPalette("/agents");
    await listed(["Scout", "Probe logs", "band"]);
    expect(options().map((option) => option.textContent)).toEqual([
      "Scout@mbp · Scouting2m", "Probe logsThread with Scout3m", "#band@mbp · Room4m",
    ]);
    expect(options()[1]!.title).toContain("mbp");
    expect(options()[1]!.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Unread");
    for (const [index, target] of targets.entries()) {
      if (index) {
        history.replaceState({}, "", "/agents");
        window.dispatchEvent(new PopStateEvent("popstate"));
        key("k");
        await listed(["Scout", "Probe logs", "band"]);
      }
      options()[index]!.click();
      await vi.waitFor(() => expect(url()).toBe(target));
    }
  });

  it("keeps a selected name match that a newer one pushes under Show more", async () => {
    world.agents = [];
    world.threads = [];
    world.rooms = Array.from({ length: 6 }, (_, index) => room(`r${index}`, `plan ${index}`, index + 2));
    await openPalette("/agents");
    await listed(["plan 0", "plan 1", "plan 2", "plan 3", "plan 4", "plan 5"]);
    typeQuery("plan");
    press("ArrowUp");
    expect(selected()).toBe("plan 5");
    world.rooms = [...world.rooms, room("r6", "plan 6", 1)];
    window.dispatchEvent(new Event("focus"));
    await listed(["plan 6", "plan 0", "plan 1", "plan 2", "plan 3", "plan 4", "plan 5"]);
    expect(selected()).toBe("plan 5");
  });

  it.each(["/chat/iris?session=old", "/chat/iris?run=job"])("lists the main chat of the agent on %s, which is not it", async (path) => {
    await openPalette(path);
    await listed(["New sidebar", "Iris", "website", "Jony", "Empty thread", "Pom"]);
  });

  const kanban = { id: "project", name: "Project", icon: "square-kanban" };
  const board = { name: "Board", icon: "square-kanban", path: "/x/projects/board/imp" };
  const archived = { extension: "projects", id: "imp", title: "Billing import", type: kanban, archived: true, role: "Lead", panel: board };
  const closedProject = (minutes: number) => ({ kind: "chat", agentId: "lead", agentName: "Project Lead", threadId: "imp1",
    title: "Billing import", lastMessageAt: ago(minutes), item: archived });
  const closedThread = (title: string, minutes: number, more: object = {}) =>
    ({ kind: "chat", agentId: "pom", agentName: "Pom", threadId: "c1", title, lastMessageAt: ago(minutes), ...more });
  const closedRoomThread = (title: string, minutes: number, more: object = {}) =>
    ({ kind: "room", roomId: "web", roomName: "website", threadId: "c2", messageId: "t_4", title, lastMessageAt: ago(minutes), ...more });
  const closedAnswer = (...closedChats: object[]) => Response.json({ items: [], capped: false, closedChats });

  it("shows closed threads and archived projects below the active name matches, only when the person types", async () => {
    world.extensions = [projects];
    world.rooms = [room("web", "website", 20), room("bill", "billing", 30)];
    world.threads = [thread("t1", "Export", 9, { agentId: "iris" })];
    world.chat = () => closedAnswer(closedThread("Billing notes", 1), closedRoomThread("Billing refunds", 2), closedProject(3));
    await openPalette("/agents");
    await listed(["Billing tests", "Export", "Iris", "website", "billing", "Jony", "Pom"]);
    typeQuery("bill");
    await listed(["Billing tests", "billing", "Billing notes", "Billing refunds", "Billing import"]);
    expect(options().slice(2).map((option) => option.textContent)).toEqual([
      "Billing notesClosed thread with Pom1m", "#Billing refundsClosed thread in #website2m", "Billing importArchived project3m",
    ]);
    expect(options().slice(2).map((option) => option.getAttribute("href"))).toEqual([
      "/chat/pom?thread=c1", "/rooms/web?thread=c2#m=t_4", "/chat/lead?thread=imp1",
    ]);
    expect(options()[3]!.querySelector(".session-search-sign")?.textContent).toBe("#");
    expect(options().slice(2).map((option) => option.querySelector('[role="img"]'))).toEqual([null, null, null]);
    expect(selected()).toBe("Billing tests");
    // A row that does not match the new text goes at once, while the search runs.
    typeQuery("billing ref");
    expect(names()).toEqual(["Billing refunds"]);
    press("Enter");
    await vi.waitFor(() => expect(url()).toBe("/rooms/web?thread=c2#m=t_4"));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("puts closed rows before the threads of a matching agent, and the name of that agent brings none", async () => {
    world.threads = [thread("t1", "New sidebar", 8, { agentId: "jony" })];
    world.chat = () => closedAnswer(closedThread("Jony handbook", 500, { agentId: "jony", agentName: "Jony" }), closedThread("Old plan", 1, { threadId: "c3", agentId: "jony", agentName: "Jony" }));
    await openPalette();
    typeQuery("jony");
    await listed(["Jony", "Jony handbook", "New sidebar"]);
  });

  it("shows no closed row for the answer of an older gateway", async () => {
    await openPalette();
    await listed(["New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    typeQuery("web");
    await vi.waitFor(() => expect(container.querySelector('.session-search-progress')).toBeNull());
    expect(names()).toEqual(["website"]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('.session-search-failed')).toBeNull();
  });

  it("shows and opens the closed rows of a linked gateway", async () => {
    world.linkedRooms = [room("r9", "band", 4)];
    world.chat = (url) => url.startsWith("/api/relay/gateways/mbp/") ? closedAnswer(
      closedThread("Probe notes", 2, { agentId: "scout@mbp", agentName: "Scout" }),
      closedRoomThread("Probe takes", 3, { roomId: "r9@mbp", roomName: "band" }),
    ) : closedAnswer();
    await openPalette("/agents");
    typeQuery("probe");
    await listed(["Probe notes", "Probe takes"]);
    expect(options().map((option) => option.textContent)).toEqual([
      "Probe notes@mbp · Closed thread with Scout2m", "#Probe takes@mbp · Closed thread in #band3m",
    ]);
    expect(options().map((option) => option.getAttribute("href"))).toEqual([
      "/chat/scout%40mbp?thread=c1", "/rooms/mbp/r9?thread=c2#m=t_4",
    ]);
  });

  it("shows the row of the sidebar alone for a thread or item that the answer still has as closed", async () => {
    world.extensions = [projects];
    world.threads = [thread("t1", "Billing export", 8, { agentId: "jony" })];
    world.chat = () => closedAnswer(
      closedThread("Billing export", 1, { agentId: "jony", agentName: "Jony", threadId: "t1" }),
      { ...closedProject(2), threadId: "th1", title: "Billing tests" },
      closedProject(3),
    );
    await openPalette();
    typeQuery("bill");
    await listed(["Billing tests", "Billing export", "Billing import"]);
    expect(options().map((option) => option.textContent)).toEqual([
      "Billing testsProject5m", "Billing exportThread with Jony8m", "Billing importArchived project3m",
    ]);
  });

  it("keeps the selected row when closed rows arrive above it", async () => {
    let reply!: (response: Response) => void;
    world.chat = () => new Promise((resolve) => { reply = resolve; });
    await openPalette();
    await listed(["New sidebar", "website", "Jony", "Empty thread", "Pom"]);
    // Only a thread of a matching agent: its name alone does not match.
    typeQuery("jony side");
    expect(names()).toEqual(["New sidebar"]);
    await vi.waitFor(() => expect(reply).toBeDefined());
    reply(closedAnswer(closedThread("Jony side notes", 1)));
    await listed(["Jony side notes", "New sidebar"]);
    expect(selected()).toBe("New sidebar");
    // A new text selects the first row again.
    typeQuery("jony sid");
    expect(selected()).toBe("Jony side notes");
  });

  it("keeps a selected message when the closed rows of a linked gateway arrive later", async () => {
    world.linkedRooms = [room("r9", "band", 4)];
    let reply!: (response: Response) => void;
    world.chat = (url) => url.startsWith("/api/relay/gateways/mbp/")
      ? new Promise((resolve) => { reply = resolve; })
      : answer([chatHit("The harvest is in.", ago(2), { threadId: "c9" })]);
    await openPalette("/agents");
    typeQuery("harvest");
    await listed(["Pif"]);
    await vi.waitFor(() => expect(reply).toBeDefined());
    reply(closedAnswer(closedThread("Harvest notes", 1, { agentId: "scout@mbp", agentName: "Scout" })));
    await listed(["Harvest notes", "Pif"]);
    expect(selected()).toBe("Pif");
    press("Enter");
    await vi.waitFor(() => expect(url()).toBe("/chat/pif?thread=c9#m=m_1"));
  });

  it("shows a message of a project with its icon and name, never with the name of the lead", async () => {
    const hit = (role: string, id: string, minutes: number) => chatHit("The invoices are in.", ago(minutes), {
      agentId: "lead", agentName: "Project Lead", id, role, threadId: "imp1", threadTitle: "Billing import", item: archived,
    });
    world.chat = () => answer([hit("user", "m_2", 2), hit("assistant", "m_3", 3)]);
    await openPalette("/agents");
    typeQuery("invoices");
    await listed(["Billing import", "Billing import"]);
    expect(options().map((option) => option.textContent)).toEqual([
      "Billing import· You2mThe invoices are in.", "Billing import3mThe invoices are in.",
    ]);
    const face = options()[0]!.querySelector(".session-search-avatar")!;
    expect(face.querySelector(".lucide-square-kanban")).not.toBeNull();
    options()[1]!.click();
    await vi.waitFor(() => expect(url()).toBe("/chat/lead?thread=imp1#m=m_3"));
  });

  it("has a close button for a phone", async () => {
    await openPalette();
    container.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
});
