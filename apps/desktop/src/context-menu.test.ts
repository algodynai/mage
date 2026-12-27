import { EventEmitter } from "node:events";
import type { MenuItemConstructorOptions, WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachContextMenu } from "./context-menu.js";

const electron = vi.hoisted(() => ({ popup: vi.fn(), build: vi.fn(), window: {} }));
vi.mock("electron", () => ({
  Menu: { buildFromTemplate: electron.build },
  BrowserWindow: { fromWebContents: () => electron.window },
}));

beforeEach(() => {
  vi.clearAllMocks();
  electron.build.mockReturnValue({ popup: electron.popup });
});

function fakeContents() {
  const contents = Object.assign(new EventEmitter(), { cut: vi.fn(), copy: vi.fn(), paste: vi.fn(), selectAll: vi.fn() });
  attachContextMenu(contents as unknown as WebContents);
  return contents;
}

const allFlags = { canCut: true, canCopy: true, canPaste: true, canSelectAll: true };
const noFlags = { canCut: false, canCopy: false, canPaste: false, canSelectAll: false };

function rightClick(params: { isEditable: boolean; selectionText: string; editFlags: typeof allFlags }, contents = fakeContents()) {
  contents.emit("context-menu", {}, params);
  return electron.build.mock.calls[0]?.[0] as MenuItemConstructorOptions[] | undefined;
}

const shown = (menu: MenuItemConstructorOptions[] | undefined) =>
  menu?.map((item) => item.type === "separator" ? "---" : `${item.label}${item.enabled === false ? " (grey)" : ""}`);

describe("attachContextMenu", () => {
  it("offers Cut, Copy, Paste and Select All in a text field", () => {
    expect(shown(rightClick({ isEditable: true, selectionText: "blue heron", editFlags: allFlags })))
      .toEqual(["Cut", "Copy", "Paste", "---", "Select All"]);
    expect(electron.popup.mock.calls).toEqual([[{ window: electron.window }]]);
  });

  it("greys the field items that do not apply", () => {
    expect(shown(rightClick({ isEditable: true, selectionText: "", editFlags: noFlags })))
      .toEqual(["Cut (grey)", "Copy (grey)", "Paste (grey)", "---", "Select All (grey)"]);
  });

  it("enables each field item from its own flag", () => {
    expect(shown(rightClick({ isEditable: true, selectionText: "blue heron", editFlags: { canCut: true, canCopy: false, canPaste: true, canSelectAll: false } })))
      .toEqual(["Cut", "Copy (grey)", "Paste", "---", "Select All (grey)"]);
  });

  it("greys Cut and Copy for a selected password", () => {
    expect(shown(rightClick({ isEditable: true, selectionText: "••••••", editFlags: { ...noFlags, canPaste: true, canSelectAll: true } })))
      .toEqual(["Cut (grey)", "Copy (grey)", "Paste", "---", "Select All"]);
  });

  it("offers only Copy on selected read-only text", () => {
    expect(shown(rightClick({ isEditable: false, selectionText: "blue heron", editFlags: { ...noFlags, canCopy: true } })))
      .toEqual(["Copy"]);
  });

  it.each([
    ["nothing is selected", "", noFlags],
    ["the selection is elsewhere", "", { ...noFlags, canCopy: true }],
    ["the selection is blank", " \n", { ...noFlags, canCopy: true }],
    ["the page does not allow a copy", "blue heron", noFlags],
  ])("shows no menu outside a field when %s", (_case, selectionText, editFlags) => {
    expect(rightClick({ isEditable: false, selectionText, editFlags })).toBeUndefined();
    expect(electron.popup).not.toHaveBeenCalled();
  });

  it.each([["Cut", "cut"], ["Copy", "copy"], ["Paste", "paste"], ["Select All", "selectAll"]] as const)(
    "%s acts on the web contents that got the right-click",
    (label, method) => {
      const contents = fakeContents();
      const other = fakeContents();
      const menu = rightClick({ isEditable: true, selectionText: "blue heron", editFlags: allFlags }, contents)!;
      menu.find((item) => item.label === label)!.click!({} as never, undefined, {} as never);
      expect(contents[method]).toHaveBeenCalledTimes(1);
      expect(other[method]).not.toHaveBeenCalled();
    },
  );
});
