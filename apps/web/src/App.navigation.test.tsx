// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findByRole, findByText, getByRole, queryByRole, queryByText, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { peekCached } from "./api/cache";
import { skillsQuery } from "./lib/page-reads";
import { capabilities, resetCapabilitiesForTests } from "./lib/capabilities";
import { setSidebarCollapsedPersistent } from "./lib/layout";

const { user, runUser, auth } = vi.hoisted(() => ({
  auth: { setPending: (_pending: boolean) => {} },
  runUser: { id: "demo-run-admin", name: "Run admin", email: "run-admin@example.test", approved: true, role: "superadmin" },
  user: { id: "demo-admin", name: "Demo admin", email: "admin@example.test", approved: true, role: "superadmin" },
}));
vi.mock("./auth/client", async () => {
  const { createSignal } = await import("solid-js");
  const [pending, setPending] = createSignal(false);
  auth.setPending = setPending;
  return { useSession: () => () => ({ data: signedOut ? undefined : { user: durableMode ? runUser : user }, isPending: pending() }) };
});

const agent = { id: "demo", name: "Demo agent", description: "Navigation fixture" };
const session = { agentId: "demo", sessionId: "demo-chat", title: "Demo conversation", lastActivity: Date.now() };
const project = { id: "demo-project", name: "Demo project", createdAt: Date.now(), updatedAt: Date.now() };
const skills = { mine: [], sharedWithMe: [], agent: [] };
let multiUser: boolean;
let durableMode: boolean;
let signedOut: boolean;
let sessions: (typeof session)[];
let delayed: { path: string; requested: () => void; response: Promise<Response> } | undefined;
let root: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  multiUser = false;
  durableMode = false;
  signedOut = false;
  sessions = [session];
  auth.setPending(false);
  delayed = undefined;
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState({}, "", "/agents");
  setSidebarCollapsedPersistent(false);
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readonly readyState = 0;
    close() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, search } = new URL(String(input), location.origin);
    const waiting = delayed;
    if (waiting?.path === pathname + search) {
      delayed = undefined;
      waiting.requested();
      if (!init?.signal) return waiting.response;
      const signal = init.signal;
      return new Promise<Response>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
        void waiting.response.then(resolve).finally(() => signal.removeEventListener("abort", abort));
      });
    }
    switch (pathname) {
      case "/api/capabilities": return Response.json({ multiUser, user: multiUser ? (durableMode ? runUser : user) : undefined, extensions: durableMode ? { scheduler: true } : {}, agents: [agent.id], enableCronMonitoring: durableMode || undefined });
      case "/api/top-extensions": return Response.json({ extensions: [], mcp: [] });
      case "/api/agents/demo/extensions": return Response.json({ extensions: [] });
      case "/api/agents/demo": return Response.json(agent);
      case "/api/agents": return Response.json([agent]);
      case "/api/agents/sessions": return Response.json({ items: sessions });
      case "/api/chat-projects": return Response.json({ items: [project] });
      case "/api/dashboards": return Response.json({ owned: [], shared: [] });
      case "/api/teams": return Response.json({ teams: [] });
      case "/api/admin/forks": return Response.json({ forks: [] });
      case "/api/skills": return Response.json(skills);
      case "/api/schedules/demo/job-1/runs/run-1/trace": return Response.json({
        run: { id: "run-1", jobId: "job-1", agentId: "demo", firedAt: "2026-12-11T07:00:00Z", startedAt: "2026-12-11T07:00:00Z", finishedAt: "2026-12-11T07:00:38Z",
          status: "ok", runKind: "woke_agent", prompt: "Sync the banks", storageOwnerId: null },
        messages: [],
      });
      case "/api/me/durable-mode": return Response.json({ enabled: durableMode });
      case "/api/schedules": return Response.json(durableMode ? [] : {});
      case "/api/agents/demo/feed": return Response.json(durableMode ? {
        items: [], hasBefore: false, hasAfter: false, live: null,
        run: { name: "revolut-statement", surface: "webhook", startedAt: Date.parse("2026-11-30T22:14:00Z"), status: "done" },
      } : {});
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

it.each(["/board", "/board/projects/x", "/projects", "/projects/PRO-1", "/slices/PRO-1-S01"])(
  "shows a removal notice and a home link for %s",
  async (bookmark) => {
    history.replaceState({}, "", bookmark);
    dispose = render(() => <App />, root);

    await findByRole(root, "heading", { name: "This feature was removed" });
    expect(getByRole(root, "link", { name: "Go to Chats" }).getAttribute("href")).toBe("/");
  },
);

it.each(["/foo", "/settings/no-such-page", "/agents/demo/no/such/route"])(
  "shows Page not found for the unknown path %s",
  async (unknown) => {
    history.replaceState({}, "", unknown);
    dispose = render(() => <App />, root);

    await findByRole(root, "heading", { name: "Page not found", level: 1 });
    expect(getByRole(root, "link", { name: "Go to Chats" }).getAttribute("href")).toBe("/");
  },
);

it("sends a signed-out visitor of an unknown path to sign-in first", async () => {
  multiUser = true;
  signedOut = true;
  history.replaceState({}, "", "/no-such-page");
  dispose = render(() => <App />, root);

  await waitFor(() => expect(location.pathname).toBe("/login"));
  expect(location.search).toBe(`?returnTo=${encodeURIComponent("/no-such-page")}`);
  expect(queryByRole(root, "heading", { name: "Page not found" })).toBeNull();
});

it("keeps the loaded Recent and Projects lists when opening a chat from the Chats sidebar", async () => {
  history.replaceState({}, "", "/");
  dispose = render(() => <App />, root);
  const sidebar = within(await findByRole(root, "complementary"));
  const conversation = await sidebar.findByRole("button", { name: "Demo conversation" });
  const projectRow = await sidebar.findByRole("button", { name: "Demo project" });
  const recent = sidebar.getByRole("region", { name: "Recent" });
  const projects = sidebar.getByRole("region", { name: "Projects" });

  conversation.click();
  await findByRole(root, "region", { name: "Chat transcript" });

  const current = within(getByRole(root, "complementary"));
  expect(current.getByRole("region", { name: "Recent" })).toBe(recent);
  expect(current.getByRole("region", { name: "Projects" })).toBe(projects);
  expect(current.getByRole("button", { name: "Demo conversation" })).toBe(conversation);
  expect(current.getByRole("button", { name: "Demo project" })).toBe(projectRow);
});

/** The shell first renders on stale capabilities and is rebuilt when the real answer flips multi-user. Wait for that so no element is taken from the first pass. */
async function shellSettled() {
  await waitFor(() => expect(capabilities.multiUser).toBe(multiUser));
  await waitFor(() => expect(root.querySelector(".app:empty")).toBeNull());
}

it.each([
  ["a job run page", "/agents/demo/schedules/job-1/runs/run-1", "job-1"],
  ["a webhook run page", "/chat/demo?run=webhook%3Aw%3A1", "revolut-statement"],
])("keeps %s in Chats with the agent selected in the sidebar", async (_name, url, heading) => {
  multiUser = true;
  durableMode = true;
  history.replaceState({}, "", url);
  dispose = render(() => <App />, root);
  await shellSettled();
  await findByRole(root, "heading", { name: heading });
  expect(getByRole(root, "link", { name: "Chats" }).getAttribute("aria-current")).toBe("page");
  expect(getByRole(root, "link", { name: "Agents" }).getAttribute("aria-current")).toBeNull();
  await waitFor(() => expect(getByRole(root, "complementary").querySelector('[data-key="agent/demo"] a[aria-current="page"]')).not.toBeNull());
});

function holdResponse(path: string) {
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  delayed = { path, requested: requested.resolve, response: response.promise };
  return { requested: requested.promise, release: (body: unknown, status = 200) => response.resolve(Response.json(body, { status })) };
}

it("keeps the Agents page visible until Skills loads without showing the boot splash", async () => {
  multiUser = true;
  const skillsRequest = holdResponse("/api/skills");
  dispose = render(() => <App />, root);
  await shellSettled();
  const source = await findByText(root, agent.name, { exact: true });
  expect(queryByRole(root, "complementary"), "Agents is a full-width page").toBeNull();
  const splashes: Element[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node instanceof Element && node.matches(".app:empty")) splashes.push(node);
      }
    }
  });
  observer.observe(root, { childList: true, subtree: true });
  try {
    getByRole(root, "link", { name: "Skills" }).click();
    await skillsRequest.requested;
    await Promise.resolve();
    expect(splashes).toHaveLength(0);
    expect(source.isConnected, "Agents content remains in the document while Skills loads").toBe(true);
    const sidebar = within(getByRole(root, "navigation", { name: "Skills" }));
    expect(sidebar.getByRole("link", { name: "Your skills" })).toBeTruthy();
    expect(sidebar.queryByRole("img", { name: "0 items" })).toBeNull();

    skillsRequest.release(skills);
    await findByRole(root, "heading", { name: "Your skills" });
    const loadedSidebar = within(getByRole(root, "navigation", { name: "Skills" }));
    await findByRole(loadedSidebar.getByRole("link", { name: /Your skills/ }), "img", { name: "0 items" });
    expect(source.isConnected).toBe(false);
    expect(splashes).toHaveLength(0);
  } finally {
    skillsRequest.release(skills);
    observer.disconnect();
  }
});

it("shows the Users skeleton while the lazy Administration page loads users", async () => {
  multiUser = true;
  const users = holdResponse("/api/admin/users");
  dispose = render(() => <App />, root);
  const source = await findByRole(root, "link", { name: "Chat with Demo agent" });

  try {
    history.pushState(null, "", "/settings/admin/users");
    dispatchEvent(new PopStateEvent("popstate"));
    await users.requested;
    expect(source.isConnected).toBe(false);
    expect(getByRole(root, "status", { name: "Loading" })).toBeTruthy();

    users.release({ users: [{ ...user, name: "Admin navigation fixture" }] });
    await findByText(root, "Admin navigation fixture", { exact: true });
    expect(queryByRole(root, "status", { name: "Loading" })).toBeNull();
  } finally {
    users.release({ users: [] });
  }
});

it("opens the chat of a listed agent before its detail arrives and swaps the header toolbar", async () => {
  multiUser = true;
  const chat = holdResponse("/api/agents/demo");
  dispose = render(() => <App />, root);
  const card = await findByText(root, agent.name, { exact: true });
  const header = getByRole(root, "button", { name: "Toggle sidebar" }).closest("header")!;

  try {
    expect(within(header).queryByRole("heading", { name: "Agents" }), "the page, not the top bar, names Agents").toBeNull();
    expect(getByRole(root, "heading", { name: "Agents", level: 1 })).toBeTruthy();
    card.click();
    await chat.requested;
    await findByRole(root, "region", { name: "Chat transcript" });
    expect(card.isConnected).toBe(false);
    expect(getByRole(root, "button", { name: "Toggle sidebar" }).closest("header")).toBe(header);
    expect(within(header).getByRole("link", { name: "Go back" })).toBeTruthy();
    expect(within(header).queryByRole("heading", { name: "Agents" })).toBeNull();

    getByRole(root, "link", { name: "Skills" }).click();
    await findByRole(root, "heading", { name: "Your skills" });
    expect(getByRole(root, "button", { name: "Toggle sidebar" }).closest("header")).toBe(header);
    expect(within(header).queryByRole("link", { name: "Go back" })).toBeNull();
  } finally {
    chat.release(agent);
  }
});

it("shows chat and Recent while the sidebar waits for top extensions", async () => {
  multiUser = true;
  history.replaceState({}, "", "/chat/demo");
  const top = holdResponse("/api/top-extensions");
  dispose = render(() => <App />, root);
  try {
    await top.requested;
    const recent = await findByRole(root, "button", { name: "Demo conversation" });
    const transcript = await findByRole(root, "region", { name: "Chat transcript" });
    top.release({ extensions: ["fixture-extension"], mcp: [] });

    await findByRole(root, "button", { name: "Connect tools" });
    expect(getByRole(root, "button", { name: "Demo conversation" })).toBe(recent);
    expect(getByRole(root, "region", { name: "Chat transcript" })).toBe(transcript);
  } finally {
    top.release({ extensions: [], mcp: [] });
  }
});

it("keeps the chat transcript and Settings panel visible while models load", async () => {
  multiUser = true;
  history.replaceState({}, "", "/chat/demo");
  const settings = holdResponse("/api/agents/demo/settings");
  dispose = render(() => <App />, root);
  const transcript = await findByRole(root, "region", { name: "Chat transcript" });
  const settingsButton = within(getByRole(root, "banner")).getByRole("button", { name: "Settings" });
  const editableSettings = {
    name: agent.name,
    canEditAgent: true,
    hasCustomAvatar: false,
    skills: { global: [], agent: [], user: [] },
  };

  settingsButton.click();
  await settings.requested;
  const panel = getByRole(root, "region", { name: "Settings" });
  expect(within(panel).getByText("Loading agent settings…")).toBeTruthy();
  const models = holdResponse("/api/agent-management/models");

  try {
    settings.release(editableSettings);
    await models.requested;

    expect(transcript.isConnected, "Chat transcript stays on screen while models load").toBe(true);
    expect(getByRole(root, "region", { name: "Settings" })).toBe(panel);
    const modelPicker = within(panel).getByRole<HTMLButtonElement>("button", { name: /^Model:/ });
    expect(modelPicker.disabled).toBe(true);

    models.release({ models: [] });
    await waitFor(() => expect(modelPicker.disabled).toBe(false));
    within(panel).getByRole("button", { name: "Close panel" }).click();
    expect(queryByRole(root, "region", { name: "Settings" })).toBeNull();
    expect(getByRole(root, "region", { name: "Chat transcript" })).toBe(transcript);
  } finally {
    models.release({ models: [] });
  }
});

it("keeps Agents visible while archived conversations load", async () => {
  const archive = holdResponse("/api/agents/sessions?includeArchived=1");
  dispose = render(() => <App />, root);
  const source = await findByRole(root, "link", { name: "Chat with Demo agent" });
  const loaded = { items: [{ ...session, title: "Archived demo conversation", archived: Date.now() }] };
  try {
    getByRole(root, "button", { name: "Settings" }).click();
    getByRole(root, "menuitem", { name: "Archive" }).click();
    await archive.requested;
    expect(source.isConnected).toBe(true);

    archive.release(loaded);
    await findByText(root, "Archived demo conversation");
    expect(source.isConnected).toBe(false);
  } finally {
    archive.release(loaded);
  }
});

it("highlights the clicked route immediately and shows progress only for a slow navigation", async () => {
  dispose = render(() => <App />, root);
  await findByRole(root, "link", { name: "Chat with Demo agent" });
  const agentsLink = getByRole(root, "link", { name: "Agents" });
  const skillsLink = getByRole(root, "link", { name: "Skills" });
  const skillsRequest = holdResponse("/api/skills");
  const progress = () => queryByRole(root, "progressbar", { name: "Loading page" });

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    skillsLink.click();
    await skillsRequest.requested;
    await Promise.resolve();
    expect(skillsLink.getAttribute("aria-current")).toBe("page");
    expect(agentsLink.getAttribute("aria-current")).toBeNull();

    await vi.advanceTimersByTimeAsync(149);
    expect(progress()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(progress()).toBeTruthy();
    expect(getByRole(root, "link", { name: "Chat with Demo agent" })).toBeTruthy();

    skillsRequest.release({ error: "unavailable" }, 503);
    await findByText(root, "Couldn’t load skills from this computer.", { exact: false });
    await waitFor(() => expect(progress()).toBeNull());

    agentsLink.click();
    await findByRole(root, "link", { name: "Chat with Demo agent" });
    await vi.advanceTimersByTimeAsync(200);
    expect(progress()).toBeNull();
  } finally {
    skillsRequest.release(skills);
    vi.useRealTimers();
  }
});

it("closes the expanded mobile sidebar after navigating", async () => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} });
  dispose = render(() => <App />, root);
  const toggle = await findByRole(root, "button", { name: "Toggle sidebar" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  toggle.click();

  const rail = await findByRole(root, "navigation", { name: "Primary" });
  within(rail).getByRole("link", { name: "Skills" }).click();
  await findByRole(root, "heading", { name: "Your skills" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(queryByRole(root, "complementary")).toBeNull();
});

it("keeps the current page and sidebar contents visible during a pending sidebar poll", async () => {
  multiUser = true;
  history.replaceState({}, "", "/chat/demo");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  dispose = render(() => <App />, root);
  const source = await findByRole(root, "region", { name: "Chat transcript" });
  const recent = await findByRole(root, "button", { name: "Demo conversation" });
  const poll = holdResponse("/api/agents/sessions");
  try {
    await vi.advanceTimersByTimeAsync(3_000);
    await poll.requested;
    expect(getByRole(root, "region", { name: "Chat transcript" })).toBe(source);
    expect(getByRole(root, "button", { name: "Demo conversation" })).toBe(recent);

    sessions = [session, { ...session, sessionId: "second-chat", title: "Second demo conversation" }];
    poll.release({ items: sessions });
    await vi.advanceTimersByTimeAsync(3_000);
    await findByRole(root, "button", { name: "Second demo conversation" });
    expect(getByRole(root, "region", { name: "Chat transcript" })).toBe(source);
  } finally {
    poll.release({ items: [session] });
    vi.useRealTimers();
  }
});

it("opens a second destination while the first destination request is hung", async () => {
  const hung = holdResponse("/api/skills");
  dispose = render(() => <App />, root);
  const source = await findByRole(root, "link", { name: "Chat with Demo agent" });
  try {
    getByRole(root, "link", { name: "Skills" }).click();
    await hung.requested;
    expect(source.isConnected).toBe(true);

    getByRole(root, "link", { name: "Dashboards" }).click();
    await findByRole(root, "heading", { name: "Your dashboards", level: 1 });
    expect(source.isConnected).toBe(false);
  } finally {
    hung.release(skills);
  }
});

it("keeps navigation available when opening a chat fails", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const chat = holdResponse("/api/agents/demo");
  dispose = render(() => <App />, root);
  const card = await findByText(root, agent.name, { exact: true });

  try {
    card.click();
    await chat.requested;
    chat.release({}, 404);

    const alert = await findByRole(root, "alert");
    expect(alert.textContent).toContain("This page hit an error");
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ stack: expect.stringContaining("\n    at ") }));
    getByRole(root, "button", { name: "Try again" }).click();
    await findByRole(root, "region", { name: "Chat transcript" });
    getByRole(root, "link", { name: "Skills" }).click();
    await findByRole(root, "heading", { name: "Your skills" });
    expect(queryByText(root, "This page hit an error")).toBeNull();
  } finally {
    chat.release(agent);
  }
});

it("opens the Extensions panel from ?panel=extensions during an unrelated session refresh on a single-user gateway", async () => {
  const extensions = holdResponse("/api/agents/demo/extensions");
  dispose = render(() => <App />, root);
  await findByRole(root, "link", { name: "Chat with Demo agent" });

  try {
    history.pushState(null, "", "/chat/demo?panel=extensions");
    dispatchEvent(new PopStateEvent("popstate"));
    await extensions.requested;
    auth.setPending(true);

    extensions.release({ extensions: [] });
    await waitFor(() => expect(location.pathname).toBe("/chat/demo"));
    await waitFor(() => expect(location.search).toBe(""));
    expect(await findByRole(root, "tab", { name: "Extensions" })).toBeTruthy();
  } finally {
    auth.setPending(false);
    extensions.release({ extensions: [] });
  }
});

const pressCmdB = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true, cancelable: true }));

it("toggles the sidebar with ⌘B on a Chats screen and does nothing on a screen without one", async () => {
  history.replaceState({}, "", "/chat/demo");
  dispose = render(() => <App />, root);
  await findByRole(root, "region", { name: "Chat transcript" });
  const stored = () => localStorage.getItem("mage:sidebar-collapsed");
  pressCmdB();
  expect(stored()).toBe("true");
  pressCmdB();
  expect(stored()).toBe("false");

  getByRole(root, "link", { name: "Agents" }).click();
  await findByRole(root, "link", { name: "Chat with Demo agent" });
  expect(queryByRole(root, "complementary")).toBeNull();
  pressCmdB();
  expect(stored()).toBe("false");
  expect((getByRole(root, "button", { name: "Toggle sidebar" }) as HTMLButtonElement).disabled).toBe(true);

  setSidebarCollapsedPersistent(true);
  pressCmdB();
  expect(stored()).toBe("true");
});

it("does not read the agent list again when another known agent opens", async () => {
  const answer = globalThis.fetch;
  const second = { ...agent, id: "second", name: "Second agent" };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === "/api/agents" ? Response.json([agent, second])
      : String(input) === "/api/agents/second" ? Response.json(second) : answer(input, init)));
  history.replaceState({}, "", "/chat/demo");
  dispose = render(() => <App />, root);
  await waitFor(() => expect(document.title).toContain("Demo agent"));
  const reads = () => vi.mocked(fetch).mock.calls.filter(([path]) => String(path) === "/api/agents").length;
  const before = reads();
  history.pushState({}, "", "/chat/second");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await waitFor(() => expect(document.title).toContain("Second agent"));
  expect(reads()).toBe(before);
});

it("reads a page while the pointer is on its link, and opens it without another wait", async () => {
  dispose = render(() => <App />, root);
  await findByText(root, agent.name, { exact: true });
  const skillsRequest = holdResponse("/api/skills");
  const link = getByRole(root, "link", { name: "Skills" });
  link.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
  await skillsRequest.requested;
  skillsRequest.release(skills);
  await waitFor(() => expect(peekCached(skillsQuery(undefined).key)).toEqual(skills));
  holdResponse("/api/skills");
  link.click();
  expect(await findByRole(root, "heading", { name: "Your skills" })).toBeTruthy();
});

it("opens the Agent Conversations page at its address and names the document after it", async () => {
  durableMode = true;
  multiUser = true;
  history.replaceState({}, "", "/agent-conversations");
  dispose = render(() => <App />, root);
  await shellSettled();
  await findByRole(root, "heading", { name: "Agent Conversations", level: 1 });
  await waitFor(() => expect(document.title).toMatch(/Agent Conversations — /));
});
