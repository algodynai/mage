// @vitest-environment jsdom
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, getByRole, queryByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { ReleaseCatalog } from "./ReleaseCatalog";
import { releaseCatalogChanged } from "../../api/release-catalog";
import { apiFetch } from "../../api/core";
import { resetExtensionUpdatesForTests } from "../../lib/extension-updates";
import type { ReleaseCatalogRow } from "@mage/shared";

vi.mock("../../api/core", () => ({ API_BASE: "/api", apiFetch: vi.fn() }));
const request = vi.mocked(apiFetch);
const path = "/api/relay/gateways/east/api/admin/extension-catalog";
const available: ReleaseCatalogRow = { id: "sample", name: "Sample", description: "Sample details", tagline: "Read records", category: "data", version: "1.0.0", usedByAgents: 2, state: "available" };
const other: ReleaseCatalogRow = { id: "other", name: "Other", category: "search", usedByAgents: 0, state: "manual" };
const catalog = (sample: ReleaseCatalogRow) => Response.json({ source: "fixture", fetchedAt: null, stale: false, entries: [sample, other] });
let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); resetExtensionUpdatesForTests(); vi.resetAllMocks(); });

it("shows the required version sent by an older linked gateway", async () => {
  request.mockResolvedValueOnce(Response.json({
    source: "fixture", fetchedAt: null, stale: false,
    entries: [{ ...available, state: "incompatible", minYoplai: "99.0.0" }],
  }));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite
    icon={() => null} onChange={() => undefined} />, document.body);
  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByText("Needs Mage 99.0.0")).toBeTruthy());
});

it("renders only inlined icon sources and leaves missing icons to the fallback", async () => {
  const iconDataUri = "data:image/svg+xml;base64,PHN2Zy8+";
  request.mockResolvedValueOnce(Response.json({ source: "fixture", fetchedAt: null, stale: false, entries: [
    { ...available, iconUrl: "https://example.test/sample.svg", iconDataUri },
    { ...other, iconUrl: "https://example.test/other.svg" },
  ] }));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite
    icon={(src) => <span>{src ?? "No icon source"}</span>} onChange={() => undefined} />, document.body);

  await vi.waitFor(() => {
    expect(within(getByRole(document.body, "listitem", { name: "Sample" })).getByText(iconDataUri)).toBeTruthy();
    expect(within(getByRole(document.body, "listitem", { name: "Other" })).getByText("No icon source")).toBeTruthy();
  });
});

it("keeps the displayed icon after install while the catalog list reloads", async () => {
  const iconUrl = "https://example.test/sample.svg";
  const iconDataUri = "data:image/svg+xml;base64,PHN2Zy8+";
  const installed: ReleaseCatalogRow = { ...available, iconUrl, state: "installed", installedVersion: "1.0.0" };
  request.mockResolvedValueOnce(catalog({ ...available, iconUrl, iconDataUri }));
  request.mockResolvedValueOnce(Response.json(installed));
  request.mockImplementationOnce(() => new Promise(() => undefined));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite
    icon={(src) => <span>{src}</span>} onChange={() => undefined} />, document.body);

  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByText(iconDataUri)).toBeTruthy());
  fireEvent.click(card().getByRole("button", { name: "Install" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Actions for Sample" })).toBeTruthy());
  expect(card().getByText(iconDataUri)).toBeTruthy();
});

it("filters the catalog and installs, updates, and removes an extension", async () => {
  let sample = available;
  const writes: string[] = [];
  request.mockImplementation(async (target, init) => {
    if (target === path && init?.method === "GET") return catalog(sample);
    if (target === `${path}/refresh` && init?.method === "POST") {
      sample = { ...sample, state: "update", version: "2.0.0" };
      return catalog(sample);
    }
    if (target === `${path}/sample/install` && init?.method === "POST") {
      writes.push(`install ${sample.version}`);
      sample = { ...sample, state: "installed", installedVersion: sample.version };
      return Response.json(sample);
    }
    if (target === `${path}/sample` && init?.method === "DELETE") {
      writes.push("remove");
      sample = { ...sample, state: "available", installedVersion: undefined };
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected request: ${target}`);
  });
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} onChange={() => undefined} />, document.body);
  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Install" })).toBeTruthy());
  fireEvent.click(getByRole(document.body, "button", { name: "data" }));
  expect(queryByRole(document.body, "listitem", { name: "Other" })).toBeNull();
  fireEvent.input(getByRole(document.body, "searchbox", { name: "Search extensions" }), { target: { value: "missing" } });
  expect(queryByRole(document.body, "listitem", { name: "Sample" })).toBeNull();
  expect(within(document.body).getByText("No extensions match “missing”.")).toBeTruthy();
  fireEvent.click(getByRole(document.body, "button", { name: "Clear search" }));
  expect(getByRole(document.body, "button", { name: "All", pressed: true })).toBeTruthy();
  expect(getByRole<HTMLInputElement>(document.body, "searchbox", { name: "Search extensions" }).value).toBe("");
  expect(getByRole(document.body, "listitem", { name: "Other" })).toBeTruthy();
  fireEvent.input(getByRole(document.body, "searchbox", { name: "Search extensions" }), { target: { value: "records" } });
  fireEvent.click(card().getByRole("button", { name: "Sample" }));
  expect(card().getByText("Sample details")).toBeTruthy();
  fireEvent.click(card().getByRole("button", { name: "Install" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Actions for Sample" })).toBeTruthy());
  fireEvent.click(getByRole(document.body, "button", { name: "Refresh" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Update to 2.0.0" })).toBeTruthy());
  fireEvent.click(card().getByRole("button", { name: "Update to 2.0.0" }));
  await vi.waitFor(() => expect(card().getByText("Updated")).toBeTruthy());
  expect(card().queryByText("Installed", { exact: true })).toBeNull();
  fireEvent.click(card().getByRole("button", { name: "Actions for Sample" }));
  fireEvent.click(card().getByRole("menuitem", { name: "Remove" }));
  const dialog = within(getByRole(document.body, "alertdialog", { name: "Remove Sample?" }));
  expect(dialog.getByText("Used by 2 agents. You can install it again later.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
  expect(writes).toEqual(["install 1.0.0", "install 2.0.0"]);
  fireEvent.click(card().getByRole("button", { name: "Actions for Sample" }));
  fireEvent.click(card().getByRole("menuitem", { name: "Remove" }));
  fireEvent.click(getByRole(document.body, "button", { name: "Remove" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Install" })).toBeTruthy());
  expect(writes).toEqual(["install 1.0.0", "install 2.0.0", "remove"]);
});

it("shows the server error or a fallback on the extension row", async () => {
  request.mockResolvedValueOnce(catalog(available));
  request.mockResolvedValueOnce(Response.json({ error: "The archive contains a file that is not allowed." }, { status: 409 }));
  request.mockResolvedValueOnce(new Response("Gateway failure", { status: 502 }));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} onChange={() => undefined} />, document.body);
  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Install" })).toBeTruthy());
  fireEvent.click(card().getByRole("button", { name: "Install" }));
  await vi.waitFor(() => expect(card().getByRole("alert").textContent).toBe("The archive contains a file that is not allowed."));
  fireEvent.click(card().getByRole("button", { name: "Install" }));
  await vi.waitFor(() => expect(card().getByRole("alert").textContent).toBe("The extension operation failed."));
});

it("loads binary status when a runtime row opens and saves or clears its optional path", async () => {
  const runtimePath = `${path}/sample/runtime`;
  let override: string | null = null;
  const writes: unknown[] = [];
  request.mockImplementation(async (target, init) => {
    if (target === path) return catalog({ ...available, state: "installed", installedVersion: "1.0.0", runtime: true });
    if (target !== runtimePath) throw new Error(`Unexpected request: ${target}`);
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      override = body.path;
      return Response.json({ override });
    }
    return Response.json({
      override,
      runtimes: [{ id: "sample", displayName: "Sample", status: override
        ? { installed: false } : { installed: true, binaryPath: "/opt/bin/sample" } }],
    });
  });
  // Model lists elsewhere (the setup gate's repair banner) reread on this event.
  const changes: unknown[] = [];
  const onChange = (event: Event) => changes.push((event as CustomEvent).detail);
  window.addEventListener(releaseCatalogChanged, onChange);
  onTestFinished(() => window.removeEventListener(releaseCatalogChanged, onChange));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} onChange={() => undefined} />, document.body);

  const row = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(row().getByRole("button", { name: "Sample" })).toBeTruthy());
  expect(request.mock.calls.map(([url]) => url)).toEqual([path]);
  fireEvent.click(row().getByRole("button", { name: "Sample" }));
  await vi.waitFor(() => expect(row().getByRole("status").textContent).toBe("Detected /opt/bin/sample"));
  const input = row().getByRole<HTMLInputElement>("textbox", { name: "Binary path" });
  expect(input.required).toBe(false);
  expect(input.value).toBe("");
  fireEvent.input(input, { target: { value: "/custom/sample" } });
  fireEvent.click(row().getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(row().getByText("Not found. Install the CLI or enter its path.")).toBeTruthy());
  expect(input.value).toBe("/custom/sample");
  fireEvent.click(row().getByRole("button", { name: "Clear" }));
  await vi.waitFor(() => expect(row().getByRole("status").textContent).toBe("Detected /opt/bin/sample"));
  expect(input.value).toBe("");
  expect(writes).toEqual([{ path: "/custom/sample" }, { path: null }]);
  expect(changes).toEqual(["east", "east"]);
});

it.each([
  ["a dropped connection", () => { throw new TypeError("Failed to fetch"); }],
  ["a relay timeout", () => Response.json({ error: "gateway_offline", gateway: "east" }, { status: 502 })],
])("reads the linked gateway again before retrying after a lost install response (%s)", async (_name, lose) => {
  let sample = available;
  let installs = 0;
  request.mockImplementation(async (target, init) => {
    if (target === path && init?.method === "GET") return catalog(sample);
    if (target === `${path}/sample/install` && init?.method === "POST") {
      installs++;
      if (installs === 1) {
        setTimeout(() => { sample = { ...sample, state: "installed", installedVersion: "1.0.0" }; }, 20);
        return lose();
      }
      return Response.json(sample);
    }
    throw new Error(`Unexpected request: ${target}`);
  });
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} onChange={() => undefined} />, document.body);
  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Install" })).toBeTruthy());
  fireEvent.click(card().getByRole("button", { name: "Install" }));
  await vi.waitFor(() => expect(card().getByRole("alert").textContent).toContain("unknown"));
  expect(card().queryByRole("button", { name: "Install" })).toBeNull();
  await new Promise((done) => setTimeout(done, 40));
  fireEvent.click(card().getByRole("button", { name: "Check current status" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Actions for Sample" })).toBeTruthy());
  expect(installs).toBe(1);
});

it("groups manual and installed incompatible extensions with updates", async () => {
  request.mockResolvedValueOnce(Response.json({ source: "fixture", fetchedAt: null, stale: false, entries: [
    { ...available, id: "update", name: "Updates", state: "update", installedVersion: "0.9.0" },
    { ...available, id: "needs", name: "Needs upgrade", state: "incompatible", installedVersion: "0.9.0", minMage: "99.0.0" },
    { ...available, id: "future", name: "Future", state: "incompatible", minMage: "99.0.0" },
    other,
  ] }));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} />, document.body);

  const installed = within(await within(document.body).findByRole("list", { name: "Installed" }));
  expect(installed.getByRole("listitem", { name: "Needs upgrade" })).toBeTruthy();
  expect(installed.getByRole("listitem", { name: "Other" })).toBeTruthy();
  const heading = within(getByRole(document.body, "heading", { name: /^Installed/ }));
  expect(heading.getByText("3")).toBeTruthy();
  expect(heading.getByText("1 update")).toBeTruthy();
  const availableGroup = within(getByRole(document.body, "list", { name: "Available" }));
  expect(availableGroup.getByRole("listitem", { name: "Future" })).toBeTruthy();
});

it("shows usage counts only where relevant and limits the actions for a hand-managed extension", async () => {
  request.mockResolvedValueOnce(Response.json({ source: "fixture", fetchedAt: null, stale: false, entries: [
    { ...available, docsUrl: "https://docs.example.test/sample" },
    { ...other, docsUrl: "https://docs.example.test/other" },
    { ...available, id: "runtime", name: "Runtime", runtime: true, installedVersion: "1.0.0", state: "installed", docsUrl: "https://" },
    { ...available, id: "unused", name: "Unused", usedByAgents: 0 },
  ] }));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} />, document.body);
  const scope = within(document.body);
  const manual = within(await scope.findByRole("listitem", { name: "Other" }));
  expect(manual.getByText(/Not used by any agent/)).toBeTruthy();
  fireEvent.click(manual.getByRole("button", { name: "Actions for Other" }));
  expect(manual.getByRole("menuitem", { name: "Documentation" })).toBeTruthy();
  expect(manual.queryByRole("menuitem", { name: "Remove" })).toBeNull();

  const runtime = within(scope.getByRole("listitem", { name: "Runtime" }));
  expect(runtime.queryByText(/used by/i)).toBeNull();
  fireEvent.click(runtime.getByRole("button", { name: "Actions for Runtime" }));
  expect(runtime.getByRole("menuitem", { name: "Remove" })).toBeTruthy();
  expect(runtime.queryByRole("menuitem", { name: "Documentation" })).toBeNull();
  expect(within(scope.getByRole("listitem", { name: "Unused" })).queryByText(/used by/i)).toBeNull();
  expect(within(scope.getByRole("listitem", { name: "Sample" })).getByText(/Used by 2 agents/)).toBeTruthy();
});

it("waits on in_use in Settings, keeps waiting across unmount, and supports Update now", async () => {
  let busy = true;
  let installed = false;
  const calls: string[] = [];
  const updateRow = (): ReleaseCatalogRow => installed
    ? { ...available, state: "installed", installedVersion: "0.3.3", version: "0.3.3", sha256: "a".repeat(64) }
    : {
        ...available,
        state: "update",
        version: "0.3.3",
        installedVersion: "0.3.2",
        sha256: "a".repeat(64),
        ...(busy ? { inUseBy: [{ id: "pif", name: "Pif" }] } : {}),
      };

  request.mockImplementation(async (target, init) => {
    if (target === path && init?.method === "GET") return catalog(updateRow());
    if (target === `${path}/sample/install` && init?.method === "POST") {
      calls.push("install");
      return Response.json({ error: "in use", code: "in_use", inUseBy: [{ id: "pif", name: "Pif" }] }, { status: 409 });
    }
    if (target === `${path}/sample/install?now=1` && init?.method === "POST") {
      calls.push("install?now=1");
      installed = true;
      busy = false;
      return Response.json(updateRow());
    }
    throw new Error(`Unexpected request: ${target}`);
  });

  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} />, document.body);
  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Update to 0.3.3" })).toBeTruthy());

  fireEvent.click(card().getByRole("button", { name: "Update to 0.3.3" }));
  await vi.waitFor(() => {
    expect(card().getByText("Updates when Pif finishes.")).toBeTruthy();
    expect(card().getByRole("button", { name: "Update now" })).toBeTruthy();
  });

  // Unmount and remount: the wait continues from the shared store.
  dispose();
  document.body.replaceChildren();
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} />, document.body);
  await vi.waitFor(() => {
    expect(card().getByText("Updates when Pif finishes.")).toBeTruthy();
    expect(card().getByRole("button", { name: "Update now" })).toBeTruthy();
  });

  fireEvent.click(card().getByRole("button", { name: "Update now" }));
  await vi.waitFor(() => expect(card().getByText("Updated")).toBeTruthy());
  expect(calls).toEqual(["install", "install?now=1"]);
});

it("refreshes an open Extensions page when releaseCatalogChanged fires for its gateway", async () => {
  let installed = false;
  request.mockImplementation(async (target, init) => {
    if (target === path && init?.method === "GET") {
      return catalog(installed
        ? { ...available, state: "installed", installedVersion: "0.3.3", version: "0.3.3", sha256: "a".repeat(64) }
        : { ...available, state: "update", version: "0.3.3", installedVersion: "0.3.2", sha256: "a".repeat(64) });
    }
    throw new Error(`Unexpected request: ${target}`);
  });

  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} />, document.body);
  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Update to 0.3.3" })).toBeTruthy());

  installed = true;
  window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: "east" }));
  await vi.waitFor(() => expect(card().queryByRole("button", { name: "Update to 0.3.3" })).toBeNull());
});

it("keeps Outcome unknown on a linked gateway when an update response is lost and status cannot be confirmed", async () => {
  const updateRow = (): ReleaseCatalogRow => ({
    ...available,
    state: "update",
    version: "0.3.3",
    installedVersion: "0.3.2",
    sha256: "a".repeat(64),
  });
  let installs = 0;
  let reads = 0;
  request.mockImplementation(async (target, init) => {
    if (target === path && init?.method === "GET") {
      reads++;
      if (reads === 2) throw new TypeError("still offline");
      return catalog(reads >= 3
        ? { ...available, state: "installed", installedVersion: "0.3.3", version: "0.3.3", sha256: "a".repeat(64) }
        : updateRow());
    }
    if (target === `${path}/sample/install` && init?.method === "POST") {
      installs++;
      throw new TypeError("Failed to fetch");
    }
    throw new Error(`Unexpected request: ${target}`);
  });

  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} />, document.body);
  const card = () => within(getByRole(document.body, "listitem", { name: "Sample" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Update to 0.3.3" })).toBeTruthy());

  fireEvent.click(card().getByRole("button", { name: "Update to 0.3.3" }));
  await vi.waitFor(() => {
    expect(card().getByRole("alert").textContent).toContain("unknown");
    expect(card().getByRole("button", { name: "Check current status" })).toBeTruthy();
  });
  expect(installs).toBe(1);

  fireEvent.click(card().getByRole("button", { name: "Check current status" }));
  await vi.waitFor(() => expect(card().getByRole("button", { name: "Actions for Sample" })).toBeTruthy());
  expect(installs).toBe(1);
});

it("shows the real version of each hand-installed row, or that it is unknown, and never offers an update", async () => {
  const manual = (id: string, name: string, version?: string, installedVersion?: string): ReleaseCatalogRow =>
    ({ id, name, state: "manual", usedByAgents: 0, version, installedVersion });
  request.mockResolvedValueOnce(Response.json({ source: "fixture", fetchedAt: null, stale: false, entries: [
    manual("older", "Older", "0.3.2", "0.2.3"),
    manual("same", "Same", "0.3.2", "0.3.2"),
    manual("newer", "Newer", "0.3.2", "0.4.0"),
    manual("local", "Local", undefined, "1.0.0"),
    manual("unknown", "Unknown", "0.3.2"),
    manual("foreign", "Foreign"),
  ] }));
  dispose = render(() => <ReleaseCatalog gateway="east" ready canWrite icon={() => null} />, document.body);
  const card = (name: string) => within(getByRole(document.body, "listitem", { name }));

  await vi.waitFor(() => expect(card("Older").getByText("0.3.2 available")).toBeTruthy());
  for (const [name, version] of [
    ["Older", "0.2.3"],
    ["Same", "0.3.2"],
    ["Newer", "0.4.0"],
    ["Local", "1.0.0"],
    ["Unknown", "Version unknown · 0.3.2 in the catalog"],
    ["Foreign", "Version unknown"],
  ]) {
    expect(card(name).getByText(`Not used by any agent · ${version}`)).toBeTruthy();
    if (name !== "Older") expect(card(name).queryByText(/available/)).toBeNull();
  }
  expect(within(document.body).queryByRole("button", { name: /Update|Install/ })).toBeNull();
  expect(within(getByRole(document.body, "heading", { name: /^Installed/ })).queryByText(/update/)).toBeNull();

  const byHand = "Installed by hand, so Mage can’t update it.";
  const reinstall = " Update the files yourself, or remove the folder from the gateway’s extensions folder and install it from here.";
  fireEvent.click(card("Older").getByRole("button", { name: "Older" }));
  expect(card("Older").getByText(byHand + reinstall)).toBeTruthy();
  fireEvent.click(card("Foreign").getByRole("button", { name: "Foreign" }));
  expect(card("Foreign").getByText(byHand)).toBeTruthy();
});
