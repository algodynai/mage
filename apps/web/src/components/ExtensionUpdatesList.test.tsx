// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, getByRole, queryByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import type { ReleaseCatalogRow } from "@mage/shared";
import { apiFetch } from "../api/core";
import { loadCapabilities, resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { resetDesktopUpdateForTests, setNavRailMounted, updateState } from "../lib/desktop-update";
import { releaseCatalogChanged } from "../api/release-catalog";
import { ExtensionUpdatesList } from "./ExtensionUpdatesList";
import { BUSY_RETRY_MS, MAX_BUSY_RETRIES, resetExtensionUpdatesForTests } from "../lib/extension-updates";
import { setToastBottomForTests } from "../lib/toast";

vi.mock("../api/core", () => ({ apiFetch: vi.fn() }));
const request = vi.mocked(apiFetch);

const makeRow = (id: string, name: string, version: string, installedVersion: string, sha256: string, extra: Partial<ReleaseCatalogRow> = {}): ReleaseCatalogRow => ({
  id, name, version, installedVersion, sha256, state: "update", usedByAgents: 1, ...extra,
});

const mcp = (extra: Partial<ReleaseCatalogRow> = {}) => makeRow("mcp", "MCP", "0.3.3", "0.3.2", "a".repeat(64), extra);
const claude = (extra: Partial<ReleaseCatalogRow> = {}) => makeRow("claude-code", "Claude Code", "0.1.11", "0.1.10", "b".repeat(64), extra);
const exa = (extra: Partial<ReleaseCatalogRow> = {}) => makeRow("exa", "Exa", "0.1.3", "0.1.2", "c".repeat(64), extra);

const catalogResponse = (entries: ReleaseCatalogRow[]) =>
  Response.json({ source: "fixture", fetchedAt: "2026-12-23T00:00:00.000Z", stale: false, entries });

let dispose: (() => void) | undefined;
let dismissedStore: Record<string, string> = {};
let setDismissedMock: ReturnType<typeof vi.fn>;

function installDesktopPreload(initial: Record<string, string> = {}) {
  dismissedStore = { ...initial };
  setDismissedMock = vi.fn(async (next: Record<string, string>) => {
    dismissedStore = { ...next };
    return { ...dismissedStore };
  });
  document.documentElement.setAttribute("data-mage-desktop", "1");
  Object.defineProperty(window, "mageDesktopExtensionUpdates", {
    value: {
      getDismissed: vi.fn(async () => ({ ...dismissedStore })),
      setDismissed: setDismissedMock,
    },
    configurable: true,
  });
}

function clearDesktopPreload() {
  document.documentElement.removeAttribute("data-mage-desktop");
  Reflect.deleteProperty(window, "mageDesktopExtensionUpdates");
}

function setMatchMedia(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation(() => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

beforeEach(() => {
  vi.useRealTimers();
  request.mockReset();
  resetCapabilitiesForTests();
  resetDesktopUpdateForTests();
  resetExtensionUpdatesForTests();
  setToastBottomForTests(0);
  setMatchMedia(false);
  installDesktopPreload();
  setCapabilitiesForTests({ multiUser: false });
  window.history.replaceState({}, "", "/");
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  clearDesktopPreload();
  vi.useRealTimers();
});

it("shows 3 updates with Update all, hides Update all for 1, and folds 7 rows to 3 plus Show 4 more", async () => {
  request.mockResolvedValueOnce(catalogResponse([mcp(), claude(), exa()]));
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  expect(within(card).getByRole("heading", { name: "3 extension updates" })).toBeTruthy();
  expect(within(card).getByRole("button", { name: "Update all" })).toBeTruthy();
  expect(within(card).getByRole("button", { name: "Update MCP" })).toBeTruthy();
  dispose();
  document.body.replaceChildren();

  resetExtensionUpdatesForTests();
  request.mockResolvedValueOnce(catalogResponse([mcp()]));
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const one = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  expect(within(one).getByRole("heading", { name: "1 extension update" })).toBeTruthy();
  expect(within(one).queryByRole("button", { name: "Update all" })).toBeNull();
  dispose();
  document.body.replaceChildren();

  resetExtensionUpdatesForTests();
  const seven = [
    mcp(), claude(), exa(),
    makeRow("e4", "Four", "1.0.1", "1.0.0", "4".repeat(64)),
    makeRow("e5", "Five", "1.0.1", "1.0.0", "5".repeat(64)),
    makeRow("e6", "Six", "1.0.1", "1.0.0", "6".repeat(64)),
    makeRow("e7", "Seven", "1.0.1", "1.0.0", "7".repeat(64)),
  ];
  request.mockResolvedValueOnce(catalogResponse(seven));
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const list = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  expect(within(list).getAllByRole("listitem")).toHaveLength(3);
  fireEvent.click(within(list).getByRole("button", { name: "Show 4 more" }));
  expect(within(list).getAllByRole("listitem")).toHaveLength(7);
});

it("runs Update all one by one and finishes the others when one fails", async () => {
  const order: string[] = [];
  let releaseClaude!: () => void;
  const claudeGate = new Promise<void>((r) => { releaseClaude = r; });

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([mcp(), claude(), exa()]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      order.push("mcp");
      return Response.json({ error: "Digest mismatch.", code: "download" }, { status: 409 });
    }
    if (url === "/api/admin/extension-catalog/claude-code/install" && init?.method === "POST") {
      order.push("claude-code");
      await claudeGate;
      return Response.json({ ...claude(), state: "installed", installedVersion: "0.1.11" });
    }
    if (url === "/api/admin/extension-catalog/exa/install" && init?.method === "POST") {
      order.push("exa");
      return Response.json({ ...exa(), state: "installed", installedVersion: "0.1.3" });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update all" }));

  await vi.waitFor(() => {
    expect(within(card).getByRole("alert").textContent).toBe("Couldn't download it. 0.3.2 still works.");
    expect(within(card).getByText("Updating…")).toBeTruthy();
    expect(within(card).getByText("Next")).toBeTruthy();
  });
  expect(order).toEqual(["mcp", "claude-code"]);

  releaseClaude();
  await vi.waitFor(() => {
    expect(within(card).getAllByText("Updated")).toHaveLength(2);
    expect(within(card).getByRole("heading", { name: "1 extension update" })).toBeTruthy();
  });
  expect(order).toEqual(["mcp", "claude-code", "exa"]);
});

it("waits when in_use, continues other rows, polls until free, and honors Update now", async () => {
  vi.useFakeTimers();
  let mcpBusy = true;
  const calls: string[] = [];

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([
        mcp(mcpBusy ? { inUseBy: [{ id: "pif", name: "Pif" }] } : {}),
        claude(),
      ]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      calls.push("mcp");
      if (mcpBusy) {
        return Response.json({ error: "in use", code: "in_use", inUseBy: [{ id: "pif", name: "Pif" }] }, { status: 409 });
      }
      return Response.json({ ...mcp(), state: "installed", installedVersion: "0.3.3" });
    }
    if (url === "/api/admin/extension-catalog/mcp/install?now=1" && init?.method === "POST") {
      calls.push("mcp?now=1");
      return Response.json({ ...mcp(), state: "installed", installedVersion: "0.3.3" });
    }
    if (url === "/api/admin/extension-catalog/claude-code/install" && init?.method === "POST") {
      calls.push("claude-code");
      return Response.json({ ...claude(), state: "installed", installedVersion: "0.1.11" });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update all" }));

  await vi.waitFor(() => {
    expect(within(card).getByText("Updates when Pif finishes.")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Update now MCP" })).toBeTruthy();
    expect(within(card).getByText("Updated")).toBeTruthy();
  });
  expect(calls).toEqual(["mcp", "claude-code"]);

  // Clicking Update now sends ?now=1 and finishes immediately.
  fireEvent.click(within(card).getByRole("button", { name: "Update now MCP" }));
  await vi.waitFor(() => {
    expect(within(card).getByRole("heading", { name: "Extensions updated" })).toBeTruthy();
  });
  expect(calls).toEqual(["mcp", "claude-code", "mcp?now=1"]);
  mcpBusy = false;

  // Auto-closes 4 s after last success, pauses while hovered or focused.
  fireEvent.pointerEnter(card);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeTruthy();
  fireEvent.pointerLeave(card);
  fireEvent.focusIn(card);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeTruthy();
  fireEvent.focusOut(card);
  await vi.advanceTimersByTimeAsync(4_200);
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();
});

it("polls while waiting and automatically resumes once inUseBy clears", async () => {
  vi.useFakeTimers();
  let mcpBusy = true;
  const calls: string[] = [];

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([mcp(mcpBusy ? { inUseBy: [{ id: "pif", name: "Pif" }] } : {})]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      calls.push(mcpBusy ? "mcp-blocked" : "mcp-ok");
      if (mcpBusy) {
        return Response.json({ error: "in use", code: "in_use", inUseBy: [{ id: "pif", name: "Pif" }] }, { status: 409 });
      }
      return Response.json({ ...mcp(), state: "installed", installedVersion: "0.3.3" });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update MCP" }));
  await vi.waitFor(() => expect(within(card).getByText("Updates when Pif finishes.")).toBeTruthy());

  mcpBusy = false;
  await vi.advanceTimersByTimeAsync(3_200);
  await vi.waitFor(() => expect(within(card).getByRole("heading", { name: "Extension updated" })).toBeTruthy());
  expect(calls).toEqual(["mcp-blocked", "mcp-ok"]);
});

it("hides in a narrow window while the Mage update card is visible", async () => {
  setMatchMedia(true);
  setNavRailMounted(true);
  Object.defineProperty(window, "mageDesktopUpdate", {
    configurable: true,
    value: {
      getState: async () => ({ current: "0.31.1", version: "0.31.2", phase: "available", card: true }),
      subscribe: () => () => {},
      check: async () => null, update: async () => null, cancel: async () => null, later: async () => null,
      openCard: async () => null, restartNow: async () => null, moveToApplications: async () => null,
      close: async () => null, markArrivalPlayed: async () => null, openReleaseNotes: async () => null,
      takeDrafts: async () => ({}), onCaptureRequest: () => () => {},
    },
  });
  const { initDesktopUpdate } = await import("../lib/desktop-update");
  initDesktopUpdate();
  await vi.waitFor(() => expect(updateState()?.card).toBe(true));

  request.mockResolvedValueOnce(catalogResponse([mcp()]));
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  await new Promise((r) => setTimeout(r, 40));
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();
  Reflect.deleteProperty(window, "mageDesktopUpdate");
});

it("persists dismissals through preload without localStorage, reopens on newer sha256 or failure after dismiss", async () => {
  let releaseInstall!: () => void;
  const installGate = new Promise<void>((r) => { releaseInstall = r; });
  const localStorageSpy = vi.spyOn(Storage.prototype, "setItem");

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([mcp()]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      await installGate;
      return Response.json({ error: "boom", code: "start" }, { status: 409 });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update MCP" }));
  await vi.waitFor(() => expect(within(card).getByText("Updating…")).toBeTruthy());

  // Dismiss while running: saves sha256 through preload, hides list, does NOT cancel update.
  fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
  await vi.waitFor(() => expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull());
  expect(setDismissedMock).toHaveBeenCalledWith({ mcp: "a".repeat(64) });
  expect(localStorageSpy).not.toHaveBeenCalled();

  // When the running update fails, the list comes back with that failed row.
  releaseInstall();
  const returned = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  expect(within(returned).getByRole("alert").textContent).toBe("0.3.3 didn't start. You're back on 0.3.2.");

  // A newer sha256 brings the extension back on a fresh start even when older sha256 was dismissed.
  dispose();
  document.body.replaceChildren();
  resetExtensionUpdatesForTests();
  installDesktopPreload({ mcp: "a".repeat(64) });
  request.mockResolvedValueOnce(catalogResponse([mcp({ version: "0.3.4", sha256: "d".repeat(64) })]));
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const newer = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  expect(within(newer).getByText("0.3.4")).toBeTruthy();
  localStorageSpy.mockRestore();
});

it("stays hidden in browser, on /login, /setup, failed capabilities, and non-superadmin multi-user", async () => {
  request.mockResolvedValue(catalogResponse([mcp()]));

  clearDesktopPreload();
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  await new Promise((r) => setTimeout(r, 30));
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();
  expect(request).not.toHaveBeenCalled();
  dispose();

  installDesktopPreload();
  for (const path of ["/login", "/setup"]) {
    resetExtensionUpdatesForTests();
    window.history.replaceState({}, "", path);
    dispose = render(() => <ExtensionUpdatesList />, document.body);
    await new Promise((r) => setTimeout(r, 30));
    expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();
    dispose();
  }

  window.history.replaceState({}, "", "/");
  resetExtensionUpdatesForTests();
  setCapabilitiesForTests({ multiUser: true, user: { id: "u1", role: "user" } });
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  await new Promise((r) => setTimeout(r, 30));
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();
  expect(request).not.toHaveBeenCalled();
  dispose();

  // Failed capabilities read grants no right.
  resetExtensionUpdatesForTests();
  resetCapabilitiesForTests();
  const origFetch = globalThis.fetch;
  globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error("offline"));
  try {
    await loadCapabilities().catch(() => undefined);
  } finally {
    globalThis.fetch = origFetch;
  }
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  await new Promise((r) => setTimeout(r, 30));
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("moves down for a tall toast and leaves at 96px for a short toast", async () => {
  request.mockResolvedValueOnce(catalogResponse([mcp()]));
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  expect(card.style.top).toBe("");

  setToastBottomForTests(64);
  await vi.waitFor(() => expect(card.style.top).toBe(""));

  setToastBottomForTests(120);
  await vi.waitFor(() => expect(card.style.top).toBe("132px"));
});

it("re-checks catalog on local releaseCatalogChanged so an update from Settings leaves the list", async () => {
  let installed = false;
  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([installed ? { ...mcp(), state: "installed", installedVersion: "0.3.3" } : mcp()]);
    }
    throw new Error(`Unexpected ${url}`);
  });
  dispose = render(() => <ExtensionUpdatesList />, document.body);
  await vi.waitFor(() => expect(getByRole(document.body, "status", { name: "Extension updates" })).toBeTruthy());

  installed = true;
  window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: null }));
  await vi.waitFor(() => expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull());
});

it("shows off and generic failure copy, 3 waiting agents, and keeps a failed row across catalog refresh", async () => {
  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([mcp(), claude(), exa()]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      return Response.json({ error: "off", code: "off" }, { status: 409 });
    }
    if (url === "/api/admin/extension-catalog/claude-code/install" && init?.method === "POST") {
      return Response.json({ error: "unexpected" }, { status: 500 });
    }
    if (url === "/api/admin/extension-catalog/exa/install" && init?.method === "POST") {
      return Response.json({
        error: "in use",
        code: "in_use",
        inUseBy: [{ id: "a1", name: "Pif" }, { id: "a2", name: "Ray" }, { id: "a3", name: "Lode" }],
      }, { status: 409 });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update all" }));

  await vi.waitFor(() => {
    expect(within(card).getByText("MCP is off. The update failed.")).toBeTruthy();
    expect(within(card).getByText("The update failed. 0.1.10 still works.")).toBeTruthy();
    expect(within(card).getByText("Updates when 3 agents finish.")).toBeTruthy();
  });

  // Even if the catalog later reports mcp as available/installed, the failed row stays until retry or ×.
  request.mockResolvedValueOnce(catalogResponse([{ ...mcp(), state: "available" }, claude(), exa()]));
  window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: null }));
  await new Promise((r) => setTimeout(r, 30));
  expect(within(card).getByText("MCP is off. The update failed.")).toBeTruthy();
});

it("retries on busy and reconciles a lost response against the catalog sha256", async () => {
  vi.useFakeTimers();
  let mcpAttempts = 0;
  let claudeInstalled = false;

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([
        mcp(),
        claudeInstalled ? { ...claude(), state: "installed", installedVersion: "0.1.11" } : claude(),
      ]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      mcpAttempts++;
      if (mcpAttempts === 1) return Response.json({ error: "busy", code: "busy" }, { status: 409 });
      return Response.json({ ...mcp(), state: "installed", installedVersion: "0.3.3" });
    }
    if (url === "/api/admin/extension-catalog/claude-code/install" && init?.method === "POST") {
      claudeInstalled = true;
      throw new TypeError("Failed to fetch");
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update all" }));

  await vi.waitFor(() => expect(within(card).getByText("Next")).toBeTruthy());
  await vi.advanceTimersByTimeAsync(1_100);
  await vi.waitFor(() => expect(within(card).getByRole("heading", { name: "Extensions updated" })).toBeTruthy());
  expect(mcpAttempts).toBe(2);
});

it("keeps keyboard focus on Update now across wait polls when inUseBy is unchanged", async () => {
  vi.useFakeTimers();
  let catalogReads = 0;

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      catalogReads++;
      return catalogResponse([mcp({ inUseBy: [{ id: "pif", name: "Pif" }] })]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      return Response.json({ error: "in use", code: "in_use", inUseBy: [{ id: "pif", name: "Pif" }] }, { status: 409 });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update MCP" }));
  const updateNow = await vi.waitFor(() => within(card).getByRole("button", { name: "Update now MCP" }));
  updateNow.focus();
  expect(document.activeElement).toBe(updateNow);

  const readsBeforePoll = catalogReads;
  await vi.advanceTimersByTimeAsync(3_500);
  await vi.waitFor(() => expect(catalogReads).toBeGreaterThan(readsBeforePoll));
  expect(updateNow.isConnected).toBe(true);
  expect(document.activeElement).toBe(updateNow);
});

it("shows a newer version after dismissing a running update that succeeds", async () => {
  let releaseInstall!: () => void;
  const installGate = new Promise<void>((r) => { releaseInstall = r; });
  let catalogVersion: "old" | "new" = "old";

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([
        catalogVersion === "new"
          ? mcp({ version: "0.3.4", installedVersion: "0.3.3", sha256: "d".repeat(64) })
          : mcp(),
      ]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      await installGate;
      return Response.json({ ...mcp(), state: "installed", installedVersion: "0.3.3" });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update MCP" }));
  await vi.waitFor(() => expect(within(card).getByText("Updating…")).toBeTruthy());

  // Dismiss while running, then let the install succeed.
  fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
  await vi.waitFor(() => expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull());
  releaseInstall();
  await new Promise((r) => setTimeout(r, 30));
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();

  // Same extension ID returns with a stale old sha256: stays hidden.
  window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: null }));
  await new Promise((r) => setTimeout(r, 30));
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();

  // Same extension ID returns with a newer sha256: list must reappear with only that version.
  catalogVersion = "new";
  window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: null }));
  const reopened = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  expect(within(reopened).getByText("0.3.4")).toBeTruthy();
  expect(within(reopened).getByRole("button", { name: "Update MCP" })).toBeTruthy();
});

it("keeps a card dismissed if dismissed while a lost-response catalog check is in flight", async () => {
  let releaseCheck!: () => void;
  const checkGate = new Promise<void>((r) => { releaseCheck = r; });
  let catalogReads = 0;

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      catalogReads++;
      if (catalogReads === 1) return catalogResponse([mcp()]);
      await checkGate;
      return catalogResponse([{ ...mcp(), state: "installed", installedVersion: "0.3.3" }]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      throw new TypeError("Failed to fetch");
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update MCP" }));
  await vi.waitFor(() => expect(catalogReads).toBe(2));

  // Dismiss while the lost-response reconciliation GET is still in flight.
  fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
  await vi.waitFor(() => expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull());
  releaseCheck();
  await new Promise((r) => setTimeout(r, 40));
  expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull();
});

it("transitions a visible updated row back to available when a newer sha256 arrives", async () => {
  let version: "old" | "new" = "old";
  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([
        version === "new"
          ? mcp({ version: "0.3.5", installedVersion: "0.3.3", sha256: "e".repeat(64) })
          : mcp(),
      ]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      return Response.json({ ...mcp(), state: "installed", installedVersion: "0.3.3" });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const visible = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(visible).getByRole("button", { name: "Update MCP" }));
  await vi.waitFor(() => expect(within(visible).getByRole("heading", { name: "Extension updated" })).toBeTruthy());

  version = "new";
  window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: null }));
  await vi.waitFor(() => {
    expect(within(visible).getByRole("heading", { name: "1 extension update" })).toBeTruthy();
    expect(within(visible).getByText("0.3.5")).toBeTruthy();
    expect(within(visible).getByRole("button", { name: "Update MCP" })).toBeTruthy();
  });
});

it("retries a busy head of queue, then fails it, undismisses it and drops the dismissed row behind it", async () => {
  vi.useFakeTimers();
  const posts: string[] = [];

  request.mockImplementation(async (url, init) => {
    if (url === "/api/admin/extension-catalog" && init?.method === "GET") {
      return catalogResponse([mcp(), claude()]);
    }
    if (url === "/api/admin/extension-catalog/mcp/install" && init?.method === "POST") {
      posts.push("mcp");
      return Response.json({ error: "busy", code: "busy" }, { status: 409 });
    }
    if (url === "/api/admin/extension-catalog/claude-code/install" && init?.method === "POST") {
      posts.push("claude-code");
      return Response.json({ ...claude(), state: "installed", installedVersion: "0.1.11" });
    }
    throw new Error(`Unexpected ${url}`);
  });

  dispose = render(() => <ExtensionUpdatesList />, document.body);
  const card = await vi.waitFor(() => getByRole(document.body, "status", { name: "Extension updates" }));
  fireEvent.click(within(card).getByRole("button", { name: "Update all" }));
  await vi.waitFor(() => expect(within(card).getAllByText("Next")).toHaveLength(2));
  fireEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
  await vi.waitFor(() => expect(queryByRole(document.body, "status", { name: "Extension updates" })).toBeNull());
  expect(dismissedStore).toEqual({ mcp: "a".repeat(64), "claude-code": "b".repeat(64) });

  await vi.advanceTimersByTimeAsync(BUSY_RETRY_MS * MAX_BUSY_RETRIES + 100);

  expect(posts).toEqual([...Array<string>(MAX_BUSY_RETRIES + 1).fill("mcp"), "claude-code"]);
  const returned = getByRole(document.body, "status", { name: "Extension updates" });
  expect(within(returned).getByRole("alert").textContent).toBe("The update failed. 0.3.2 still works.");
  expect(within(returned).getAllByRole("listitem")).toHaveLength(1);
  expect(dismissedStore).toEqual({ "claude-code": "b".repeat(64) });
});
