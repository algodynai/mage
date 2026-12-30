// @vitest-environment jsdom
import { fireEvent, getAllByRole, getByRole, getByText, queryByRole, queryByText } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { threadListKey } from "../../api/agents";
import { putCached } from "../../api/cache";
import type { DurableThread } from "../../api/durable";
import { startAgentActivity } from "../../lib/agent-activity";
import { setImpersonationStatus } from "../ImpersonationBanner";
import { createDurableThreads, DurableThreadTabs, filterThreads, formatThreadAge } from "./DurableThreadTabs";

const first = { id: "glaze", title: "Matte glaze", preview: "Try a thin coat.", createdAt: 1, order: 1, lastActivityAt: 1, closed: true, generation: 1 };
const second = { ...first, id: "kiln", title: "Kiln schedule", preview: "Glaze is ready." };
let dispose: (() => void) | undefined;

it("reorders open tabs by drag and keyboard, keeping Main pinned across reload", async () => {
  const legacy = { ...first, order: undefined, closed: false };
  const kiln = { ...second, closed: false, order: 2 };
  let saved = [kiln, legacy];
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/agents/studio/threads" && !init?.method) return Response.json(saved);
    if (path === "/api/agents/studio/threads/order" && init?.method === "POST") {
      writes.push(JSON.parse(String(init.body)));
      saved = [{ ...kiln, order: 1 }, { ...legacy, order: 2 }];
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  }));
  const load = () => render(() => {
    const [active, select] = createSignal<string>();
    return <DurableThreadTabs agentId="studio" threads={createDurableThreads(() => "studio", active, select)} />;
  }, document.body);
  dispose = load();
  const names = () => getAllByRole(document.body, "tab").map((tab) => tab.textContent?.trim());
  const tab = (name: string) => getByRole(document.body, "tab", { name });
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Matte glaze", "Kiln schedule"]));

  const data = new Map<string, string>();
  const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) };
  const drag = (name: string, type: string, clientX = -1) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    fireEvent(tab(name), event);
  };
  expect(tab("Main")).not.toHaveProperty("draggable", true);
  drag("Kiln schedule", "dragstart");
  drag("Main", "dragover");
  drag("Main", "drop");
  expect(writes).toEqual([]);
  drag("Matte glaze", "dragover");
  drag("Matte glaze", "drop");
  expect(names()).toEqual(["Main", "Kiln schedule", "Matte glaze"]);
  await vi.waitFor(() => expect(writes).toEqual([{ ids: ["kiln", "glaze"] }]));

  dispose();
  dispose = load();
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Kiln schedule", "Matte glaze"]));
  fireEvent.keyDown(tab("Kiln schedule"), { key: "ArrowRight", ctrlKey: true, shiftKey: true });
  expect(names()).toEqual(["Main", "Matte glaze", "Kiln schedule"]);
  await vi.waitFor(() => expect(writes).toEqual([{ ids: ["kiln", "glaze"] }, { ids: ["glaze", "kiln"] }]));
});

beforeEach(() => delegateEvents(["click", "input", "keydown"]));
afterEach(() => {
  dispose?.();
  setImpersonationStatus(null);
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("opens one rightmost draft and discards it without changing the closed list", async () => {
  const fetchThreads = vi.fn(async () => Response.json([
    first, { ...first, id: "clay", title: "Clay", order: 2, closed: false }, { ...second, order: 3, closed: false },
  ]));
  vi.stubGlobal("fetch", fetchThreads);
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    return <DurableThreadTabs agentId="studio" threads={createDurableThreads(() => "studio", active, select)} />;
  }, document.body);
  const button = (name: string) => getByRole(document.body, "button", { name });
  await vi.waitFor(() => expect(getByRole(document.body, "tab", { name: "Clay" })).toBeTruthy());
  button("New thread").click();
  button("New thread").click();
  expect(getAllByRole(document.body, "tab").map((tab) => tab.textContent?.trim())).toEqual([
    "Main", "Clay", "Kiln schedule", "Draft",
  ]);
  expect(getByRole(document.body, "tab", { name: "Draft" }).getAttribute("aria-selected")).toBe("true");
  button("Close draft").click();
  expect(getByRole(document.body, "tab", { name: "Main" }).getAttribute("aria-selected")).toBe("true");
  button("Threads").click();
  const menu = getByRole(document.body, "menu", { name: "Closed threads" });
  expect(getAllByRole(menu, "menuitem").map((item) => item.textContent)).toEqual([
    expect.stringContaining("Matte glaze"), expect.stringContaining("New thread"),
  ]);
  expect(fetchThreads).toHaveBeenCalledOnce();
});

it("allows drafting while a reorder is pending and quietly returns to the old peer's order", async () => {
  const saved = [{ ...second, order: 2, closed: false }, { ...first, order: 1, closed: false }];
  let finishOrder!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finishOrder = resolve; });
  vi.stubGlobal("fetch", async (path: string) => path.endsWith("/order") ? pending : Response.json(saved));
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    return <DurableThreadTabs agentId="studio" threads={createDurableThreads(() => "studio", active, select)} />;
  }, document.body);
  const names = () => getAllByRole(document.body, "tab").map((tab) => tab.textContent?.trim());
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Matte glaze", "Kiln schedule"]));
  fireEvent.keyDown(getByRole(document.body, "tab", { name: "Kiln schedule" }), { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
  expect(names()).toEqual(["Main", "Kiln schedule", "Matte glaze"]);
  getByRole(document.body, "button", { name: "New thread" }).click();
  expect(names()).toEqual(["Main", "Kiln schedule", "Matte glaze", "Draft"]);

  finishOrder(new Response(null, { status: 404 }));
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Matte glaze", "Kiln schedule", "Draft"]));
  expect(queryByRole(document.body, "alert")).toBeNull();
});

function mount(items: DurableThread[] = [first, second]) {
  const [active, select] = createSignal<string>();
  const [currentItems, setItems] = createSignal(items);
  const threads = {
    items: currentItems, active, select, unread: (id?: string) => id === "glaze" && active() !== id,
    openTabs: () => currentItems().filter((item) => !item.closed),
    move: vi.fn(async () => {}),
    hasDraft: () => false, draftActive: () => false, openDraft: vi.fn(), closeDraft: vi.fn(),
    busy: () => false, error: () => "",
    open: vi.fn(async (_id: string) => undefined), close: vi.fn(async (_thread: DurableThread) => undefined),
    remove: vi.fn(async (_thread: DurableThread) => true),
    rename: vi.fn(async (_thread: DurableThread, _title: string) => undefined),
  };
  dispose = render(() => <DurableThreadTabs agentId="studio" threads={threads} />, document.body);
  const trigger = getByRole(document.body, "button", { name: /^Threads/ });
  return { threads, trigger, setItems, menu: () => getByRole(document.body, "menu", { name: "Closed threads" }) };
}

it("confirms deletion in the row and restores focus on Cancel or Escape", () => {
  const { trigger, menu } = mount();
  trigger.click();
  const row = () => getByRole(menu(), "menuitem", { name: /Matte glaze/ });
  const trash = () => getByRole(menu(), "button", { name: "Delete Matte glaze" });
  expect(trash().parentElement).toBe(row().parentElement);
  expect(trash().tabIndex).toBe(-1);
  expect(getByRole(menu(), "button", { name: "Delete Kiln schedule" })).toBeTruthy();

  trash().click();
  const confirmation = () => getByRole(menu(), "group", { name: "Delete Matte glaze" });
  expect(getByText(confirmation(), "Delete for good?")).toBeTruthy();
  expect(queryByRole(menu(), "menuitem", { name: /Matte glaze/ })).toBeNull();
  expect(document.activeElement).toBe(getByRole(confirmation(), "button", { name: "Delete" }));
  getByRole(confirmation(), "button", { name: "Cancel" }).click();
  expect(document.activeElement).toBe(row());

  trash().click();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(row());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});

it("updates the count and focus after deleting threads, including a 404 on retry", async () => {
  let saved = [first, second];
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/agents/studio/threads" && !init?.method) return Response.json(saved);
    if (init?.method === "DELETE") {
      requests.push(path);
      const id = path.split("/").at(-1);
      saved = saved.filter((thread) => thread.id !== id);
      return new Response(null, { status: id === "glaze" ? 204 : 404 });
    }
    return new Response(null, { status: 500 });
  }));
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    const threads = createDurableThreads(() => "studio", active, select);
    return <DurableThreadTabs agentId="studio" threads={threads} />;
  }, document.body);

  const trigger = getByRole(document.body, "button", { name: /^Threads/ });
  trigger.click();
  const menu = getByRole(document.body, "menu", { name: "Closed threads" });
  await vi.waitFor(() => getByRole(menu, "button", { name: "Delete Matte glaze" })).then((trash) => trash.click());
  getByRole(menu, "button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(document.activeElement).toBe(getByRole(menu, "menuitem", { name: /Kiln schedule/ })));
  expect(queryByRole(menu, "menuitem", { name: /Matte glaze/ })).toBeNull();
  expect(getByText(document.body, "Closed threads").textContent).toBe("Closed threads 1");

  getByRole(menu, "button", { name: "Delete Kiln schedule" }).click();
  getByRole(menu, "button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(getByText(menu, "No closed threads")).toBeTruthy());
  expect(document.activeElement).toBe(getByRole(menu, "menuitem", { name: "New thread" }));
  expect(getByText(document.body, "Closed threads").textContent?.trim()).toBe("Closed threads");
  expect(requests).toEqual(["/api/agents/studio/threads/glaze", "/api/agents/studio/threads/kiln"]);
});

it("shows a pending delete and lets the user retry an inline failure", async () => {
  const { trigger, menu, threads, setItems } = mount();
  let reject!: (error: Error) => void;
  threads.remove.mockImplementationOnce(() => new Promise<boolean>((_, fail) => { reject = fail; }));
  threads.remove.mockImplementationOnce(async () => {
    setItems([second]);
    return true;
  });
  trigger.click();
  getByRole(menu(), "button", { name: "Delete Matte glaze" }).click();
  getByRole(menu(), "button", { name: "Delete" }).click();
  expect(getByRole(menu(), "img", { name: "Deleting" })).toBeTruthy();
  expect(getByRole(menu(), "button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);

  reject(new DOMException("Request timed out", "TimeoutError"));
  const alert = await vi.waitFor(() => getByRole(menu(), "alert"));
  expect(getByText(alert, "Couldn’t delete this thread.")).toBeTruthy();
  expect(getByRole(menu(), "menuitem", { name: /Matte glaze/ })).toBeTruthy();
  expect(queryByRole(document.body, "alert")).toBe(alert);
  getByRole(alert, "button", { name: "Try again" }).click();
  expect(queryByRole(menu(), "alert")).toBeNull();
  expect(document.activeElement).toBe(getByRole(menu(), "button", { name: "Delete" }));
  getByRole(menu(), "button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(queryByRole(menu(), "menuitem", { name: /Matte glaze/ })).toBeNull());
  expect(threads.remove).toHaveBeenCalledTimes(2);
});

it("opens one confirmation at a time and moves past it with the arrow keys", () => {
  const { trigger, menu, threads } = mount();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const glaze = () => getByRole(menu(), "menuitem", { name: /Matte glaze/ });
  const kiln = () => getByRole(menu(), "menuitem", { name: /Kiln schedule/ });

  fireEvent.keyDown(glaze(), { key: "Backspace" });
  expect(queryByRole(document.body, "searchbox")).toBeNull();
  const deleteButton = () => getByRole(menu(), "button", { name: "Delete" });
  expect(document.activeElement).toBe(deleteButton());
  fireEvent.keyDown(deleteButton(), { key: "ArrowDown" });
  expect(document.activeElement).toBe(kiln());
  expect(queryByRole(menu(), "group")).toBeNull();

  fireEvent.keyDown(kiln(), { key: "Delete" });
  getByRole(menu(), "button", { name: "Delete Matte glaze" }).click();
  expect(queryByRole(menu(), "group", { name: "Delete Kiln schedule" })).toBeNull();
  expect(getByRole(menu(), "group", { name: "Delete Matte glaze" })).toBeTruthy();
  getByRole(document.body, "button", { name: "Search closed threads" }).click();
  expect(queryByRole(menu(), "group")).toBeNull();
  expect(threads.remove).not.toHaveBeenCalled();
});

it("hides delete actions during impersonation and a pending reopen", async () => {
  const { trigger, menu, threads } = mount();
  setImpersonationStatus({ active: true, admin: { id: "admin" }, target: { id: "member", email: null, name: null } });
  trigger.click();
  expect(queryByRole(menu(), "button", { name: /^Delete / })).toBeNull();
  setImpersonationStatus({ active: false });
  expect(getByRole(menu(), "button", { name: "Delete Matte glaze" })).toBeTruthy();

  let finish!: () => void;
  threads.open.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
  getByRole(menu(), "menuitem", { name: /Kiln schedule/ }).click();
  expect(getByRole(menu(), "img", { name: "Reopening" })).toBeTruthy();
  expect(queryByRole(menu(), "button", { name: /^Delete / })).toBeNull();
  finish();
  await vi.waitFor(() => expect(queryByRole(document.body, "menu")).toBeNull());
});

it("toggles title search, filters and highlights matches, and restores rows on Escape", () => {
  const { trigger, menu } = mount();
  trigger.click();
  expect(queryByRole(document.body, "searchbox")).toBeNull();
  const search = () => getByRole(document.body, "button", { name: "Search closed threads" });
  search().click();
  const input = getByRole(document.body, "searchbox", { name: "Search closed threads" });
  expect(document.activeElement).toBe(input);

  fireEvent.input(input, { target: { value: " GLAZE " } });
  expect(getByRole(menu(), "menuitem", { name: /Matte glaze/i })).toBeTruthy();
  expect(queryByRole(menu(), "menuitem", { name: /Kiln schedule/i })).toBeNull();
  expect(getByText(menu(), "glaze", { selector: "mark" })).toBeTruthy();
  expect(getByText(menu(), first.preview)).toBeTruthy();

  fireEvent.keyDown(input, { key: "Escape" });
  expect(queryByRole(document.body, "searchbox")).toBeNull();
  expect(document.activeElement).toBe(search());
  expect(getByRole(menu(), "menuitem", { name: /Kiln schedule/i })).toBeTruthy();
  expect(queryByText(menu(), "glaze", { selector: "mark" })).toBeNull();
});

it("moves focus through the rows and footer and waits for a keyboard reopen", async () => {
  const { trigger, menu, threads } = mount();
  let finish!: () => void;
  threads.open.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const glaze = getByRole(menu(), "menuitem", { name: /Matte glaze/i });
  const kiln = getByRole(menu(), "menuitem", { name: /Kiln schedule/i });
  const footer = getByRole(menu(), "menuitem", { name: "New thread" });
  expect(document.activeElement).toBe(glaze);
  fireEvent.keyDown(glaze, { key: "ArrowUp" });
  expect(document.activeElement).toBe(footer);
  fireEvent.keyDown(footer, { key: "ArrowDown" });
  expect(document.activeElement).toBe(glaze);
  fireEvent.keyDown(glaze, { key: "End" });
  expect(document.activeElement).toBe(footer);
  fireEvent.keyDown(footer, { key: "Home" });
  expect(document.activeElement).toBe(glaze);
  fireEvent.keyDown(glaze, { key: "ArrowDown" });
  expect(document.activeElement).toBe(kiln);
  // jsdom does not dispatch the native click for Enter on a focused button.
  fireEvent.click(kiln);
  expect(threads.open.mock.calls).toEqual([[second.id]]);
  expect(getByRole(kiln, "img", { name: "Reopening" })).toBeTruthy();
  expect(glaze.hasAttribute("disabled")).toBe(true);
  expect(footer.hasAttribute("disabled")).toBe(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");

  finish();
  await vi.waitFor(() => expect(queryByRole(document.body, "menu")).toBeNull());
  expect(document.activeElement).toBe(trigger);
});

it("starts search from the trigger and rows and reopens the first matching title from the input", async () => {
  const { trigger, menu, threads } = mount();
  trigger.focus();
  trigger.click();
  expect(document.activeElement).toBe(trigger);
  const input = () => getByRole(document.body, "searchbox") as HTMLInputElement;
  fireEvent.keyDown(trigger, { key: "k" });
  expect(input().value).toBe("k");
  expect(document.activeElement).toBe(input());
  fireEvent.keyDown(input(), { key: "ArrowDown" });
  const kiln = getByRole(menu(), "menuitem", { name: /Kiln schedule/i });
  expect(document.activeElement).toBe(kiln);
  fireEvent.keyDown(kiln, { key: "ArrowUp" });
  expect(document.activeElement).toBe(input());

  getByRole(document.body, "button", { name: "Close search" }).click();
  expect(queryByRole(document.body, "searchbox")).toBeNull();
  const glaze = getByRole(menu(), "menuitem", { name: /Matte glaze/i });
  glaze.focus();
  fireEvent.keyDown(glaze, { key: "/" });
  expect(input().value).toBe("");
  fireEvent.input(input(), { target: { value: "cobalt" } });
  expect(getByText(menu(), "No matching threads")).toBeTruthy();
  getByRole(menu(), "button", { name: "Clear search" }).click();
  expect(input().value).toBe("");
  expect(document.activeElement).toBe(input());

  fireEvent.input(input(), { target: { value: "glaze" } });
  fireEvent.keyDown(input(), { key: "Enter" });
  expect(threads.open.mock.calls).toEqual([[first.id]]);
  await vi.waitFor(() => expect(queryByRole(document.body, "menu")).toBeNull());
});

it("opens a draft from the empty popup and dismisses with Tab, Escape, or outside clicks", () => {
  const { trigger, menu, threads } = mount([]);
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(getByText(menu(), "No closed threads")).toBeTruthy();
  expect(queryByRole(document.body, "button", { name: "Search closed threads" })).toBeNull();
  const footer = () => getByRole(menu(), "menuitem", { name: "New thread" });
  expect(document.activeElement).toBe(footer());
  fireEvent.keyDown(footer(), { key: "Escape" });
  expect(document.activeElement).toBe(trigger);

  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(footer(), { key: "Tab" });
  expect(queryByRole(document.body, "menu")).toBeNull();
  expect(document.activeElement).not.toBe(trigger);

  trigger.click();
  fireEvent.mouseDown(document.body);
  expect(queryByRole(document.body, "menu")).toBeNull();
  trigger.click();
  footer().click();
  expect(threads.openDraft).toHaveBeenCalledOnce();
  expect(queryByRole(document.body, "menu")).toBeNull();
});

it("shares an open tab’s end slot between unread status and its close control", () => {
  const thread = { ...first, closed: false, lastActivityAt: Date.now() };
  const { threads } = mount([thread]);
  const mainItem = getByRole(document.body, "tab", { name: "Main" }).closest(".durable-thread-item");
  expect(mainItem).toBeTruthy();
  expect(queryByRole(mainItem as HTMLElement, "button")).toBeNull();

  const tab = getByRole(document.body, "tab", { name: thread.title });
  const item = tab.closest(".durable-thread-item") as HTMLElement;
  const close = getByRole(item, "button", { name: "Close Matte glaze" });
  const unread = getByRole(item, "img", { name: "Unread messages" });
  expect(close.closest(".durable-thread-end")).toBe(unread.closest(".durable-thread-end"));
  expect(close.getAttribute("tabindex")).toBe("-1");
  tab.click();
  expect(close.getAttribute("tabindex")).toBe("0");
  expect(queryByRole(item, "img", { name: "Unread messages" })).toBeNull();
  close.click();
  expect(threads.close.mock.calls).toEqual([[thread]]);
});

it("takes the dots of Main and of thread tabs from the gateway, not from browser marks", async () => {
  localStorage.setItem('mage:durable-reply-seen:["local","studio",null]', "1");
  const agentId = "studio";
  const thread = { ...first, closed: false };
  let mainUnread = false;
  let open = { id: "glaze", agentId, unread: false, working: false };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === `/api/agents/${agentId}/threads`) return Response.json([thread]);
    if (path === "/api/me/agent-activity") {
      return Response.json({ agents: { [agentId]: { running: false, lastResponseAt: 200, excerpt: "", unread: true, mainUnread,
        replies: { main: 200, threads: { glaze: 300 } } } }, threads: [open] });
    }
    return new Response(null, { status: 500 });
  }));
  const activity = startAgentActivity(() => {});
  const [active, select] = createSignal<string | undefined>("glaze");
  dispose = render(() => {
    const threads = createDurableThreads(() => agentId, active, select);
    return <DurableThreadTabs agentId={agentId} threads={threads} />;
  }, document.body);
  const dot = (name: string | RegExp) => queryByRole(
    getByRole(document.body, "tab", { name }).closest(".durable-thread-item") as HTMLElement, "img", { name: "Unread messages" });
  try {
    await activity.refresh();
    await vi.waitFor(() => expect(getByRole(document.body, "tab", { name: /Matte glaze/ })).toBeTruthy());
    expect(dot("Main")).toBeNull();
    expect(dot(/Matte glaze/)).toBeNull();

    mainUnread = true;
    open = { ...open, unread: true };
    await activity.refresh();
    await vi.waitFor(() => expect(dot("Main")).toBeTruthy());
    // The thread is on the screen.
    expect(dot(/Matte glaze/)).toBeNull();
    select(undefined);
    await vi.waitFor(() => expect(dot(/Matte glaze/)).toBeTruthy());
    expect(dot("Main")).toBeNull();
  } finally {
    activity.stop();
  }
});

it("shows Nova before the label of the conversation that is working", async () => {
  const agentId = "pottery";
  let entry: {
    running: boolean;
    working?: { main: boolean; threads: string[] };
    workingThread?: string;
  } = { running: true, working: { main: true, threads: [] } };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/agents/pottery/threads") return Response.json([{ ...second, closed: false }]);
    if (path === "/api/me/agent-activity") {
      return Response.json({ agents: { pottery: { lastResponseAt: 0, excerpt: "", unread: false, ...entry } } });
    }
    return new Response(null, { status: 404 });
  }));
  const activity = startAgentActivity(() => {});
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    return <DurableThreadTabs agentId={agentId} threads={createDurableThreads(() => agentId, active, select)} />;
  }, document.body);
  const indicator = { name: "An agent is working" };
  const working = (tab: HTMLElement) => queryByRole(tab, "img", indicator);
  try {
    const main = getByRole(document.body, "tab", { name: /Main/ });
    await vi.waitFor(() => expect(working(main)?.nextElementSibling?.textContent).toBe("Main"));
    const kiln = getByRole(document.body, "tab", { name: /Kiln schedule/ });
    entry = { running: true, working: { main: false, threads: ["kiln"] }, workingThread: "Kiln schedule" };
    await activity.refresh();
    expect(working(main)).toBeNull();
    expect(working(kiln)?.nextElementSibling?.textContent).toBe("Kiln schedule");
    kiln.focus();
    expect(document.activeElement).toBe(kiln);
    expect(getByRole(document.body, "tab", { name: "Kiln schedule", description: indicator.name })).toBe(kiln);
    expect(working(kiln)).toBeTruthy();

    entry = { running: false, working: { main: false, threads: [] } };
    await activity.refresh();
    expect(queryByRole(document.body, "img", indicator)).toBeNull();

    entry = { running: true };
    await activity.refresh();
    expect(working(main)).toBeTruthy();
    expect(working(kiln)).toBeNull();
    entry = { running: true, workingThread: "Kiln schedule" };
    await activity.refresh();
    expect(queryByRole(document.body, "img", indicator)).toBeNull();
  } finally {
    activity.stop();
  }
});

it("filters titles only, trimming whitespace and ignoring case", () => {
  expect(filterThreads([first, second], "  LaZe ")).toEqual([first]);
  expect(filterThreads([first, second], "  ")).toEqual([first, second]);
  expect(filterThreads([first, second], "thin coat")).toEqual([]);
});

it("formats activity in minutes, hours, yesterday, weekdays, and dates", () => {
  const now = new Date(2026, 10, 29, 12).getTime();
  const hour = 3_600_000;
  expect(formatThreadAge(now, now)).toBe("1m");
  expect(formatThreadAge(now - 5 * 60_000, now)).toBe("5m");
  expect(formatThreadAge(now - 2 * hour, now)).toBe("2h");
  expect(formatThreadAge(now - 26 * hour, now)).toBe("Yesterday");
  expect(formatThreadAge(new Date(2026, 10, 25, 12).getTime(), now)).toBe("Wed");
  expect(formatThreadAge(new Date(2026, 10, 20, 12).getTime(), now)).toBe("Nov 20");
});

it("keeps a closed row focused when a refresh replaces its title", async () => {
  const { trigger, menu, setItems, threads } = mount();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(document.activeElement).toBe(getByRole(menu(), "menuitem", { name: /Matte glaze/i }));

  setItems([{ ...first, title: "Glaze recipe" }, { ...second }]);
  const updated = getByRole(menu(), "menuitem", { name: /Glaze recipe/i });
  expect(document.activeElement).toBe(updated);
  fireEvent.keyDown(updated, { key: "ArrowDown" });
  const next = getByRole(menu(), "menuitem", { name: /Kiln schedule/i });
  expect(document.activeElement).toBe(next);
  fireEvent.click(next);
  expect(threads.open.mock.calls).toEqual([[second.id]]);
  await vi.waitFor(() => expect(queryByRole(document.body, "menu")).toBeNull());
});

it("returns keyboard focus to Main when closing the selected thread", async () => {
  const { threads, setItems } = mount([{ ...first, closed: false }]);
  const tab = getByRole(document.body, "tab", { name: first.title });
  tab.click();
  const close = getByRole(document.body, "button", { name: "Close Matte glaze" });
  threads.close.mockImplementationOnce(async () => {
    setItems([]);
    threads.select();
  });
  close.focus();
  close.click();
  await vi.waitFor(() => {
    expect(document.activeElement).toBe(getByRole(document.body, "tab", { name: "Main", selected: true }));
  });
});

const openKiln = { ...second, closed: false };

function editor() {
  return queryByRole(document.body, "textbox", { name: "Rename thread" }) as HTMLInputElement | null;
}

it("renames an open tab inline: double-click or F2 opens, Enter saves the trimmed title", async () => {
  const { threads } = mount([first, openKiln]);
  expect(editor()).toBeNull();
  fireEvent.dblClick(getByRole(document.body, "tab", { name: "Kiln schedule" }));
  expect(editor()?.value).toBe("Kiln schedule");
  fireEvent.input(editor()!, { target: { value: "  Kiln plan  " } });
  fireEvent.keyDown(editor()!, { key: "Enter" });
  expect(threads.rename.mock.calls).toEqual([[openKiln, "Kiln plan"]]);
  await vi.waitFor(() => expect(editor()).toBeNull());
  expect(getByRole(document.body, "tab", { name: "Kiln schedule" }).title).toBe("Kiln schedule\nDouble-click to rename");

  fireEvent.keyDown(getByRole(document.body, "tab", { name: "Kiln schedule" }), { key: "F2" });
  expect(editor()?.value).toBe("Kiln schedule");
});

it("cancels a rename on Escape, an empty or unchanged title, or blur without a change", () => {
  const { threads } = mount([first, openKiln]);
  const tab = () => getByRole(document.body, "tab", { name: "Kiln schedule" });
  fireEvent.dblClick(tab());
  fireEvent.input(editor()!, { target: { value: "Something else" } });
  fireEvent.keyDown(editor()!, { key: "Escape" });
  expect(editor()).toBeNull();

  fireEvent.dblClick(tab());
  fireEvent.input(editor()!, { target: { value: "   " } });
  fireEvent.keyDown(editor()!, { key: "Enter" });
  expect(editor()).toBeNull();

  fireEvent.dblClick(tab());
  fireEvent.keyDown(editor()!, { key: "Enter" });
  expect(editor()).toBeNull();

  fireEvent.dblClick(tab());
  fireEvent.blur(editor()!);
  expect(editor()).toBeNull();
  expect(threads.rename).not.toHaveBeenCalled();
});

it("saves a changed title when the input loses focus", () => {
  const { threads } = mount([first, openKiln]);
  fireEvent.dblClick(getByRole(document.body, "tab", { name: "Kiln schedule" }));
  fireEvent.input(editor()!, { target: { value: "Firing log" } });
  fireEvent.blur(editor()!);
  expect(threads.rename.mock.calls).toEqual([[openKiln, "Firing log"]]);
});

it("offers no rename on Main", () => {
  const { threads } = mount([first, openKiln]);
  const main = getByRole(document.body, "tab", { name: "Main" });
  fireEvent.dblClick(main);
  fireEvent.keyDown(main, { key: "F2" });
  expect(editor()).toBeNull();
  expect(main.title).toBe("");
  expect(threads.rename).not.toHaveBeenCalled();
});

it("shows a renamed title in the tab and in the closed-thread search", async () => {
  let saved = [{ ...openKiln, order: 1 }];
  const posts: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path === "/api/agents/studio/threads" && !init?.method) return Response.json(saved);
    if (path === "/api/agents/studio/threads/kiln/rename" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      saved = [{ ...saved[0]!, title: "Firing log" }];
      return Response.json(saved[0]);
    }
    if (path === "/api/agents/studio/threads/kiln/close" && init?.method === "POST") {
      saved = [{ ...saved[0]!, closed: true }];
      return Response.json(saved[0]);
    }
    return new Response(null, { status: 404 });
  }));
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    return <DurableThreadTabs agentId="studio" threads={createDurableThreads(() => "studio", active, select)} />;
  }, document.body);
  fireEvent.dblClick(await vi.waitFor(() => getByRole(document.body, "tab", { name: "Kiln schedule" })));
  fireEvent.input(editor()!, { target: { value: "Firing log" } });
  fireEvent.keyDown(editor()!, { key: "Enter" });
  await vi.waitFor(() => expect(getByRole(document.body, "tab", { name: "Firing log" })).toBeTruthy());
  expect(posts).toEqual([{ title: "Firing log" }]);
  getByRole(document.body, "button", { name: "Close Firing log" }).click();
  await vi.waitFor(() => expect(queryByRole(document.body, "tab", { name: "Firing log" })).toBeNull());
  getByRole(document.body, "button", { name: /^Threads/ }).click();
  const search = getByRole(document.body, "button", { name: "Search closed threads" });
  search.click();
  fireEvent.input(getByRole(document.body, "searchbox", { name: "Search closed threads" }), { target: { value: "firing" } });
  const menu = getByRole(document.body, "menu", { name: "Closed threads" });
  expect(getAllByRole(menu, "menuitem").map((item) => item.textContent)).toEqual([
    expect.stringContaining("Firing log"), expect.stringContaining("New thread"),
  ]);
});

it("closes and renames a tab before the server answers, and restores only the tab that failed", async () => {
  const saved = [{ ...first, order: 1, closed: false }, { ...openKiln, order: 2 }];
  const answers = new Map<string, (response: Response) => void>();
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => init?.method === "POST"
    ? new Promise<Response>((resolve) => { answers.set(path.split("/").slice(-2).join("/"), resolve); })
    : Promise.resolve(Response.json(saved)));
  dispose = render(() => {
    const [active, select] = createSignal<string | undefined>("glaze");
    return <DurableThreadTabs agentId="studio" threads={createDurableThreads(() => "studio", active, select)} />;
  }, document.body);
  const names = () => getAllByRole(document.body, "tab").map((tab) => tab.textContent?.trim());
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Matte glaze", "Kiln schedule"]));

  const close = getByRole(document.body, "button", { name: "Close Matte glaze" });
  close.focus();
  close.click();
  expect(names()).toEqual(["Main", "Kiln schedule"]);
  expect(document.activeElement).toBe(getByRole(document.body, "tab", { name: "Main", selected: true }));

  fireEvent.dblClick(getByRole(document.body, "tab", { name: "Kiln schedule" }));
  fireEvent.input(editor()!, { target: { value: "Firing log" } });
  fireEvent.keyDown(editor()!, { key: "Enter" });
  expect(names()).toEqual(["Main", "Firing log"]);

  await vi.waitFor(() => expect(answers.size).toBe(2));
  answers.get("glaze/close")!(new Response(null, { status: 503 }));
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Matte glaze", "Firing log"]));
  expect(getByRole(document.body, "alert").textContent).toBeTruthy();
  saved[1] = { ...saved[1]!, title: "Firing log" };
  answers.get("kiln/rename")!(Response.json(saved[1]));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(names()).toEqual(["Main", "Matte glaze", "Firing log"]);
});

it("leaves the next page alone when a close fails after its own page closed", async () => {
  let fail!: () => void;
  vi.stubGlobal("fetch", (_path: string, init?: RequestInit) => init?.method === "POST"
    ? new Promise<Response>((resolve) => { fail = () => resolve(new Response(null, { status: 409 })); })
    : Promise.resolve(Response.json([{ ...first, order: 1, closed: false }])));
  const select = vi.fn();
  let threads!: ReturnType<typeof createDurableThreads>;
  dispose = render(() => {
    const [active, setActive] = createSignal<string | undefined>("glaze");
    threads = createDurableThreads(() => "studio", active, (id) => { select(id); setActive(id); });
    return null;
  }, document.body);
  await vi.waitFor(() => expect(threads.openTabs()).toHaveLength(1));
  const closing = threads.close(threads.items()[0]!);
  await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
  expect(select.mock.calls).toEqual([[undefined]]);
  dispose();
  dispose = undefined;
  fail();
  await closing;
  expect(select).toHaveBeenCalledTimes(1);
});

it("reopens a thread only after its close has reached the server", async () => {
  let saved = [{ ...first, order: 1, closed: false }];
  const posts: string[] = [];
  let finishClose!: () => void;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(saved);
    const action = path.split("/").at(-1)!;
    posts.push(action);
    if (action === "close") await new Promise<void>((resolve) => { finishClose = resolve; });
    saved = [{ ...saved[0]!, closed: action === "close" }];
    return Response.json(saved[0]);
  });
  let threads!: ReturnType<typeof createDurableThreads>;
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    threads = createDurableThreads(() => "studio", active, select);
    return <DurableThreadTabs agentId="studio" threads={threads} />;
  }, document.body);
  await vi.waitFor(() => expect(threads.openTabs()).toHaveLength(1));
  void threads.close(threads.items()[0]!);
  const opened = threads.open("glaze");
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(posts).toEqual(["close"]);
  finishClose();
  await opened;
  expect(posts[0]).toBe("close");
  expect(posts).toHaveLength(2);
  expect(threads.openTabs().map(({ id }) => id)).toEqual(["glaze"]);
});

/** A page that shows the tabs of one agent. `reads` answers each list request. */
function renderCached(reads: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn((_path: string, init?: RequestInit) =>
    init?.method === "POST" ? Promise.resolve(Response.json({ ...second, title: "Cone six", closed: false })) : reads()));
  let threads!: ReturnType<typeof createDurableThreads>;
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    threads = createDurableThreads(() => "studio", active, select);
    return <DurableThreadTabs agentId="studio" threads={threads} />;
  }, document.body);
  return { threads, names: () => getAllByRole(document.body, "tab").map((tab) => tab.textContent?.trim()) };
}

it("shows a change to a known tab at once, and a late older list does not undo it", async () => {
  putCached(threadListKey("studio"), [{ ...second, closed: false }]);
  let answerOld!: (response: Response) => void;
  let count = 0;
  const { threads, names } = renderCached(() => ++count === 1
    ? new Promise<Response>((resolve) => { answerOld = resolve; })
    : new Promise<Response>(() => {}));
  expect(names()).toEqual(["Main", "Kiln schedule"]);
  await threads.rename(threads.items()[0]!, "Cone six");
  expect(names()).toEqual(["Main", "Cone six"]);
  answerOld(Response.json([{ ...second, closed: false }]));
  await new Promise((done) => setTimeout(done, 20));
  expect(names()).toEqual(["Main", "Cone six"]);
  expect(threads.settled()).toBe(false);
});

it.each([
  { status: 503, tabs: ["Main", "Kiln schedule"], error: "Could not load threads.", name: "keeps the known tabs when a read fails" },
  { status: 403, tabs: ["Main"], error: "Could not load threads.", name: "removes the known tabs when the gateway refuses the read" },
])("$name", async ({ status, tabs, error }) => {
  putCached(threadListKey("studio"), [{ ...second, closed: false }]);
  const { threads, names } = renderCached(async () => Response.json({ error: "No" }, { status }));
  expect(names()).toEqual(["Main", "Kiln schedule"]);
  await vi.waitFor(() => expect(threads.error()).toBe(error));
  expect(names()).toEqual(tabs);
  expect(threads.known()).toBe(false);

  // A later visit starts from what is left.
  dispose?.();
  document.body.replaceChildren();
  const next = renderCached(() => new Promise<Response>(() => {}));
  expect(next.names()).toEqual(tabs);
});

it("keeps a newer list when an older read is refused late", async () => {
  putCached(threadListKey("studio"), [{ ...second, closed: false }]);
  let refuse!: (response: Response) => void;
  let count = 0;
  const { threads, names } = renderCached(async () => ++count === 1
    ? new Promise<Response>((resolve) => { refuse = resolve; })
    : Response.json([{ ...second, title: "Cone six", closed: false }]));
  await vi.waitFor(() => expect(count).toBe(1));
  threads.refresh();
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Cone six"]));
  refuse(Response.json({ error: "No" }, { status: 403 }));
  await new Promise((done) => setTimeout(done, 20));

  dispose?.();
  document.body.replaceChildren();
  expect(renderCached(() => new Promise<Response>(() => {})).names()).toEqual(["Main", "Cone six"]);
});

it("does not keep an order that the gateway refused after the page closed", async () => {
  putCached(threadListKey("studio"), [
    { ...first, closed: false, order: 1 }, { ...second, closed: false, order: 2 },
  ]);
  let fail!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((_path: string, init?: RequestInit) => init?.method === "POST"
    ? new Promise<Response>((resolve) => { fail = resolve; })
    : new Promise<Response>(() => {})));
  const load = () => {
    let threads!: ReturnType<typeof createDurableThreads>;
    dispose = render(() => {
      const [active, select] = createSignal<string>();
      threads = createDurableThreads(() => "studio", active, select);
      return <DurableThreadTabs agentId="studio" threads={threads} />;
    }, document.body);
    return threads;
  };
  const names = () => getAllByRole(document.body, "tab").map((tab) => tab.textContent?.trim());
  const moved = load().move("kiln", 0);
  expect(names()).toEqual(["Main", "Kiln schedule", "Matte glaze"]);
  dispose?.();
  document.body.replaceChildren();
  fail(new Response(null, { status: 500 }));
  await moved;
  load();
  expect(names()).toEqual(["Main", "Matte glaze", "Kiln schedule"]);
});

it("keeps the answer of a newer read that is pending when an older one is refused", async () => {
  putCached(threadListKey("studio"), [{ ...second, closed: false }]);
  const answers: ((response: Response) => void)[] = [];
  const { threads, names } = renderCached(() => new Promise<Response>((resolve) => { answers.push(resolve); }));
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  threads.refresh();
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[0]!(Response.json({ error: "No" }, { status: 403 }));
  await new Promise((done) => setTimeout(done, 20));
  answers[1]!(Response.json([{ ...second, title: "Cone six", closed: false }]));
  await vi.waitFor(() => expect(names()).toEqual(["Main", "Cone six"]));

  dispose?.();
  document.body.replaceChildren();
  expect(renderCached(() => new Promise<Response>(() => {})).names()).toEqual(["Main", "Cone six"]);
});

it("puts the old order back when the save and the next read fail", async () => {
  putCached(threadListKey("studio"), [
    { ...first, closed: false, order: 1 }, { ...second, closed: false, order: 2 },
  ]);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
  let threads!: ReturnType<typeof createDurableThreads>;
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    threads = createDurableThreads(() => "studio", active, select);
    return <DurableThreadTabs agentId="studio" threads={threads} />;
  }, document.body);
  await threads.move("kiln", 0);
  await new Promise((done) => setTimeout(done, 20));
  expect(getAllByRole(document.body, "tab").map((tab) => tab.textContent?.trim())).toEqual(["Main", "Matte glaze", "Kiln schedule"]);
});

it("keeps a change that was saved after the page closed when an older read is refused", async () => {
  putCached(threadListKey("studio"), [{ ...second, closed: false }]);
  let refuse!: (response: Response) => void;
  let save!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((_path: string, init?: RequestInit) => new Promise<Response>((resolve) => {
    if (init?.method === "POST") save = resolve;
    else refuse = resolve;
  })));
  let threads!: ReturnType<typeof createDurableThreads>;
  dispose = render(() => {
    const [active, select] = createSignal<string>();
    threads = createDurableThreads(() => "studio", active, select);
    return <DurableThreadTabs agentId="studio" threads={threads} />;
  }, document.body);
  await vi.waitFor(() => expect(refuse).toBeDefined());
  const renamed = threads.rename(threads.items()[0]!, "Cone six");
  await vi.waitFor(() => expect(save).toBeDefined());
  dispose?.();
  document.body.replaceChildren();
  save(Response.json({ ...second, title: "Cone six", closed: false }));
  await renamed;
  refuse(Response.json({ error: "No" }, { status: 403 }));
  await new Promise((done) => setTimeout(done, 20));
  expect(renderCached(() => new Promise<Response>(() => {})).names()).toEqual(["Main", "Cone six"]);
});

it("reads the activity again after an agent thread closes and after it reopens", async () => {
  let thread = { ...first, closed: false };
  let reads = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/agents/studio/threads") return Response.json([thread]);
    if (path === "/api/me/agent-activity") { reads++; return Response.json({ agents: {}, threads: [] }); }
    thread = { ...thread, closed: path.endsWith("/close") };
    return Response.json(thread);
  }));
  const activity = startAgentActivity(() => {});
  dispose = render(() => {
    const threads = createDurableThreads(() => "studio", () => undefined, () => {});
    return <DurableThreadTabs agentId="studio" threads={threads} />;
  }, document.body);
  try {
    await vi.waitFor(() => expect(reads).toBe(1));
    (await vi.waitFor(() => getByRole(document.body, "button", { name: `Close ${thread.title}` }))).click();
    await vi.waitFor(() => expect(reads).toBe(2));
    getByRole(document.body, "button", { name: /^Threads/ }).click();
    (await vi.waitFor(() => getByRole(document.body, "menuitem", { name: new RegExp(thread.title) }))).click();
    await vi.waitFor(() => expect(reads).toBe(3));
  } finally {
    activity.stop();
  }
});
