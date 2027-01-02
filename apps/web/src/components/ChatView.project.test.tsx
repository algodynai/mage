// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { A, Route, Router } from "@solidjs/router";
import { ChatView } from "./ChatView";
import { openSessionSearch, SessionSearch } from "./SessionSearch";
// The dialog loads this at first use. Loaded here, a slow compile does not count in the waits of a test.
import "./SearchPalette";
import { setImpersonationStatus } from "./ImpersonationBanner";
import { ToolbarOnlyShell } from "./ChatView.test-shell";
import { clearCached, putCached } from "../api/cache";
import { chatFeedKey } from "../lib/chat-prefetch";
import { saveDurableMode } from "../api/durable-mode";
import { PageNavigationContext } from "../api/core";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { resetExtensionItemsForTests } from "../lib/extension-items";
import { dismissToastForTests, ToastHost } from "../lib/toast";

/** The callbacks of the open session, as the gateway socket calls them. */
let socket: Parameters<typeof import("../api").subscribeToSession>[2];
vi.mock("../api", async (original) => ({
  ...await original<typeof import("../api")>(),
  subscribeToSession: (_agentId: string, _key: string, callbacks: typeof socket) => {
    socket = callbacks;
    return Object.assign(() => {}, { send() {} });
  },
}));
const session = vi.hoisted(() => ({ role: undefined as string | undefined }));
vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false,
  data: session.role ? { user: { id: "reader", role: session.role } } : null,
}) }));

type Options = { agentId?: string; phone?: boolean; width?: number; threadsAsTabs?: boolean; path?: string; respond?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined };

const project = (title = "Billing tests", thread: object = {}, agentId = "lead") => ({
  type: "project", id: "billing", key: "ext//projects/project/billing", title,
  thread: { agentId, id: "t-1", role: "Lead", ...thread },
});
const projects = (...items: object[]) => ({ id: "projects", name: "Projects", status: "ok",
  types: [{ id: "project", name: "Project", icon: "square-kanban" }], entries: [], items });
const reply = { id: "m_1", role: "assistant", timestamp: Date.now(), text: "Four areas have no tests.", toolCallCount: 0 };

const viewHandle = "h".repeat(43);
/** The host of linked pages gives a view for the page of the request. */
const linkedView = (url: string, init?: RequestInit) => {
  if (url !== "/api/relay/extension-views") return;
  const request = JSON.parse(String(init!.body)) as { gateway: string; url: string };
  return Response.json({ handle: viewHandle, pageUrl: `${url}/${viewHandle}${request.url}`, gateway: request.gateway,
    expiresAt: "2030-01-01T00:00:00.000Z" }, { status: 201 });
};

let items: () => Response | Promise<Response>;
let threads: object[] | Promise<object[]>;
/** The setting "Natural conversations". */
let natural: boolean;
let dispose: (() => void) | undefined;
const give = (...extensions: object[]) => { items = () => Response.json({ extensions }); };

beforeEach(() => {
  session.role = undefined;
  setCapabilitiesForTests({ multiUser: false });
  give(projects(project()));
  threads = [];
  natural = true;
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readonly readyState = 0;
    close() {}
  });
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  dismissToastForTests();
  document.body.innerHTML = "";
  document.title = "";
  history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
  clearCached();
  resetExtensionItemsForTests();
  resetCapabilitiesForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount({ agentId = "lead", phone = false, width, threadsAsTabs = true, path, respond }: Options = {}) {
  if (width !== undefined) vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, width, 700));
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: phone, addEventListener() {}, removeEventListener() {} })));
  const gateway = agentId.split("@")[1];
  const agent = { id: agentId, name: "Project Lead", durable: true, ...(gateway && { gateway }) };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answered = respond?.(url, init);
    if (answered) return answered;
    if (url === "/api/me/durable-mode") return Response.json({ enabled: natural, threadsAsTabs });
    if (url === "/api/me/sidebar-extensions") return items();
    if (url === `/api/agents/${encodeURIComponent(agentId)}`) return Response.json(agent);
    if (url === "/api/agents") return Response.json([agent]);
    if (url.endsWith("/threads")) return Response.json(await threads);
    if (url.includes("/feed?")) return Response.json({ items: [reply], hasBefore: false, hasAfter: false, live: null });
    if (url.endsWith("/suggestions") || url.endsWith("/webhooks") || url.endsWith("/dashboards") || url.includes("/api/schedules")) return Response.json([]);
    return Response.json({});
  }));
  await saveDurableMode(true);
  history.replaceState(null, "", path ?? `/chat/${encodeURIComponent(agentId)}?thread=t-1`);
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <PageNavigationContext.Provider value={() => false}><Router>
    <Route path="/chat/:agentId/:view?" component={() => <>
      <ToolbarOnlyShell><ChatView /></ToolbarOnlyShell>
      <ToastHost />
      <SessionSearch />
      <A href={`/chat/${encodeURIComponent(agentId)}`} state={{ newThread: {} }}>Sidebar: new thread</A>
    </>} />
    <Route path="/" component={() => <p>Chats</p>} />
  </Router></PageNavigationContext.Provider>, container);
  const header = () => within(container.querySelector("header")!);
  const view = within(container);
  const shown = (title = "Billing tests") => vi.waitFor(() => expect(header().getByRole("heading", { name: title })).toBeTruthy());
  return { container, view, header, shown };
}

it("heads a local project chat with its name and its lead, and offers nothing of the lead", async () => {
  const { header, shown } = await mount();
  await shown();
  await vi.waitFor(() => expect(header().getByText("Led by Project Lead")).toBeTruthy());
  expect(header().queryByText(/^@/)).toBeNull();
  expect(header().queryByRole("button")).toBeNull();
  expect(header().queryByRole("link", { name: "Back" })).toBeNull();
});

it.each([true, false])("heads a linked project chat with its gateway and titles the browser tab, tabs setting %s", async (threadsAsTabs) => {
  items = () => Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "ok", extensions: [projects(project("Billing tests", {}, "lead@Mac-Studio"))] }] });
  const { header, view, shown } = await mount({ agentId: "lead@Mac-Studio", threadsAsTabs });
  await shown();
  await vi.waitFor(() => expect(header().getByText("· Led by Project Lead")).toBeTruthy());
  expect(header().getByText("@Mac-Studio")).toBeTruthy();
  expect(view.queryByRole("tablist")).toBeNull();
  await vi.waitFor(() => expect(document.title).toBe("Billing tests — Mage"));
});

it("shows nothing of the lead on a direct link until the items answer", async () => {
  let answer!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  items = () => held;
  // The app titles the tab with the agent of the address before the page knows what it is.
  document.title = "Project Lead — Mage";
  const { header, view, shown } = await mount();
  await vi.waitFor(() => expect(view.getByText("Loading messages…")).toBeTruthy());
  await vi.waitFor(() => expect(document.title).toBe("Mage"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(header().queryByText("Project Lead")).toBeNull();
  expect(header().queryByRole("button")).toBeNull();
  expect(header().queryByRole("link")).toBeNull();
  expect(view.queryByRole("tablist")).toBeNull();
  expect(view.queryByText("Four areas have no tests.")).toBeNull();
  expect(view.queryByPlaceholderText("Message Project Lead…")).toBeNull();
  answer(Response.json({ extensions: [projects(project())] }));
  await shown();
  await vi.waitFor(() => expect(view.getByText("Four areas have no tests.")).toBeTruthy());
});

it("opens a listed thread as a thread of the agent without a wait for the items", async () => {
  items = () => new Promise<Response>(() => {});
  threads = [{ id: "t-1", title: "Roof", generation: 1, order: 1, lastActivityAt: 1, createdAt: 1 }];
  const { header, view } = await mount();
  await vi.waitFor(() => expect(view.getByText("Four areas have no tests.")).toBeTruthy());
  expect(header().getByText("Project Lead")).toBeTruthy();
  expect(view.getByRole("tablist", { name: "Conversation and threads" })).toBeTruthy();
});

it("opens the thread page when the items cannot be read, and the project page after a good read", async () => {
  items = () => new Response(null, { status: 500 });
  const { header, view, shown } = await mount();
  await vi.waitFor(() => expect(header().getByText("Project Lead")).toBeTruthy());
  await vi.waitFor(() => expect(view.getByText("Four areas have no tests.")).toBeTruthy());
  give(projects(project()));
  window.dispatchEvent(new Event("sidebar-changed"));
  await shown();
  expect(header().queryByText("Project Lead")).toBeNull();
});

const changed = () => window.dispatchEvent(new Event("sidebar-changed"));
const readOnlyText = "Projects is off, so this chat is read-only.";
const featuresLink = "Turn it on in Features";
const projectFeed = { items: [reply], hasBefore: false, hasAfter: false, live: null };
const projectsOff = { threadExtensionOff: { id: "projects", name: "Projects" } };

it.each([
  ["single-user owner", "lead", undefined, "/settings/features"],
  ["local superadmin", "lead", "superadmin", "/settings/admin/features"],
  ["linked superadmin", "lead@Mac-Studio", "superadmin", "/settings/admin/features?gateway=Mac-Studio"],
  ["admin", "lead", "admin", undefined],
  ["member", "lead@Mac-Studio", "user", undefined],
] as const)("shows the read-only chat for this role: %s", async (_label, agentId, role, href) => {
  give();
  const linked = agentId.includes("@");
  if (!linked && role) {
    session.role = role;
    setCapabilitiesForTests({ multiUser: true, user: { id: "reader", role } });
  }
  const { view } = await mount({ agentId, respond: (url) => {
    if (url.includes("/feed?")) return Response.json({ ...projectFeed, ...projectsOff });
    if (linked && url === "/api/relay/gateways/Mac-Studio/api/capabilities") {
      return Response.json({ multiUser: true, extensions: {}, user: { id: "reader", role } });
    }
  } });
  expect(await view.findByText(readOnlyText)).toBeTruthy();
  expect(view.getByText(reply.text)).toBeTruthy();
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.queryByRole("button", { name: "Send message" })).toBeNull();
  if (href) expect((await view.findByRole("link", { name: featuresLink })).getAttribute("href")).toBe(href);
  else expect(view.queryByRole("link", { name: featuresLink })).toBeNull();
});

it("keeps the message box until the first feed reports that the extension is off", async () => {
  give();
  const held = Promise.withResolvers<Response>();
  const read = vi.fn(() => held.promise);
  const { view } = await mount({ respond: (url) => url.includes("/feed?") ? read() : undefined });
  await vi.waitFor(() => expect(read).toHaveBeenCalled());
  expect((view.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false);
  held.resolve(Response.json({ ...projectFeed, threadExtensionOff: { id: "field-notes", name: "Field Notes" } }));
  expect(await view.findByText("Field Notes is off, so this chat is read-only.")).toBeTruthy();
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.queryByRole("link", { name: featuresLink })).toBeNull();
});

it("shows a known lock from the cached feed while a new read is pending", async () => {
  give();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now - 60_000);
  putCached(chatFeedKey("lead", "t-1"), { ...projectFeed, ...projectsOff });
  clock.mockRestore();
  const held = Promise.withResolvers<Response>();
  const read = vi.fn(() => held.promise);
  const { view } = await mount({ respond: (url) => url.includes("/feed?") ? read() : undefined });
  await vi.waitFor(() => expect(read).toHaveBeenCalled());
  expect(view.getByText(readOnlyText)).toBeTruthy();
  expect(view.queryByRole("textbox")).toBeNull();
  held.resolve(Response.json(projectFeed));
  expect(await view.findByRole("textbox")).toBeTruthy();
});

it.each([200, 500])("keeps Stop available when a running chat locks (HTTP %i)", async (status) => {
  let off = false;
  const live = { runId: "kiln", text: "Checking the kiln.", reasoning: [], toolCalls: [] };
  const stop = vi.fn<(body: unknown) => Response>(() => Response.json({ status: "stopped" }, { status }));
  const { view } = await mount({ respond: (url, init) => {
    if (url.includes("/feed?")) return Response.json({ ...projectFeed, live, ...(off ? projectsOff : {}) });
    if (url === "/api/agents/lead/stop" && init?.method === "POST") return stop(JSON.parse(String(init.body)));
  } });
  await view.findByRole("button", { name: "Stop agent" });
  const files = [new File(["notes"], "notes.txt", { type: "text/plain" })];
  fireEvent.drop(view.getByRole("textbox"), { dataTransfer: { types: ["Files"], files } });
  const oldError = "Wait for the current response before attaching files.";
  expect(await view.findByText(oldError)).toBeTruthy();
  off = true;
  changed();
  await view.findByText(readOnlyText);
  expect(view.queryByRole("textbox")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Stop agent" }));
  await vi.waitFor(() => expect(stop).toHaveBeenCalledWith({ threadId: "t-1", runId: "kiln" }));
  expect(view.queryByText(oldError)).toBeNull();
  if (status === 500) expect((await view.findByRole("alert")).textContent).toBe("Failed to stop run");
});

it.each(["lead", "lead@Mac-Studio"])("keeps the draft when the sidebar signal locks and unlocks %s", async (agentId) => {
  const extension = projects(project("Billing tests", {}, agentId));
  const sidebar = () => {
    if (agentId.includes("@")) {
      items = () => Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "ok", extensions: off ? [] : [extension] }] });
    } else give(...off ? [] : [extension]);
  };
  let off = false;
  sidebar();
  const send = vi.fn(() => Response.json({}));
  const { view } = await mount({ agentId, respond: (url, init) => {
    if (url.includes("/feed?")) return Response.json({ ...projectFeed, ...(off ? projectsOff : {}) });
    if (init?.method === "POST" && (url.includes("/threads/") || url.includes("/upload"))) return send();
  } });
  await view.findByRole("button", { name: "Send message" });
  const draft = await view.findByPlaceholderText("Message the Lead…") as HTMLTextAreaElement;
  const text = "Keep the next draft\nLine two\nLine three\nLine four";
  const textareaHeight = () => draft.disabled ? 0 : 80;
  Object.defineProperty(draft, "scrollHeight", { get: textareaHeight });
  fireEvent.input(draft, { target: { value: text } });
  off = true;
  sidebar();
  changed();
  const notice = await view.findByText(readOnlyText);
  expect(view.queryByRole("button", { name: "Send message" })).toBeNull();
  const files = [new File(["draft"], "notes.txt", { type: "text/plain" })];
  fireEvent.drop(notice, { dataTransfer: { types: ["Files"], files } });
  expect(send).not.toHaveBeenCalled();
  draft.style.height = "0px";
  off = false;
  sidebar();
  changed();
  await view.findByRole("button", { name: "Send message" });
  const restored = await view.findByPlaceholderText("Message the Lead…") as HTMLTextAreaElement;
  expect(restored.value).toBe(text);
  await vi.waitFor(() => expect(restored.style.height).toBe("80px"));
  expect(view.queryByText(readOnlyText)).toBeNull();
  expect(view.queryByText("notes.txt")).toBeNull();
});

it("keeps the composer available if an older linked gateway omits the field", async () => {
  give();
  const { view } = await mount({ agentId: "lead@Mac-Studio" });
  await view.findByText(reply.text);
  expect(view.getByRole("button", { name: "Send message" })).toBeTruthy();
  expect(view.queryByText(readOnlyText)).toBeNull();
});

it("takes the new name after a rename, and keeps the page while its gateway misses a read", async () => {
  const studio = (title: string) => () => Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "ok",
    extensions: [projects(project(title, {}, "lead@Mac-Studio"))] }] });
  items = studio("Billing tests");
  const { header, shown } = await mount({ agentId: "lead@Mac-Studio" });
  await shown();
  items = () => Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "unavailable" }] });
  changed();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(header().getByRole("heading", { name: "Billing tests" })).toBeTruthy();
  items = studio("Invoices");
  changed();
  await shown("Invoices");
  await vi.waitFor(() => expect(document.title).toBe("Invoices — Mage"));
});

it("shows the thread page of the lead when the item is gone", async () => {
  const { header, view, shown } = await mount();
  await shown();
  give(projects());
  changed();
  await vi.waitFor(() => expect(header().getByText("Project Lead")).toBeTruthy());
  expect(header().queryByRole("heading", { name: "Billing tests" })).toBeNull();
  expect(view.getByRole("tablist", { name: "Conversation and threads" })).toBeTruthy();
});

it("does not take a new draft thread of the lead for the project", async () => {
  const { header, view, shown } = await mount({ threadsAsTabs: false });
  await shown();
  view.getByRole("link", { name: "Sidebar: new thread" }).click();
  await vi.waitFor(() => expect(header().getByText("New thread")).toBeTruthy());
  expect(header().queryByRole("heading", { name: "Billing tests" })).toBeNull();
  expect(view.getByPlaceholderText("Message Project Lead…")).toBeTruthy();
});

const board = { panel: { name: "Board", icon: "square-kanban", path: "/x/projects/board" } };

it("has one button for the panel of the item, and keeps its page over a rename and a later read", async () => {
  give(projects(project("Billing tests", board)));
  const { container, header, view, shown } = await mount();
  await shown();
  const button = header().getByRole("button", { name: "Board" });
  expect(header().getAllByRole("button")).toEqual([button]);
  expect(container.querySelector("iframe")).toBeNull();
  button.click();
  await vi.waitFor(() => expect(container.querySelector("iframe")?.getAttribute("src")).toBe("/x/projects/board"));
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(view.queryByRole("button", { name: "Close panel" })).toBeNull();
  const frame = container.querySelector("iframe");
  give(projects(project("Invoices", board)));
  changed();
  await shown("Invoices");
  expect(container.querySelector("iframe")).toBe(frame);
  button.click();
  await vi.waitFor(() => expect(container.querySelector("iframe")).toBeNull());
});

it("has on a phone a back arrow, a More menu about this chat and the panel button", async () => {
  items = () => Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "ok",
    extensions: [projects(project("Billing tests", board, "lead@Mac-Studio"))] }] });
  const { header, view, shown } = await mount({ agentId: "lead@Mac-Studio", phone: true });
  await shown();
  expect(header().queryByText(/Led by/)).toBeNull();
  expect(header().getByText("@Mac-Studio")).toBeTruthy();
  expect(header().getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/");
  expect(header().getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["More", "Board"]);
  header().getByRole("button", { name: "More" }).click();
  const names = [...header().getByRole("menu").querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);
  expect(names).toEqual(["Access to this Mac", "Reply sound"]);
  header().getByRole("button", { name: "Board" }).click();
  await vi.waitFor(() => expect(view.getByRole("region", { name: "Board" })).toBeTruthy());
  expect(view.queryByRole("tab")).toBeNull();
  view.getByRole("button", { name: "Close panel" }).click();
  expect(view.queryByRole("region", { name: "Board" })).toBeNull();
});

it("has no panel button without a panel, on a phone", async () => {
  const { header, shown } = await mount({ phone: true });
  await shown();
  expect(header().getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["More"]);
});

it("offers Reload below the error when a linked panel page cannot be prepared", async () => {
  items = () => Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "ok",
    extensions: [projects(project("Billing tests", board, "lead@Mac-Studio"))] }] });
  const { header, view, shown } = await mount({ agentId: "lead@Mac-Studio" });
  await shown();
  header().getByRole("button", { name: "Board" }).click();
  // The fake gateway answers the prepare request with an empty object.
  await vi.waitFor(() => expect(view.getByText("Could not load the extension view. Reload to try again.")).toBeTruthy());
  expect(view.getByRole("button", { name: "Reload" })).toBeTruthy();
});

it.each([[{}, "Lead", "the Lead"], [{ role: undefined }, "Project Lead", "Project Lead"]])(
  "names the writer of each reply and of the message box, thread %o", async (thread, name, spoken) => {
    give(projects(project("Billing tests", thread)));
    const { view, shown } = await mount();
    await shown();
    await vi.waitFor(() => expect(view.getByText(name, { selector: "strong" })).toBeTruthy());
    expect(view.getByPlaceholderText(`Message ${spoken}…`)).toBeTruthy();
  });

it("is no project page after Natural conversations goes off, where the message goes to the ordinary chat", async () => {
  const { header, view, shown } = await mount();
  await shown();
  natural = false;
  await saveDurableMode(false);
  await vi.waitFor(() => expect(header().queryByRole("heading", { name: "Billing tests" })).toBeNull());
  expect(header().queryByText("Led by Project Lead")).toBeNull();
  expect(view.getByPlaceholderText("Message Project Lead…")).toBeTruthy();
});

it("keeps the panel of a direct link to a normal thread while the page is unresolved", async () => {
  items = () => new Promise<Response>(() => {});
  threads = new Promise((resolve) => setTimeout(() => resolve([{ id: "t-1", title: "Roof", generation: 1, order: 1, lastActivityAt: 1, createdAt: 1 }]), 100));
  const { view } = await mount({ path: "/chat/lead?thread=t-1&panel=settings",
    respond: (url) => url.includes("/agents/lead/") && url.endsWith("/settings") ? new Response(null, { status: 404 }) : undefined });
  await vi.waitFor(() => expect(view.getByRole("region", { name: "Settings" })).toBeTruthy());
});

it("names the log that View log opens a worker log, and gives the Board its own width on the way back", async () => {
  const call = { id: "survey", name: "subagent", status: "done", isError: false, arguments: { action: "start", label: "Survey", prompt: "Count." } };
  const answer = { ...reply, text: "", toolCallCount: 1 };
  const run = { id: "run-1", toolCallId: call.id, label: "Survey", status: "done", mode: "async", cwd: "/tmp", prompt: "Count.",
    startedAt: "2026-10-01T10:00:00.000Z", finishedAt: "2026-10-01T10:06:00.000Z", updates: [] };
  // The transcript reads the detail of a reply when its row is in view.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() => this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    unobserve() {}
    disconnect() {}
  });
  give(projects(project("Billing tests", board)));
  // The person closed the Board before, so View log opens the side panel first.
  localStorage.setItem('mage:project-board-closed:[null,"projects","/x/projects/board"]', "1");
  const { view, shown } = await mount({ width: 900, respond: (url) => {
    if (url.includes("/subagents/run-1/logs")) return new Response(null, { status: 500 });
    if (url.includes("/subagents")) return Response.json({ items: [run] });
    if (url.includes("/messages/m_1")) return Response.json({ ...answer, reasoning: [], toolCalls: [call], parts: [{ type: "tool", call }] });
    if (url.includes("/feed?")) return Response.json({ items: [answer], hasBefore: false, hasAfter: false, live: null });
  } });
  await shown();
  await vi.waitFor(() => expect(view.getByRole("button", { name: /Survey finished/ })).toBeTruthy());
  view.getByRole("button", { name: /Survey finished/ }).click();
  view.getByRole("button", { name: "View log" }).click();
  await vi.waitFor(() => expect(view.getByRole("complementary", { name: "Worker log" })).toBeTruthy());
  await vi.waitFor(() => expect(view.getByRole("alert").textContent).toBe("Couldn’t load the worker log."));
  // The chat beside a log can be 400 px narrow, and the chat beside a project Board keeps 480 px.
  expect(view.getByRole("complementary").style.width).toBe("447px");
  view.getByRole("button", { name: "Back to Board" }).click();
  await vi.waitFor(() => expect(view.getByRole("region", { name: "Board" })).toBeTruthy());
  await vi.waitFor(() => expect(view.getByRole("complementary").style.width).toBe("414px"));
});

it("shows a device request only when the page is known, so Change access always opens", async () => {
  let answer!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  items = () => held;
  const { view, shown } = await mount({ agentId: "lead@Mac-Studio" });
  await vi.waitFor(() => expect(view.getByText("Loading messages…")).toBeTruthy());
  /** The gateway sends each request that waits after each subscribe. */
  const request = () => socket.onDeviceApprovalRequest?.({ type: "device_approval_request", approvalId: "a1", gateway: "Mac-Studio",
    agentId: "lead@Mac-Studio", chat: "session:thread:t-1", toolCallId: "call-1", tool: "device_bash", cwd: "/tmp",
    arguments: { command: "ls" } });
  await new Promise((resolve) => setTimeout(resolve, 100));
  request();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByRole("button", { name: "Change access" })).toBeNull();
  answer(Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "ok",
    extensions: [projects(project("Billing tests", {}, "lead@Mac-Studio"))] }] }));
  await shown();
  await vi.waitFor(() => { request(); expect(view.getByRole("button", { name: "Change access" })).toBeTruthy(); });
  view.getByRole("button", { name: "Change access" }).click();
  await vi.waitFor(() => expect(view.getByRole("region", { name: "Access to this Mac" })).toBeTruthy());
});

it("offers no Review line for a waiting request until the page shows its card", async () => {
  let answer!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  items = () => held;
  const { view, shown } = await mount();
  await vi.waitFor(() => expect(view.getByText("Loading messages…")).toBeTruthy());
  /** The gateway sends each request that waits after each subscribe. */
  const request = () => socket.onDeviceApprovalRequest?.({ type: "device_approval_request", approvalId: "run-1", gateway: "",
    agentId: "lead", chat: "session:thread:t-1", toolCallId: "call-1", tool: "ask_agent", cwd: "", arguments: {},
    ask: { asking: { id: "lead", name: "Project Lead" }, asked: { id: "lode", name: "Lode" }, message: "Count.",
      runId: "run-1", requestedAt: Date.now(), endsAt: Date.now() + 3_600_000, connected: true } });
  await new Promise((resolve) => setTimeout(resolve, 100));
  request();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByRole("button", { name: /Review/ })).toBeNull();
  answer(Response.json({ extensions: [projects(project())] }));
  await shown();
  await vi.waitFor(() => { request(); expect(view.getByRole("button", { name: /Review/ })).toBeTruthy(); });
});

const asked = "Which area do I test first?";
const studioItems = (item: object) => () => Response.json({ extensions: [],
  linked: [{ gateway: "Mac-Studio", status: "ok", extensions: [projects(item)] }] });
/** The panel item on this computer or on a linked gateway. */
const places = [
  { place: "local", agentId: "lead", answer: (item: object) => () => Response.json({ extensions: [projects(item)] }) },
  { place: "linked", agentId: "lead@Mac-Studio", answer: studioItems },
];

it.each(places)("marks the panel button while a question waits, and keeps the page, $place", async ({ agentId, answer }) => {
  const item = (question?: string) => ({ ...project("Billing tests", board, agentId), question });
  items = answer(item(""));
  const { container, header, shown } = await mount({ agentId, respond: linkedView });
  await shown();
  const button = header().getByRole("button", { name: "Board" });
  expect(button.querySelector(".panel-attention")).toBeNull();
  button.click();
  await vi.waitFor(() => expect(container.querySelector("iframe")).toBeTruthy());
  const frame = container.querySelector("iframe");
  items = answer(item(asked));
  changed();
  await vi.waitFor(() => expect(button.getAttribute("aria-label")).toBe("Board, needs attention"));
  expect(button.querySelector(".panel-attention")).toBeTruthy();
  fireEvent.pointerOver(button);
  expect(within(within(document.body).getByRole("tooltip")).getByText(asked)).toBeTruthy();
  fireEvent.pointerOut(button);
  items = answer(item(undefined));
  changed();
  await vi.waitFor(() => expect(button.getAttribute("aria-label")).toBe("Board"));
  expect(button.querySelector(".panel-attention")).toBeNull();
  expect(container.querySelector("iframe")).toBe(frame);
});

it("marks the phone button while a question waits", async () => {
  give(projects({ ...project("Billing tests", board), question: asked }));
  const { header, shown } = await mount({ phone: true });
  await shown();
  const button = header().getByRole("button", { name: "Board, needs attention" });
  expect(button.querySelector(".panel-attention")).toBeTruthy();
});

/** Opens the panel of the item and returns the frame of its page. */
async function openPanel({ agentId, answer }: (typeof places)[number], options: Options = {}) {
  items = answer(project("Billing tests", board, agentId));
  const page = await mount({ agentId, respond: linkedView, ...options });
  await page.shown();
  page.header().getByRole("button", { name: "Board" }).click();
  const frame = await vi.waitFor(() => {
    const found = page.container.querySelector<HTMLIFrameElement>('iframe[title="Board view"]');
    expect(found).toBeTruthy();
    return found!;
  });
  return { ...page, frame };
}

it.each(places.flatMap((place) => [{ ...place, phone: true }, { ...place, phone: false }]))(
  "names the frame of the page only on a phone, $place, phone $phone", async ({ phone, ...place }) => {
    const { frame } = await openPanel(place, { phone });
    expect(frame.getAttribute("name")).toBe(phone ? "phone" : null);
  });

const post = (frame: HTMLIFrameElement, data: unknown, source: Window | null = frame.contentWindow) =>
  window.dispatchEvent(new MessageEvent("message", { data, source }));
const emptyFeed = (archived = false, off = false) => Response.json({
  items: [], hasBefore: false, hasAfter: false, live: null, project: { title: "Billing tests", archived },
  ...(off && { threadExtensionOff: { id: "projects", name: "Projects" } }),
});

it("opens the Board on a desktop and remembers only an explicit close", async () => {
  give(projects(project("Billing tests", board)));
  const visit = () => mount({ width: 900 });
  const first = await visit();
  const frame = await first.view.findByTitle<HTMLIFrameElement>("Board view");
  expect(within(first.view.getByRole("region", { name: "Chat transcript" })).queryByRole("heading", { name: "Billing tests" })).toBeNull();
  post(frame, { type: "mage:answer" });
  await vi.waitFor(() => expect(first.view.queryByTitle("Board view")).toBeNull());
  dispose?.();
  const second = await visit();
  await second.view.findByTitle("Board view");
  second.header().getByRole("button", { name: "Board" }).click();
  expect(second.view.queryByTitle("Board view")).toBeNull();
  dispose?.();
  const third = await visit();
  await third.view.findByText(reply.text);
  const button = third.header().getByRole("button", { name: "Board" });
  expect(third.view.queryByTitle("Board view")).toBeNull();
  button.click();
  await third.view.findByTitle("Board view");
  dispose?.();
  const fourth = await visit();
  await fourth.view.findByTitle("Board view");
});

it("keeps the last panel of a normal chat after a Board opens by default", async () => {
  const normal = () => mount({ path: "/chat/lead" });
  const first = await normal();
  (await first.header().findByRole("button", { name: "Memory" })).click();
  await first.view.findByRole("region", { name: "Memory" });
  dispose?.();
  give(projects(project("Billing tests", board)));
  const projectChat = await mount({ width: 900 });
  await projectChat.view.findByTitle("Board view");
  dispose?.();
  const last = await normal();
  await last.header().findByRole("button", { name: "Memory" });
  fireEvent.keyDown(window, { key: ".", metaKey: true });
  expect(last.view.getByRole("region", { name: "Memory" })).toBeTruthy();
});

it("remembers a Board close from the panel shortcut", async () => {
  give(projects(project("Billing tests", board)));
  const first = await mount({ width: 900 });
  await first.view.findByTitle("Board view");
  fireEvent.keyDown(window, { key: ".", ctrlKey: true });
  expect(first.view.queryByTitle("Board view")).toBeNull();
  dispose?.();
  const last = await mount({ width: 900 });
  await last.view.findByText(reply.text);
  await last.header().findByRole("button", { name: "Board" });
  await later();
  expect(last.view.queryByTitle("Board view")).toBeNull();
});

it("keeps the cursor in the message box when the Board opens by default", async () => {
  give(projects(project("Billing tests", board)));
  const feed = Promise.withResolvers<Response>();
  const { view } = await mount({ width: 900, respond: (url) => url.includes("/feed?") ? feed.promise : undefined });
  try {
    const composer = await view.findByPlaceholderText("Message the Lead…");
    composer.focus();
    expect(document.activeElement).toBe(composer);
    feed.resolve(emptyFeed());
    await view.findByTitle("Board view");
    expect(document.activeElement).toBe(composer);
  } finally { feed.resolve(emptyFeed()); }
});

it.each([{ width: 805, phone: false }, { width: 390, phone: true }])("leaves the welcome screen clear at $width px", async (layout) => {
  give(projects(project("Billing tests", { ...board, role: undefined })));
  const { header, view } = await mount({ ...layout, respond: (url) => url.includes("/feed?") ? emptyFeed() : undefined });
  const transcript = within(view.getByRole("region", { name: "Chat transcript" }));
  const heading = await transcript.findByRole("heading", { name: "Billing tests" });
  expect(heading.title).toBe("Billing tests");
  expect(transcript.getByText("Let's tackle this project.")).toBeTruthy();
  const composer = view.getByPlaceholderText<HTMLTextAreaElement>("Message the Lead…");
  expect(view.queryByTitle("Board view")).toBeNull();
  header().getByRole("button", { name: "Board" }).click();
  post(await view.findByTitle<HTMLIFrameElement>("Board view"), { type: "mage:ask-lead" });
  await vi.waitFor(() => expect(document.activeElement).toBe(composer));
  expect(composer.value).toBe("");
  expect(!!view.queryByTitle("Board view")).toBe(!layout.phone);
});

it("opens the linked Board named in the address and gives the frame the gateway name", async () => {
  const agentId = "lead@Mac-Studio";
  items = studioItems(project("Billing tests", board, agentId));
  const { view } = await mount({ agentId, phone: true, path: "/chat/lead%40Mac-Studio?thread=t-1&panel=item-panel", respond: linkedView });
  const frame = await view.findByTitle<HTMLIFrameElement>("Board view");
  expect(frame.name).toBe("phone");
  const send = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  fireEvent.load(frame);
  expect(send).toHaveBeenCalledWith({ type: "mage:project-gateway", name: "Mac-Studio" }, "*");
});

it("uses the Mage discard prompt on close and when leaving a project with unsaved edits", async () => {
  const { view, header, frame } = await openPanel(places[0]!);
  post(frame, { type: "mage:project-dirty", dirty: true });
  const prompt = () => within(document.body).findByRole("alertdialog", { name: "Discard unsaved changes?" });
  header().getByRole("button", { name: "Board" }).click();
  within(await prompt()).getByRole("button", { name: "Keep editing" }).click();
  expect(view.getByTitle("Board view")).toBe(frame);
  view.getByRole("link", { name: "Sidebar: new thread" }).click();
  expect(location.search).toContain("thread=t-1");
  within(await prompt()).getByRole("button", { name: "Discard" }).click();
  await vi.waitFor(() => expect(location.search).not.toContain("thread=t-1"));
  expect(view.queryByTitle("Board view")).toBeNull();
});

it.each([{ archived: true, off: false }, { archived: false, off: true }])("shows only the project name in the welcome screen: %j", async ({ archived, off }) => {
  give();
  const { view } = await mount({ width: 900, respond: (url) => url.includes("/feed?") ? emptyFeed(archived, off) : undefined });
  const transcript = within(view.getByRole("region", { name: "Chat transcript" }));
  await transcript.findByRole("heading", { name: "Billing tests" });
  expect(transcript.queryByText("Let's tackle this project.")).toBeNull();
  expect(view.queryByTitle("Board view")).toBeNull();
});

const openLog = (frame: HTMLIFrameElement, run: unknown = "run-1") => post(frame, { type: "mage:open-log", run, extra: 1 });
const worker = { id: "run-1", label: "Survey", status: "done", mode: "async", cwd: "/tmp", prompt: "Count the areas.",
  startedAt: "2026-10-01T10:00:00.000Z", finishedAt: "2026-10-01T10:06:00.000Z", updates: [], archived: true };
/** A gateway with these answers to the reads of the run list, and a linked page view. */
const workers = (list: () => Response | Promise<Response>) => (url: string, init?: RequestInit) =>
  linkedView(url, init) ?? (url.includes("/logs") ? Response.json({ cursor: 0, events: [] })
    : url.includes("/subagents") ? list() : undefined);
const runs = (...items: object[]) => () => Response.json({ items });
const unavailable = "This log is not available.";
const later = () => new Promise((resolve) => setTimeout(resolve, 50));

it.each(places.flatMap((place) => [{ ...place, phone: true }, { ...place, phone: false }]))(
  "opens the log of a worker in place of the panel, $place, phone $phone", async ({ phone, ...place }) => {
    const { view, frame } = await openPanel(place, { phone, respond: workers(runs(worker)) });
    openLog(frame);
    const log = await vi.waitFor(() => view.getByRole("complementary", { name: "Worker log" }));
    expect(within(log).getByText("Survey")).toBeTruthy();
    expect(view.queryByRole("region", { name: "Board" })).toBeNull();
    within(log).getByRole("button", { name: "Close log" }).click();
    await vi.waitFor(() => expect(view.queryByRole("complementary")).toBeNull());
    expect(view.queryByRole("region", { name: "Board" })).toBeNull();
    expect(view.getByText("Four areas have no tests.")).toBeTruthy();
    expect(view.queryByText(unavailable)).toBeNull();
  });

/** A new project shows its Board without a press in a row that is wide enough. */
async function openAtWidth(width: number, options: Options = {}) {
  items = places[0]!.answer(project("Billing tests", board));
  const page = await mount({ width, respond: linkedView, ...options });
  const frame = await vi.waitFor(() => {
    const found = page.container.querySelector<HTMLIFrameElement>('iframe[title="Board view"]');
    expect(found).toBeTruthy();
    return found!;
  });
  return { ...page, frame };
}

/** The side panel takes half of the row minus the 6 px gap, and leaves the chat 480 px. */
it.each([{ row: 1200, board: "597px" }, { row: 900, board: "414px" }, { row: 806, board: "320px" }])(
  "opens the Board $board wide in a row of $row px", async ({ row, board: width }) => {
    const { view } = await openAtWidth(row);
    expect(view.getByRole("complementary").style.width).toBe(width);
  });

it.each(places.flatMap((place) => [{ ...place, phone: true }, { ...place, phone: false }]))(
  "goes from the log of a worker back to the Board with one press, $place, phone $phone", async ({ phone, ...place }) => {
    const { view, frame } = await openPanel(place, { phone, respond: workers(runs(worker)) });
    openLog(frame);
    const log = await vi.waitFor(() => view.getByRole("complementary", { name: "Worker log" }));
    const back = within(log).getByRole("button", { name: "Back to Board" });
    expect(back.textContent).toBe("Board");
    back.click();
    await vi.waitFor(() => expect(view.getByRole("region", { name: "Board" })).toBeTruthy());
    expect(view.queryByRole("complementary", { name: "Worker log" })).toBeNull();
    await vi.waitFor(() => expect(view.getByTitle("Board view")).toBeTruthy());
  });

it("keeps a width from the keyboard from the Board to a log and back, until a double press on the edge", async () => {
  const { view, frame } = await openAtWidth(1200, { respond: workers(runs(worker)) });
  const panel = () => view.getByRole("complementary");
  const edge = () => view.getByRole("separator", { name: "Resize app view" });
  fireEvent.keyDown(edge(), { key: "ArrowRight" });
  expect(panel().style.width).toBe("577px");
  openLog(frame);
  await view.findByRole("complementary", { name: "Worker log" });
  expect(panel().style.width).toBe("577px");
  view.getByRole("button", { name: "Back to Board" }).click();
  await vi.waitFor(() => expect(view.getByRole("region", { name: "Board" })).toBeTruthy());
  expect(panel().style.width).toBe("577px");
  fireEvent.dblClick(edge());
  expect(panel().style.width).toBe("597px");
});

it("asks once before a worker log replaces a Board with a draft", async () => {
  const { view, frame } = await openPanel(places[0]!, { respond: workers(runs(worker)) });
  post(frame, { type: "mage:project-dirty", dirty: true });
  const prompt = () => within(document.body).findByRole("alertdialog", { name: "Discard unsaved changes?" });
  openLog(frame);
  within(await prompt()).getByRole("button", { name: "Keep editing" }).click();
  expect(view.getByTitle("Board view")).toBe(frame);
  expect(view.queryByRole("complementary", { name: "Worker log" })).toBeNull();
  openLog(frame);
  within(await prompt()).getByRole("button", { name: "Discard" }).click();
  expect(within(document.body).queryByRole("alertdialog", { name: "Discard unsaved changes?" })).toBeNull();
  await view.findByRole("complementary", { name: "Worker log" });
});

it("reads the list again for a run that started after the last read, also while a read runs", async () => {
  let first!: (response: Response) => void;
  let reads = 0;
  const list = () => ++reads === 1 ? new Promise<Response>((resolve) => { first = resolve; }) : runs(worker)();
  const { view, frame } = await openPanel(places[0]!, { respond: workers(list) });
  await vi.waitFor(() => expect(reads).toBe(1));
  openLog(frame);
  await later();
  expect(view.queryByRole("complementary", { name: "Worker log" })).toBeNull();
  expect(view.queryByText(unavailable)).toBeNull();
  // This read started before the message, so it cannot have the run.
  first(runs()());
  await vi.waitFor(() => expect(view.getByRole("complementary", { name: "Worker log" })).toBeTruthy());
  expect(view.queryByText(unavailable)).toBeNull();
});

it.each([["a run of another chat", runs(worker)], ["a failed read", () => new Response(null, { status: 500 })]])(
  "opens nothing and says so for %s", async (_, list) => {
    const { view, frame } = await openPanel(places[0]!, { respond: workers(list) });
    openLog(frame, "run-9");
    await vi.waitFor(() => expect(view.getByText(unavailable)).toBeTruthy());
    expect(view.getByRole("region", { name: "Board" })).toBeTruthy();
    expect(view.queryByRole("complementary", { name: "Worker log" })).toBeNull();
  });

it.each(["closes the panel", "goes to another chat", "closes and opens the panel again"])(
  "does nothing more when the person %s during the read", async (leave) => {
    const held: ((response: Response) => void)[] = [];
    let hold = false;
    const list = () => hold ? new Promise<Response>((resolve) => { held.push(resolve); }) : runs()();
    const { view, header, frame } = await openPanel(places[0]!, { respond: workers(list) });
    await later();
    hold = true;
    openLog(frame);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    if (leave === "goes to another chat") view.getByRole("link", { name: "Sidebar: new thread" }).click();
    else header().getByRole("button", { name: "Board" }).click();
    if (leave === "closes and opens the panel again") header().getByRole("button", { name: "Board" }).click();
    hold = false;
    held[0]!(runs(worker)());
    await later();
    expect(view.queryByRole("complementary", { name: "Worker log" })).toBeNull();
    expect(view.queryByText(unavailable)).toBeNull();
  });

it("ignores a message of another frame, a run that is no string, and the messages of an item page", async () => {
  const { view, frame } = await openPanel(places[0]!, { respond: workers(runs(worker)) });
  await later();
  const other = document.body.appendChild(document.createElement("iframe"));
  post(frame, { type: "mage:open-log", run: "run-1" }, other.contentWindow);
  post(frame, { type: "mage:answer" }, other.contentWindow);
  openLog(frame, 1);
  post(frame, null);
  post(frame, "mage:answer");
  post(frame, { type: "mage:navigate", item: { type: "project", id: "billing" } });
  post(frame, { type: "mage:created", item: { type: "project", id: "billing" } });
  await later();
  expect(view.getByRole("region", { name: "Board" })).toBeTruthy();
  expect(view.queryByRole("complementary", { name: "Worker log" })).toBeNull();
  expect(view.queryByText(unavailable)).toBeNull();
});

it.each(places.flatMap((place) => [{ ...place, phone: true }, { ...place, phone: false }]))(
  "opens the Webhooks panel of its own lead for the page, $place, phone $phone", async ({ phone, ...place }) => {
    const capabilities = { multiUser: false, extensions: { webhooks: true } };
    setCapabilitiesForTests(capabilities);
    const { view, frame } = await openPanel(place, { phone,
      respond: (url, init) => linkedView(url, init) ?? (url.endsWith("/capabilities") ? Response.json(capabilities) : undefined) });
    // The page names no agent and no address that counts.
    post(frame, { type: "mage:open-webhooks", agentId: "other", href: "https://example.test/chat/other" });
    await vi.waitFor(() => expect(view.getByRole("region", { name: "Webhooks" })).toBeTruthy());
    expect(location.pathname).toBe(`/chat/${encodeURIComponent(place.agentId)}`);
    expect(view.queryByRole("region", { name: "Board" })).toBeNull();
  });

const messageBox = (view: ReturnType<typeof within>) => view.getByPlaceholderText(/^Message /) as HTMLTextAreaElement;
const answer = (frame: HTMLIFrameElement) => post(frame, { type: "mage:answer" });

it.each(places.flatMap((place) => [{ ...place, phone: true }, { ...place, phone: false }]))(
  "closes the panel for Answer and puts the cursor in the message box, $place, phone $phone", async ({ phone, ...place }) => {
    const { view, frame } = await openPanel(place, { phone });
    const box = messageBox(view);
    fireEvent.input(box, { target: { value: "Start with the invoices" } });
    answer(frame);
    await vi.waitFor(() => expect(view.queryByRole("region", { name: "Board" })).toBeNull());
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("Start with the invoices");
    expect(box.closest("[inert]")).toBeNull();
  });

it.each([true, false])("closes a dashboard below the panel for Answer only on a phone, phone %s", async (phone) => {
  const { view, frame } = await openPanel(places[0]!, { phone, path: "/chat/lead?thread=t-1&dashboard=garden" });
  const dashboard = () => view.queryByTitle(/dashboard$/);
  await vi.waitFor(() => expect(dashboard()).toBeTruthy());
  answer(frame);
  await vi.waitFor(() => expect(view.queryByRole("region", { name: "Board" })).toBeNull());
  expect(!!dashboard()).toBe(!phone);
  expect(document.activeElement).toBe(messageBox(view));
  expect(messageBox(view).closest("[inert]")).toBeNull();
});

it("opens nothing when the read after the message fails, though the read before it had the run", async () => {
  let first!: (response: Response) => void;
  let reads = 0;
  const list = () => ++reads === 1 ? new Promise<Response>((resolve) => { first = resolve; }) : new Response(null, { status: 500 });
  const { view, frame } = await openPanel(places[0]!, { respond: workers(list) });
  await vi.waitFor(() => expect(reads).toBe(1));
  openLog(frame);
  first(runs(worker)());
  await vi.waitFor(() => expect(view.getByText(unavailable)).toBeTruthy());
  expect(view.queryByRole("complementary", { name: "Worker log" })).toBeNull();
});

it("reads the list for a new run also when an earlier read said that subagents are off", async () => {
  let off = true;
  const list = () => off ? Response.json({ error: "extension_disabled" }, { status: 404 }) : runs(worker)();
  const { view, frame } = await openPanel(places[0]!, { respond: workers(list) });
  await later();
  off = false;
  openLog(frame);
  await vi.waitFor(() => expect(view.getByRole("complementary", { name: "Worker log" })).toBeTruthy());
  expect(view.queryByText(unavailable)).toBeNull();
});

it("opens a project of a linked gateway from its line, and shows the sender of a passed-on message there", async () => {
  const call = { id: "pass", name: "project_send", status: "done", isError: false, endedAt: Date.now(),
    result: { text: JSON.stringify({ status: "sent", project: { id: "billing", title: "Billing tests" },
      link: "/chat/lead?thread=t-1", summary: "Do invoice webhooks first" }) } };
  const sent = { id: "m_2", role: "assistant", timestamp: Date.now(), text: "Message sent.", toolCallCount: 1 };
  const passedOn = { id: "m_1", role: "user", sender: "Grug", timestamp: Date.now(),
    text: "Do invoice webhooks first.", agent: { id: "grug", for: "Thinh" } };
  const linked = (id: string, name: string) => ({ id, name, gateway: "Mac-Studio", durable: true,
    avatar: `/api/agents/${encodeURIComponent(id)}/avatar` });
  const agents = [linked("grug@Mac-Studio", "Grug"), linked("lead@Mac-Studio", "Project Lead")];
  // Every row is in view, so its detail loads.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly seen: IntersectionObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() => this.seen([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
    }
    unobserve() {}
    disconnect() {}
  });
  const { view } = await mount({ agentId: "grug@Mac-Studio", respond: (url) => {
    if (url === "/api/agents") return Response.json(agents);
    if (url === "/api/agents/lead%40Mac-Studio") return Response.json(agents[1]);
    if (url.includes("/feed/messages/")) return Response.json({ ...sent, reasoning: [], toolCalls: [call],
      parts: [{ type: "tool", call }, { type: "text", text: sent.text }] });
    if (url.includes("/feed?")) return Response.json({ items: url.startsWith("/api/agents/lead%40Mac-Studio/") ? [passedOn] : [sent],
      hasBefore: false, hasAfter: false, live: null });
  } });
  const open = await vi.waitFor(() => view.getByRole("link", { name: "Open project" }));
  expect(open.getAttribute("href")).toBe("/chat/lead%40Mac-Studio?thread=t-1");
  fireEvent.click(open);
  await vi.waitFor(() => expect(view.getByText("Grug", { selector: "strong" }).closest(".feed-agent-message")!
    .querySelector("img")!.getAttribute("src")).toBe("/api/agents/grug%40Mac-Studio/avatar"));
  expect(view.getByText("Do invoice webhooks first.")).toBeTruthy();
});

// ALG-1296: the same line for a project of a linked gateway (Pom: "spec accepted as groomed").
it("shows what woke a project of a linked gateway as one line", async () => {
  const wake = { id: "m_1", role: "user", sender: "PR check failed", surface: "web", timestamp: Date.now(),
    text: "Handle it.", trigger: { kind: "schedule", about: "#215 Refunds" } };
  const lead = { id: "lead@Mac-Studio", name: "Project Lead", gateway: "Mac-Studio", durable: true };
  const { view } = await mount({ agentId: lead.id, respond: (url) => {
    if (url === "/api/agents") return Response.json([lead]);
    if (url === "/api/agents/lead%40Mac-Studio") return Response.json(lead);
    if (url.includes("/feed?")) return Response.json({ items: [wake], hasBefore: false, hasAfter: false, live: null });
  } });
  const line = await vi.waitFor(() => view.getByRole("button", { name: /woke this project/ }));
  expect(line.textContent).toContain("PR check failed woke this project · #215 Refunds");
  expect(view.queryByText("Handle it.")).toBeNull();
  fireEvent.click(line);
  expect(view.getByText("Handle it.")).toBeTruthy();
});

// ALG-1294: the back arrow. Seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
const entry = { type: "list", id: "all", key: "ext//projects/list/all", title: "Projects", list: "project" };
const withList = (...items: object[]) => ({ ...projects(...items),
  types: [{ id: "list", name: "Project list", icon: "folder-kanban" }, { id: "project", name: "Project", icon: "square-kanban" }] });

it("goes back on a phone to the list of the item, also when only a linked gateway has it", async () => {
  give(withList(entry, project()));
  const local = await mount({ phone: true });
  await local.shown();
  expect(local.header().getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/items/projects/list/all");
  dispose!();
  dispose = undefined;
  resetExtensionItemsForTests();
  clearCached();
  items = () => Response.json({ extensions: [], linked: [{ gateway: "Mac-Studio", status: "ok",
    extensions: [withList(entry, project("Invoices", {}, "lead@Mac-Studio"))] }] });
  const linked = await mount({ phone: true, agentId: "lead@Mac-Studio" });
  await linked.shown("Invoices");
  expect(linked.header().getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/items/projects/list/all");
});

it("goes back on a phone to the chats when no list has the type of the item", async () => {
  const { header, shown } = await mount({ phone: true });
  await shown();
  expect(header().getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/");
});

// ALG-1318: the model of the Lead in the header. Seam of the issue's "Testing Decisions" (Pom: "go").
const opus = { provider: "anthropic", model: "claude-opus-5-5", source: "environment" };
const leadDefault = { model: opus, thinking: "high" };
const leadFeed = (project: object = {}, feed: object = {}) => Response.json({ items: [reply], hasBefore: false, hasAfter: false, live: null,
  ...feed, project: { id: "billing", title: "Billing tests", archived: false, leadDefault, ...project } });
const cli = (runtime: string, model: string) => ({ provider: runtime, runtime, model });
const control = (header: ReturnType<typeof within>) => header.queryByRole("button", { name: /^Model & thinking/ }) as HTMLButtonElement | null;

it.each([
  ["its own setting", { leadModel: { model: { provider: "openai", model: "gpt-5.5" }, thinking: "off" } }, "gpt-5.5 · Off"],
  ["the default", {}, "claude-opus-5-5 · High (default)"],
  ["only a thinking level", { leadModel: { thinking: "max" } }, "claude-opus-5-5 · Max"],
  ["no thinking level", { leadDefault: { model: opus, thinking: null } }, "claude-opus-5-5 (default)"],
  ["a CLI", { leadModel: { model: cli("codex", "gpt-5.5") } }, "Codex CLI · gpt-5.5 · High"],
  ["a CLI with its own default model", { leadModel: { model: cli("claude-code", "default") } }, "Claude Code · High"],
  ["a CLI that has no name here", { leadModel: { model: cli("kiln-cli", "clay") } }, "kiln-cli · clay · High"],
  ["an ID with a slash", { leadModel: { model: { provider: "openrouter", model: "meta/llama/llama-5" } } }, "llama-5 · High"],
])("shows the model and thinking level of a project in its header: %s", async (_, project, text) => {
  const { header, shown } = await mount({ respond: (url) => url.includes("/feed?") ? leadFeed(project) : undefined });
  await shown();
  await vi.waitFor(() => expect(control(header())?.textContent).toBe(text));
  expect(control(header())!.getAttribute("aria-label")).toBe(`Model & thinking: ${text}`);
});

const modelRow = (model: string, name: string) => ({ provider: "anthropic", model, name, source: "environment", ready: true });
const rows = [modelRow("claude-opus-5-5", "Claude Opus 5.5"), modelRow("claude-sonnet-5-6", "Claude Sonnet 5.6")];
const sonnet = { provider: "anthropic", model: "claude-sonnet-5-6", source: "environment" };
const dialog = () => within(document.body).queryByRole("dialog", { name: "Model & thinking" });

/** A gateway that keeps the setting of the project and gives it in the feed. */
function leadGateway(agentId: string, start: { leadModel?: object } = {}) {
  const gateway = agentId.split("@")[1];
  const base = gateway ? `/api/relay/gateways/${gateway}/api` : "/api";
  const state = { leadModel: start.leadModel as object | undefined, sent: [] as [string, string, unknown][], reads: 0,
    save: undefined as (() => Response | Promise<Response>) | undefined, project: {} as object, rows };
  const respond = (url: string, init?: RequestInit) => {
    if (url.includes("/feed?")) return leadFeed({ ...(state.leadModel && { leadModel: state.leadModel }), ...state.project });
    if (url === `${base}/projects/models?lead=lead`) {
      state.reads++;
      return Response.json({ models: state.rows, leadDefault });
    }
    if (init?.method === "PATCH" && url.includes("/projects/")) {
      const body = JSON.parse(String(init.body)) as { leadModel: object | null };
      state.sent.push(["PATCH", url, body]);
      if (state.save) return state.save();
      state.leadModel = body.leadModel ?? undefined;
      return Response.json({ ...(state.leadModel && { leadModel: state.leadModel }), leadDefault });
    }
  };
  return { state, respond, url: `${base}/projects/billing` };
}

async function openProjectChat(agentId: string, start: { leadModel?: object } = {}, options: Options = {}) {
  const linked = agentId.includes("@");
  items = linked ? studioItems(project("Billing tests", {}, agentId)) : () => Response.json({ extensions: [projects(project())] });
  const gateway = leadGateway(agentId, start);
  const page = await mount({ agentId, respond: gateway.respond, ...options });
  await page.shown();
  const button = () => vi.waitFor(() => {
    const found = control(page.header());
    expect(found).toBeTruthy();
    return found!;
  });
  const openDialog = async () => {
    (await button()).click();
    return leadDialog();
  };
  return { ...page, ...gateway, button, openDialog };
}

async function leadDialog() {
  const box = within(await vi.waitFor(() => { expect(dialog()).toBeTruthy(); return dialog()!; }));
  const field = (label: string) => box.getByRole("button", { name: new RegExp(`^${label}:`) }) as HTMLButtonElement;
  const save = () => box.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  const loaded = () => vi.waitFor(() => expect(field("Model").disabled).toBe(false));
  const pickModel = (name: string) => { field("Model").click(); box.getByRole("option", { name: new RegExp(name) }).click(); };
  const pickThinking = (name: string) => { field("Thinking").click(); box.getByRole("option", { name }).click(); };
  return { box, field, save, loaded, pickModel, pickThinking };
}

const bothPlaces = places.map(({ place, agentId }) => ({ place, agentId }));

it.each(bothPlaces)("saves the model and thinking level of an open project, $place", async ({ agentId }) => {
  const { state, url, header, view, button, openDialog } = await openProjectChat(agentId);
  await vi.waitFor(async () => expect((await button()).textContent).toBe("claude-opus-5-5 · High (default)"));
  expect(state.reads).toBe(0);
  const { box, field, save, loaded, pickModel, pickThinking } = await openDialog();
  expect(box.getByText("Applies from the next message.")).toBeTruthy();
  await loaded();
  expect(view.queryByRole("dialog")).toBeNull();
  expect(field("Model").textContent).toContain("Claude Opus 5.5");
  expect(save().disabled).toBe(true);
  pickModel("Claude Sonnet 5.6");
  pickThinking("Low");
  expect(box.getByText("Only for this project.")).toBeTruthy();
  save().click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(state.sent).toEqual([["PATCH", url, { leadModel: { model: sonnet, thinking: "low" } }]]);
  await vi.waitFor(() => expect(control(header())!.textContent).toBe("claude-sonnet-5-6 · Low"));
});

it.each(bothPlaces)("goes back to the default of the Lead with a save of no setting, $place", async ({ agentId }) => {
  const { state, url, header, openDialog } = await openProjectChat(agentId, { leadModel: { model: sonnet, thinking: "low" } });
  const { box, field, save, loaded } = await openDialog();
  await loaded();
  expect(field("Model").textContent).toContain("Claude Sonnet 5.6");
  expect(field("Thinking").textContent).toBe("Low");
  expect(save().disabled).toBe(true);
  box.getByRole("button", { name: "Use Project Lead’s default" }).click();
  save().click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(state.sent).toEqual([["PATCH", url, { leadModel: null }]]);
  await vi.waitFor(() => expect(control(header())!.textContent).toBe("claude-opus-5-5 · High (default)"));
});

it.each(bothPlaces)("shows a change of another tab after the sidebar signal only, and keeps an open dialog, $place", async ({ agentId }) => {
  const { state, header, button, openDialog } = await openProjectChat(agentId);
  await button();
  state.leadModel = { thinking: "max" };
  changed();
  await vi.waitFor(() => expect(control(header())!.textContent).toBe("claude-opus-5-5 · Max"));
  const { field, loaded, pickThinking } = await openDialog();
  await loaded();
  pickThinking("Low");
  state.leadModel = { thinking: "off" };
  changed();
  await vi.waitFor(() => expect(control(header())!.textContent).toBe("claude-opus-5-5 · Off"));
  expect(field("Thinking").textContent).toBe("Low");
});

it.each(bothPlaces)("keeps the dialog and its values after a refused or unanswered save, $place", async ({ agentId }) => {
  const { state, button, openDialog } = await openProjectChat(agentId);
  await button();
  const { box, field, save, loaded, pickThinking } = await openDialog();
  await loaded();
  pickThinking("Max");
  const held = Promise.withResolvers<Response>();
  state.save = () => held.promise;
  const saveButton = save();
  saveButton.click();
  const cancel = box.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
  await vi.waitFor(() => expect([saveButton.disabled, cancel.disabled, field("Model").disabled, field("Thinking").disabled]).toEqual([true, true, true, true]));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(dialog()).toBeTruthy();
  held.resolve(Response.json({ error: "Claude Opus 5.5 has no Max level." }, { status: 400 }));
  await vi.waitFor(() => expect(box.getByRole("alert").textContent).toBe("Claude Opus 5.5 has no Max level."));
  expect(field("Thinking").textContent).toBe("Max");
  state.save = () => { throw new TypeError("offline"); };
  save().click();
  await vi.waitFor(() => expect(box.getByRole("alert").textContent)
    .toBe(`${agentId.split("@")[1] ?? "Mage"} did not answer. Try again.`));
  expect(field("Thinking").textContent).toBe("Max");
  expect(save().disabled).toBe(false);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(dialog()).toBeNull();
  expect(state.sent).toHaveLength(2);
});

it("shows a saved model that is not in the list as unavailable, and saves another one", async () => {
  const gone = { provider: "anthropic", model: "claude-kiln-1" };
  const { state, url, openDialog } = await openProjectChat("lead", { leadModel: { model: gone } });
  const { field, save, loaded, pickModel } = await openDialog();
  await loaded();
  expect(field("Model").textContent).toContain("claude-kiln-1");
  expect(field("Model").textContent).toContain("Unavailable");
  pickModel("Claude Sonnet 5.6");
  save().click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(state.sent).toEqual([["PATCH", url, { leadModel: { model: sonnet } }]]);
});

const menuItem = (header: ReturnType<typeof within>) => {
  if (!header.queryByRole("menu")) header.getByRole("button", { name: "More" }).click();
  return within(header.getByRole("menu")).queryByRole("menuitem", { name: "Model & thinking" }) as HTMLButtonElement | null;
};

it.each(bothPlaces)("changes the setting from the More menu on a phone, $place", async ({ agentId }) => {
  const { state, url, header } = await openProjectChat(agentId, {}, { phone: true });
  expect(control(header())).toBeNull();
  (await vi.waitFor(() => {
    const found = menuItem(header());
    expect(found).toBeTruthy();
    return found!;
  })).click();
  const { save, loaded, pickThinking } = await leadDialog();
  await loaded();
  pickThinking("Low");
  save().click();
  await vi.waitFor(() => expect(dialog()).toBeNull());
  expect(state.sent).toEqual([["PATCH", url, { leadModel: { thinking: "low" } }]]);
});

it.each<[string, { project?: object; feed?: object }]>([
  ["an archived project", { project: { archived: true } }],
  ["Projects off", { feed: projectsOff }],
  ["a gateway that gives no default of the Lead", { project: { leadDefault: undefined } }],
  ["a gateway that gives no project ID", { project: { id: undefined } }],
])("has no control for %s, on a desktop or a phone", async (_, { project: fields, feed }) => {
  for (const phone of [false, true]) {
    const { header, view, shown } = await mount({ phone, respond: (url) => url.includes("/feed?") ? leadFeed(fields, feed) : undefined });
    await shown();
    await vi.waitFor(() => expect(view.getByText(reply.text)).toBeTruthy());
    expect(control(header())).toBeNull();
    if (phone) expect(menuItem(header())).toBeNull();
    dispose!();
    dispose = undefined;
    document.body.innerHTML = "";
    clearCached();
    resetExtensionItemsForTests();
  }
});

it("has no control in a normal chat", async () => {
  give();
  const { header, view } = await mount({ respond: (url) => url.includes("/feed?") ? leadFeed() : undefined });
  await vi.waitFor(() => expect(view.getByText(reply.text)).toBeTruthy());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(control(header())).toBeNull();
});

it.each([false, true])("offers no change while the person views the app as another one, phone %s", async (phone) => {
  setImpersonationStatus({ active: true } as never);
  try {
    const { header } = await openProjectChat("lead", {}, { phone });
    await vi.waitFor(() => {
      const found = phone ? menuItem(header()) : control(header());
      expect(found?.disabled).toBe(true);
    });
  } finally { setImpersonationStatus(undefined as never); }
});

/** A press as a browser sends it: a cancelled pointer event sends no mouse event. */
const press = (target: Element) => {
  if (fireEvent.pointerDown(target)) fireEvent.mouseDown(target);
};

it("closes only an open picker on a press outside the dialog", async () => {
  const { openDialog } = await openProjectChat("lead");
  const { field, loaded } = await openDialog();
  await loaded();
  field("Model").click();
  press(dialog()!.parentElement!);
  expect(field("Model").getAttribute("aria-expanded")).toBe("false");
  expect(dialog()).toBeTruthy();
  press(dialog()!.parentElement!);
  expect(dialog()).toBeNull();
});

it("closes only an open picker on a tap outside its sheet on a phone", async () => {
  const { header } = await openProjectChat("lead", {}, { phone: true });
  (await vi.waitFor(() => {
    const found = menuItem(header());
    expect(found).toBeTruthy();
    return found!;
  })).click();
  const { box, field, loaded } = await leadDialog();
  await loaded();
  field("Model").click();
  const sheet = box.getByRole("dialog", { name: "Model" });
  // A touch browser sends the mouse event after the tap. The sheet is closed then, so it lands around the dialog.
  if (fireEvent.pointerDown(sheet, { clientY: -1 })) fireEvent.mouseDown(dialog()!.parentElement!);
  expect(field("Model").getAttribute("aria-expanded")).toBe("false");
  expect(dialog()).toBeTruthy();
});

it.each([
  ["its name", { items: [], closedChats: "row" }],
  ["a message of it", { items: "hit", closedChats: [] }],
])("opens an archived project from the palette by %s as a project with its Board", async (_, found) => {
  give(projects());
  const item = { extension: "projects", id: "old", title: "Billing import", archived: true, role: "Lead",
    type: { id: "project", name: "Project", icon: "square-kanban" },
    panel: { name: "Board", icon: "square-kanban", path: "/x/projects/board/old" } };
  const chat = { kind: "chat", agentId: "lead", agentName: "Project Lead", threadId: "t-9", item };
  const answer = {
    items: found.items === "hit" ? [{ ...chat, id: "m_1", role: "user", snippet: "Billing invoices", timestamp: Date.now(), threadTitle: item.title }] : [],
    capped: false,
    closedChats: found.closedChats === "row" ? [{ ...chat, title: item.title, lastMessageAt: Date.now() }] : [],
  };
  const { header, view, shown } = await mount({ path: "/chat/lead", width: 1400, respond: (url) => {
    if (url.includes("/api/chat-search")) return Response.json(answer);
    if (url === "/api/me/sidebar-arrangement") return Response.json({ items: [], pinned: [], groups: [] });
    if (url === "/api/me/agent-activity") return Response.json({ agents: {}, threads: [], threadGateways: {} });
    if (url === "/api/rooms") return Response.json({ items: [] });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (url.startsWith("/api/agents/sessions/search")) return Response.json({ items: [] });
  } });
  await vi.waitFor(() => expect(view.getByText("Four areas have no tests.")).toBeTruthy());
  openSessionSearch();
  const input = await vi.waitFor(() => view.getByRole<HTMLInputElement>("combobox", { name: "Search chats" }));
  fireEvent.input(input, { target: { value: "billing" } });
  const row = await vi.waitFor(() => view.getByRole("option", { name: /Billing import/ }));
  row.click();
  await shown("Billing import");
  expect(header().getByRole("button", { name: "Board" })).toBeTruthy();
  expect(header().getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Board"]);
  await vi.waitFor(() => expect(view.getByRole("region", { name: "Board" })).toBeTruthy());
  // The sidebar answer never has an archived item, so the next read leaves the page as it is.
  window.dispatchEvent(new Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(header().getByRole("heading", { name: "Billing import" })).toBeTruthy();
  expect(location.search).toBe("?thread=t-9");
});
