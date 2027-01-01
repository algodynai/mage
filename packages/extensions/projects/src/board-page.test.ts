// @vitest-environment jsdom
import { getByRole, getByText, queryByRole, queryByText, within } from "@testing-library/dom";
import { afterEach, expect, it, vi } from "vitest";
import { boardPage } from "./board-page.js";
import type { BoardData } from "./board.js";

const now = "2026-12-01T10:00:00.000Z";
const initial: BoardData = { now, groups: [], triggers: [], rules: [], notes: "", changed: {}, editable: { rules: true, notes: true } };
const task: BoardData["groups"] = [{ id: "todo", count: 1, tasks: [{ title: "Check the invoice" }] }];
afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.classList.remove("phone");
  Reflect.deleteProperty(document, "execCommand");
  window.name = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
function page(data: Partial<BoardData> = {}, name = "") {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const send = vi.fn();
  const copy = vi.fn();
  const timers = new Map<number, () => void>();
  window.name = name;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal("fetch", fetch);
  vi.spyOn(window, "postMessage").mockImplementation(send);
  document.execCommand = copy.mockImplementation(() => {
    expect((document.activeElement as HTMLTextAreaElement).value).toBe("~/code/example");
    return true;
  });
  vi.stubGlobal("setInterval", (callback: () => void, ms: number) => {
    timers.set(ms, callback);
    return ms;
  });
  const html = new DOMParser().parseFromString(boardPage({ data: { ...initial, ...data }, token: "test-token" }), "text/html");
  const body = document.body;
  body.replaceChildren(...html.body.children);
  new Function(body.querySelector("script:not([type])")!.textContent!)();
  const button = (name: string, scope = body) => getByRole<HTMLButtonElement>(scope, "button", { name });
  const tab = (name: string) => getByRole<HTMLButtonElement>(body, "tab", { name });
  const file = (name: string) => getByRole<HTMLElement>(body, "region", { name });
  const box = (name: string) => getByRole<HTMLTextAreaElement>(body, "textbox", { name });
  async function poll(change: Partial<BoardData> | Response) {
    fetch.mockResolvedValueOnce(change instanceof Response ? change : Response.json({ ...initial, ...data, ...change }));
    timers.get(5000)!();
    await flush();
  }
  function type(box: HTMLTextAreaElement, value: string) {
    box.value = value;
    box.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function key(box: HTMLTextAreaElement, key: string, extra?: KeyboardEventInit) {
    box.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...extra }));
  }
  return { body, button, tab, file, box, poll, fetch, send, copy, type, key };
}

it("selects Board only for the first task unless the person uses Files or a tab", async () => {
  const p = page();
  expect(p.tab("Files").getAttribute("aria-selected")).toBe("true");
  await p.poll({ groups: task });
  expect(p.tab("Board").getAttribute("aria-selected")).toBe("true");
  expect(getByText(p.body, "Check the invoice")).toBeTruthy();
  p.tab("Files").click();
  await p.poll({ groups: [] });
  await p.poll({ groups: task });
  expect(p.tab("Files").getAttribute("aria-selected")).toBe("true");
});

it("does not switch to Board after a new visit if the first task was removed", async () => {
  const p = page({ hadTasks: true });
  expect(p.tab("Files").getAttribute("aria-selected")).toBe("true");
  await p.poll({ groups: task });
  expect(p.tab("Files").getAttribute("aria-selected")).toBe("true");
});

it("keeps Files selected after an editor opens, and preserves both drafts across tabs and polls", async () => {
  const p = page({ rules: ["First"], notes: "Goal: tests." });
  p.button("Edit", p.file("Rules")).click();
  const rules = p.box("Rules");
  expect(rules.selectionStart).toBe(5);
  expect(p.button("Save", p.file("Rules")).disabled).toBe(true);
  p.button("Edit", p.file("Notes")).click();
  const notes = p.box("Notes");
  await p.poll({ groups: task, notes: "Goal: more tests." });
  expect(p.tab("Files").getAttribute("aria-selected")).toBe("true");
  expect(notes.value).toBe("Goal: more tests.");
  p.type(rules, "First\nSecond");
  p.type(notes, "My notes");
  rules.focus();
  rules.setSelectionRange(2, 4, "backward");
  await p.poll({ groups: task, notes: "Goal: all tests." });
  expect(p.box("Rules")).toBe(rules);
  expect(p.box("Notes")).toBe(notes);
  expect(document.activeElement).toBe(rules);
  expect([rules.selectionStart, rules.selectionEnd, rules.selectionDirection]).toEqual([2, 4, "backward"]);
  expect(getByText(p.body, "Goal: all tests.")).toBeTruthy();
  expect(notes.value).toBe("My notes");
  p.tab("Board").click();
  p.tab("Files").click();
  expect(p.box("Rules").value).toBe("First\nSecond");
  expect(p.box("Notes").value).toBe("My notes");
  expect(p.send).toHaveBeenLastCalledWith({ type: "mage:project-dirty", dirty: true }, "*");
  p.key(notes, "Escape");
  expect(queryByText(p.body, "Discard changes?")).toBeNull();
  p.button("Use new version").click();
  expect(p.send).toHaveBeenLastCalledWith({ type: "mage:project-dirty", dirty: true }, "*");
  p.key(rules, "Escape", { isComposing: true });
  expect(queryByText(p.body, "Discard changes?")).toBeNull();
  p.key(rules, "Escape");
  expect(document.activeElement).toBe(p.button("Keep editing"));
  p.button("Keep editing").click();
  expect(document.activeElement).toBe(rules);
  p.button("Cancel").click();
  p.button("Discard").click();
  expect(document.activeElement).toBe(p.button("Edit", p.file("Rules")));
  expect(p.send).toHaveBeenLastCalledWith({ type: "mage:project-dirty", dirty: false }, "*");
});

it("keeps a failed draft, checks limits without cutting text, and saves against the version the person sees", async () => {
  const p = page({ rules: ["First"] });
  p.button("Edit").click();
  const rules = p.box("Rules");
  p.type(rules, "First\n\n" + "x".repeat(540));
  expect(getByText(p.body, "Rule 3 is 40 characters too long. The limit is 500.")).toBeTruthy();
  expect(p.button("Save").disabled).toBe(true);
  expect(rules.value).toHaveLength(547);
  p.type(rules, "First\nMy rule");
  p.key(rules, "Enter", { metaKey: true, isComposing: true });
  expect(p.fetch).not.toHaveBeenCalled();
  p.fetch.mockRejectedValueOnce(new Error("request timed out"));
  p.key(rules, "Enter", { metaKey: true });
  expect(getByText(p.body, "Saving…")).toBeTruthy();
  expect(rules.readOnly).toBe(true);
  await flush();
  expect(getByText(p.body, "Not saved. Your text is still here. Try again.")).toBeTruthy();
  expect(rules.value).toBe("First\nMy rule");
  expect(rules.readOnly).toBe(false);
  p.fetch.mockResolvedValueOnce(Response.json({ text: "First\nLead rule", editable: true, now }, { status: 409 }));
  p.button("Save").click();
  await flush();
  expect(getByText(p.body, "This file changed while you edited. New version:")).toBeTruthy();
  expect(getByText(p.body, "Lead rule")).toBeTruthy();
  const attempts = p.fetch.mock.calls.length;
  p.key(rules, "Enter", { metaKey: true });
  p.key(rules, "Enter", { ctrlKey: true });
  expect(p.fetch).toHaveBeenCalledTimes(attempts);
  p.fetch.mockResolvedValueOnce(Response.json({ text: "First\nMy rule", editable: true, now }));
  p.button("Save mine").click();
  await flush();
  const writes = p.fetch.mock.calls.filter(([url]) => url.endsWith("/save"));
  expect(JSON.parse(String(writes.at(-1)?.[1].body))).toEqual({ token: "test-token", file: "rules", start: "First\nLead rule", text: "First\nMy rule" });
  expect(getByText(p.body, "My rule")).toBeTruthy();
  expect(getByText(p.body, "Just now")).toBeTruthy();
  expect(document.activeElement).toBe(p.button("Edit"));
});

it("shows the notes count, suppresses equal conflicts, and keeps text when the session ends", async () => {
  const p = page();
  p.button("Add", p.file("Notes")).click();
  const notes = p.box("Notes");
  p.type(notes, "x".repeat(7612));
  expect(getByText(p.body, "7,612 of 8,000 characters")).toBeTruthy();
  p.type(notes, "x".repeat(8214));
  expect(getByText(p.body, "8,214 of 8,000 characters. Make it 214 shorter.")).toBeTruthy();
  p.type(notes, "Same text");
  await p.poll({ notes: "Same text" });
  expect(queryByText(p.body, /This file changed/)).toBeNull();
  expect(p.button("Save").disabled).toBe(true);
  p.type(notes, "Keep my text");
  p.fetch.mockResolvedValueOnce(Response.json({}, { status: 401 }));
  p.button("Save").click();
  await flush();
  expect(getByText(p.body, "Not saved. Copy your text, then reload the page.")).toBeTruthy();
  expect(p.button("Save").disabled).toBe(true);
  expect(notes.value).toBe("Keep my text");
});

it.each(["saved", "failed", "read only"])("does not take focus from chat when the editor action is %s", async (result) => {
  const p = page({ notes: "Before" });
  p.button("Edit").click();
  const notes = p.box("Notes");
  let respond!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { respond = resolve; });
  if (result !== "read only") {
    p.type(notes, "After");
    p.fetch.mockReturnValueOnce(response);
    p.button("Save").click();
  }
  notes.blur();
  vi.mocked(document.hasFocus).mockReturnValue(false);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  if (result === "read only") await p.poll({ editable: { rules: true, notes: false } });
  else {
    respond(result === "saved" ? Response.json({ text: "After", editable: true, now }) : Response.json({}, { status: 500 }));
    await flush();
  }
  expect(focus).not.toHaveBeenCalled();
});

it("keeps the draft and explains why a line cannot be saved", async () => {
  const p = page({ rules: ["Before"] });
  p.button("Edit").click();
  const rules = p.box("Rules");
  p.type(rules, "Test the /login page");
  p.fetch.mockResolvedValueOnce(Response.json({}, { status: 422 }));
  p.button("Save").click();
  await flush();
  expect(getByText(p.body, "Not saved. A line looks like a folder on the server. Change it and save again.")).toBeTruthy();
  expect(p.box("Rules").value).toBe("Test the /login page");
  expect(p.button("Save").disabled).toBe(false);
});

it("keeps both files and the draft without a conflict when the project is no longer available", async () => {
  const p = page({ rules: ["Before"], notes: "Goal: tests." });
  p.button("Edit", p.file("Rules")).click();
  p.type(p.box("Rules"), "Draft");
  await p.poll({ rules: ["Lead rule"] });
  expect(getByText(p.body, /This file changed/)).toBeTruthy();
  await p.poll(Response.json({}, { status: 404 }));
  expect(getByText(p.body, "This project is not available.")).toBeTruthy();
  expect(queryByText(p.body, /This file changed/)).toBeNull();
  expect(p.box("Rules").value).toBe("Draft");
  expect(p.box("Rules").readOnly).toBe(true);
  expect(p.button("Save").disabled).toBe(true);
  expect(getByText(p.file("Notes"), "Goal: tests.")).toBeTruthy();
  expect(queryByRole(p.file("Notes"), "button", { name: "Edit" })).toBeNull();
  p.button("Cancel").click();
  p.button("Discard").click();
  expect(getByText(p.file("Rules"), "Lead rule")).toBeTruthy();
  expect(queryByRole(p.file("Rules"), "button", { name: "Edit" })).toBeNull();
});

it("tells the person to reload when the linked view expires on save", async () => {
  const p = page({ notes: "Before" });
  p.button("Edit").click();
  p.type(p.box("Notes"), "Draft");
  p.fetch.mockResolvedValueOnce(Response.json({}, { status: 410 }));
  p.button("Save").click();
  await flush();
  expect(getByText(p.body, "Not saved. Copy your text, then reload the page.")).toBeTruthy();
  expect(p.button("Save").disabled).toBe(true);
  expect(p.box("Notes").value).toBe("Draft");
});

it.each(["Draft", " Before "])("clears the save error when a read confirms the draft %j", async (draft) => {
  const p = page({ rules: ["Before"] });
  p.button("Edit").click();
  p.type(p.box("Rules"), draft);
  p.fetch.mockRejectedValueOnce(new Error("request timed out"));
  p.button("Save").click();
  await flush();
  expect(getByText(p.body, /Not saved/)).toBeTruthy();
  await p.poll({ rules: [draft.trim()] });
  expect(queryByText(p.body, /Not saved/)).toBeNull();
  expect(p.box("Rules").value).toBe(draft);
  if (draft === "Draft") {
    expect(p.button("Save").disabled).toBe(true);
    expect(p.send).toHaveBeenLastCalledWith({ type: "mage:project-dirty", dirty: false }, "*");
  }
});

it("keeps the folder above both tabs and copies the path without the linked gateway name", async () => {
  const name = "Mac-<Studio>";
  const p = page({ groups: task, folder: { name: "example", path: "~/code/example" } }, "phone");
  window.dispatchEvent(new MessageEvent("message", { source: window.parent, data: { type: "mage:project-gateway", name } }));
  expect(p.tab("Board").getAttribute("aria-selected")).toBe("true");
  const folder = getByText(p.body, name + " ·");
  expect(folder.parentElement?.title).toBe(name + " · ~/code/example");
  expect(p.body.querySelector("studio")).toBeNull();
  p.tab("Files").click();
  p.button("Copy folder path").click();
  expect(p.copy).toHaveBeenCalledWith("copy");
  expect(p.button("Copied")).toBeTruthy();
  within(p.file("Rules")).getByRole<HTMLButtonElement>("button", { name: "ask the lead agent" }).click();
  expect(p.send).toHaveBeenLastCalledWith({ type: "mage:ask-lead" }, "*");
  await p.poll({ folder: undefined, editable: { rules: false, notes: false } });
  expect(queryByRole(p.body, "button", { name: /copy|copied/i })).toBeNull();
  expect(queryByRole(p.body, "button", { name: "Add" })).toBeNull();
  expect(getByText(p.body, "No rules yet.")).toBeTruthy();
});
