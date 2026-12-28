// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { queryByRole } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { SessionSearch, openSessionSearch } from "./SessionSearch";
import { defaultAvatarSources, defaultAvatarUrl } from "../lib/default-avatar.fixture";

let container: HTMLDivElement;
let dispose: (() => void) | undefined;
const fetchMock = vi.fn<typeof fetch>();

beforeAll(async () => {
  await import("./SearchPalette");
});

beforeEach(() => {
  history.replaceState({}, "", "/agents");
  container = document.createElement("div");
  document.body.appendChild(container);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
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

  it("shows caller-scoped Durable hits newest first and navigates with the message hash", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (input) => {
      switch (String(input)) {
        case "/api/agents/sessions/search?q=pears": return Response.json({ items: [] });
        case "/api/agents": return Response.json([
          { id: "orchard", name: "Orchard", durable: true }, { id: "market", name: "Market", durable: true },
          { id: "classic", name: "Classic" }, { id: "other@remote", durable: true },
        ]);
        case "/api/agents/orchard/feed/search?q=pears&limit=20":
          return Response.json({ hits: [{ id: "m_3", role: "user", snippet: "Count pears", timestamp: 100 }] });
        case "/api/agents/market/feed/search?q=pears&limit=20":
          return Response.json({ hits: [{ id: "m_7", role: "assistant", snippet: "Four pears", timestamp: 200 }] });
        default: throw new Error("Unexpected request");
      }
    });
    mount();
    key("k");
    typeQuery("pears");
    await vi.advanceTimersByTimeAsync(200);
    const options = container.querySelectorAll<HTMLButtonElement>('[role="option"]');
    expect(options).toHaveLength(2);
    expect(options[0].querySelector(".session-search-title")?.textContent).toBe("Market");
    expect(options[0].textContent).not.toContain("· You");
    expect(options[0].textContent).toContain("Four pears");
    expect(options[1].querySelector(".session-search-title")?.textContent).toBe("Orchard");
    expect(options[1].textContent).toContain("· You");
    expect(options[1].textContent).toContain("Count pears");
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/agents")).toHaveLength(1);
    options[0].click();
    await vi.advanceTimersByTimeAsync(0);
    expect(window.location.pathname + window.location.hash).toBe("/chat/market#m=m_7");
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

it("names the agents still searching while some hits are already shown, and falls back to Searching…", async () => {
  vi.useFakeTimers();
  const answers: Record<string, (response: Response) => void> = {};
  fetchMock.mockImplementation((request) => {
    const url = String(request);
    if (url === "/api/agents") return Promise.resolve(Response.json([
      { id: "pif", name: "Pif", durable: true }, { id: "ray", name: "Ray", durable: true }, { id: "trevor", name: "Trevor", durable: true },
    ]));
    if (url.startsWith("/api/agents/sessions/search")) return Promise.resolve(Response.json({ items: [] }));
    const search = /^\/api\/agents\/(\w+)\/feed\/search/.exec(url);
    return new Promise((resolve) => { answers[search![1]] = resolve; });
  });
  mount();
  key("k");
  typeQuery("revolut");
  await vi.advanceTimersByTimeAsync(200);
  const status = () => container.querySelector('[role="status"]')?.textContent;
  expect(status()).toBe("Searching…");
  answers.pif(Response.json({ hits: [{ id: "m_1", role: "assistant", snippet: "Revolut main", timestamp: 100 }] }));
  await vi.advanceTimersByTimeAsync(0);
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(status()).toBe("Still searching Ray and Trevor…");
  answers.ray(Response.json({ hits: [] }));
  await vi.advanceTimersByTimeAsync(0);
  expect(status()).toBe("Still searching Trevor…");
  answers.trevor(Response.json({ hits: [] }));
  await vi.advanceTimersByTimeAsync(0);
  expect(status()).toBeUndefined();
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
});

it("says Searching… with hits when only the session search is pending", async () => {
  vi.useFakeTimers();
  fetchMock.mockImplementation((request) => {
    const url = String(request);
    if (url === "/api/agents") return Promise.resolve(Response.json([{ id: "pif", name: "Pif", durable: true }]));
    if (url.startsWith("/api/agents/sessions/search")) return new Promise(() => {});
    return Promise.resolve(Response.json({ hits: [{ id: "m_1", role: "user", snippet: "Revolut main", timestamp: 100 }] }));
  });
  mount();
  key("k");
  typeQuery("revolut");
  await vi.advanceTimersByTimeAsync(200);
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(container.querySelector('[role="status"]')?.textContent).toBe("Searching…");
});

it("stays silent about a failed source when the other one has hits", async () => {
  vi.useFakeTimers();
  fetchMock.mockImplementation(async (request) => {
    const url = String(request);
    if (url.startsWith("/api/agents/sessions/search")) return new Response(null, { status: 500 });
    if (url === "/api/agents") return Response.json([{ id: "pif", name: "Pif", durable: true }]);
    return Response.json({ hits: [{ id: "m_1", role: "user", snippet: "Revolut main", timestamp: 100 }] });
  });
  mount();
  key("k");
  typeQuery("revolut");
  await vi.advanceTimersByTimeAsync(200);
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(1);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("tells the user when an agent's search returned its full 20 matches", async () => {
  vi.useFakeTimers();
  const hits = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `m_${index}`, role: "assistant", snippet: `Pear ${index}`, timestamp: index }));
  fetchMock.mockImplementation(async (request) => {
    const url = String(request);
    if (url.startsWith("/api/agents/sessions/search")) return Response.json({ items: [] });
    if (url === "/api/agents") return Response.json([{ id: "ray", name: "Ray", durable: true }, { id: "pif", name: "Pif", durable: true }]);
    return Response.json({ hits: hits(url.includes("/pif/") ? 20 : 19) });
  });
  mount();
  key("k");
  typeQuery("pear");
  await vi.advanceTimersByTimeAsync(200);
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(39);
  expect(container.textContent).toContain("Showing Pif’s 20 latest matches. Add a word to narrow them.");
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
      case "/api/agents/orchard/feed/search?q=tiles&limit=20":
        return Response.json({ hits: [{ id: "m_3", role: "user", snippet: "Today's tiles", timestamp: 100 }] });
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
  const group = () => container.querySelector('[role="group"]');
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
