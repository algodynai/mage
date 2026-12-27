import { BrowserWindow, Menu, type MenuItemConstructorOptions, type WebContents } from "electron";

/**
 * Electron shows no right-click menu unless the app builds one.
 * The items use `click`, not `role`: macOS ignores `enabled` on a role item.
 */
export function attachContextMenu(contents: WebContents): void {
  contents.on("context-menu", (_event, { isEditable, selectionText, editFlags }) => {
    const copy: MenuItemConstructorOptions = { label: "Copy", enabled: editFlags.canCopy, click: () => contents.copy() };
    let items: MenuItemConstructorOptions[];
    if (isEditable) {
      items = [
        { label: "Cut", enabled: editFlags.canCut, click: () => contents.cut() },
        copy,
        { label: "Paste", enabled: editFlags.canPaste, click: () => contents.paste() },
        { type: "separator" },
        { label: "Select All", enabled: editFlags.canSelectAll, click: () => contents.selectAll() },
      ];
    } else if (selectionText.trim() && editFlags.canCopy) {
      // `canCopy` alone is also true on a button while text is selected elsewhere.
      items = [copy];
    } else {
      return;
    }
    // No `frame` option: with it, macOS adds Writing Tools, AutoFill and Services.
    Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined });
  });
}
