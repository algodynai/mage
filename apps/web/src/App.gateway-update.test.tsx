// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { findByRole, fireEvent, queryByText, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { startLink } from "./api/relay-link";
import { resetCapabilitiesForTests } from "./lib/capabilities";
import { resetGatewayUpdatesForTests } from "./lib/gateway-update";

vi.mock("./auth/client", () => ({
  useSession: () => () => ({ data: { user: { id: "user-1", name: "Alice" }, session: { id: "session-1" } }, isPending: false }),
  signOut: vi.fn(),
}));

const notesUrl = "https://example.test/notes/0.36.0";
const idle = {
  current: "0.35.0", selfUpdate: true, latest: { version: "0.36.0", notesUrl }, available: true,
  phase: "idle", workingAgents: [] as { id: string; name: string }[], busy: false,
};
const agents = [{ id: "a", name: "Atlas" }, { id: "j", name: "Juno" }, { id: "r", name: "Reed" }];

let root: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("WebSocket", class { static readonly OPEN = 1; readonly readyState = 0; close() {} });
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  dispose?.();
  root.remove();
  resetCapabilitiesForTests();
  resetGatewayUpdatesForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A linked gateway "Harbor". `harbor.status` is the next status answer, or "down" for no answer. */
function linkHarbor(status: Partial<typeof idle> & Record<string, unknown> = {}, role = "superadmin", gatewayUpdate = true) {
  const harbor = {
    status: { ...idle, ...status } as Record<string, unknown> | "down",
    start: () => Response.json({ ...idle, phase: "waiting", target: "0.36.0", workingAgents: agents, busy: true }),
    cancel: () => Response.json(idle),
    calls: [] as string[],
  };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    if (path === "/api/capabilities") return Response.json({ multiUser: false, extensions: {}, agents: [], version: 2, relayLink: { available: true } });
    if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Harbor" }] });
    if (!path.startsWith("/api/relay/gateways/Harbor/")) return Response.json([]);
    const remote = path.slice("/api/relay/gateways/Harbor".length);
    harbor.calls.push(`${init?.method ?? "GET"} ${remote}`);
    if (harbor.status === "down") return new Response(null, { status: 502 });
    if (remote === "/api/capabilities") {
      return Response.json({ multiUser: true, extensions: {}, user: { id: "op", role }, ...(gatewayUpdate ? { gatewayUpdate } : {}) });
    }
    if (remote === "/api/admin/gateway-update") return Response.json(harbor.status);
    if (remote === "/api/admin/gateway-update/start") return harbor.start();
    if (remote === "/api/admin/gateway-update/cancel") return harbor.cancel();
    return Response.json([]);
  }));
  return harbor;
}

function mount(path = "/settings/admin/updates?gateway=Harbor") {
  history.replaceState({}, "", path);
  dispose = render(() => <App />, root);
}

const page = async () => within(await findByRole(root, "main", { name: "Updates" }));
const sidebar = async () => within(await findByRole(root, "navigation", { name: "Settings" }));

it("shows an available update first under Administration, with a dot", async () => {
  linkHarbor();
  mount();
  const view = await page();
  expect(await view.findByText("Harbor can update to Mage 0.36.0")).toBeTruthy();
  expect(view.getByText(/It runs 0\.35\.0 now\./)).toBeTruthy();
  expect(view.getByRole("link", { name: "What’s new in 0.36.0" }).getAttribute("href")).toBe(notesUrl);
  expect(view.getByText("The Mage version on Harbor, for everyone who uses it. Your desktop app updates separately.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Update Harbor" })).toBeTruthy();
  const link = (await sidebar()).getByRole("link", { name: /^Updates/, current: "page" });
  expect(within(link).getByRole("img", { name: "Update available" })).toBeTruthy();
  const hrefs = (await sidebar()).getAllByRole("link").map((item) => item.getAttribute("href"));
  expect(hrefs.indexOf("/settings/admin/updates?gateway=Harbor")).toBe(hrefs.indexOf("/settings/admin/users?gateway=Harbor") - 1);
});

it("waits for agents, then restarts, loses the gateway and shows the new version", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harbor = linkHarbor();
  mount();
  fireEvent.click(await (await page()).findByRole("button", { name: "Update Harbor" }));
  const dialog = within(await findByRole(document.body, "alertdialog", { name: "Update Harbor to Mage 0.36.0?" }));
  expect(dialog.getByText("Harbor restarts. It’s offline for everyone until it’s back.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Update Harbor" }));
  const view = await page();
  expect(await view.findByText("Harbor restarts when 3 agents finish")).toBeTruthy();
  expect(view.getByText("Atlas, Juno and Reed are working. You can leave this page, the update continues.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Cancel update" })).toBeTruthy();
  expect(harbor.calls).toContain("POST /api/admin/gateway-update/start");
  expect((await sidebar()).queryByRole("img", { name: "Update available" })).toBeNull();

  harbor.status = { ...idle, phase: "restarting", target: "0.36.0" };
  await vi.advanceTimersByTimeAsync(2_100);
  expect(await view.findByText("Updating Harbor to Mage 0.36.0…")).toBeTruthy();
  expect(view.queryByRole("button")).toBeNull();
  expect((await sidebar()).queryByRole("link", { name: "Users" })).toBeNull();
  expect((await sidebar()).getByText("Users").closest("[aria-disabled]")).toBeTruthy();

  harbor.status = "down";
  await vi.advanceTimersByTimeAsync(4_100);
  expect(view.getByText("Harbor is offline while it restarts. This page reconnects by itself.")).toBeTruthy();

  // Leave and come back during the restart: no access error.
  fireEvent.click((await sidebar()).getByRole("link", { name: "General" }));
  expect(await findByRole(root, "heading", { name: "General", level: 1 })).toBeTruthy();
  fireEvent.click((await sidebar()).getByRole("link", { name: "Updates" }));
  const again = await page();
  expect(await again.findByText("Updating Harbor to Mage 0.36.0…")).toBeTruthy();

  await vi.advanceTimersByTimeAsync(122_000);
  const alert = await again.findByRole("alert");
  expect(alert.textContent).toContain("Harbor is still offline");
  expect(again.queryByRole("button")).toBeNull();

  harbor.status = { ...idle, current: "0.36.0", available: false, phase: "updated", target: "0.36.0" };
  const reads = () => harbor.calls.filter((call) => call === "GET /api/capabilities").length;
  const before = reads();
  await vi.advanceTimersByTimeAsync(2_100);
  expect(await again.findByText("Harbor now runs Mage 0.36.0")).toBeTruthy();
  expect(again.getByText("Updated")).toBeTruthy();
  expect(reads()).toBeGreaterThan(before);
  expect((await sidebar()).getByRole("link", { name: "Users" })).toBeTruthy();

  // State 4 ends when you leave the page.
  fireEvent.click((await sidebar()).getByRole("link", { name: "General" }));
  expect(await findByRole(root, "heading", { name: "General", level: 1 })).toBeTruthy();
  fireEvent.click((await sidebar()).getByRole("link", { name: "Updates" }));
  expect(await (await page()).findByText("Up to date")).toBeTruthy();
});

it.each([
  ["managed by its host", { selfUpdate: false, available: false, latest: undefined, phase: "waiting" },
    "Harbor runs Mage 0.35.0", "The host Harbor runs on manages its updates, so you can’t update it from here."],
  ["without a release answer", { latest: undefined, available: false },
    "Harbor runs Mage 0.35.0", "Mage couldn’t check for a new version."],
  ["up to date", { current: "0.36.0", available: false }, "Harbor runs Mage 0.36.0", "Up to date"],
  ["updated on a later visit", { current: "0.36.0", available: false, phase: "updated" }, "Harbor runs Mage 0.36.0", "Up to date"],
  ["preparing", { phase: "preparing", target: "0.36.0" }, "Updating Harbor to Mage 0.36.0…",
    "Harbor stays online until it restarts. You can leave this page, the update continues."],
  ["waiting for one agent", { phase: "waiting", workingAgents: agents.slice(0, 1) }, "Harbor restarts when Atlas finishes",
    "Atlas is working. You can leave this page, the update continues."],
  ["waiting with no named agent", { phase: "waiting" }, "Harbor restarts when its running work finishes",
    "You can leave this page, the update continues."],
])("shows the gateway %s", async (_case, status, title, help) => {
  linkHarbor(status as never);
  mount();
  const view = await page();
  expect(await view.findByText(title)).toBeTruthy();
  expect(view.getByRole("status").textContent).toContain(help);
});

it("shows no button and no dot on a gateway that its host manages", async () => {
  linkHarbor({ selfUpdate: false });
  mount();
  const view = await page();
  await view.findByText("Harbor runs Mage 0.35.0");
  expect(view.queryByRole("button")).toBeNull();
  expect((await sidebar()).queryByRole("img", { name: "Update available" })).toBeNull();
});

it("shows a failure with the server's reason, and Try again opens the dialog of the failed version", async () => {
  linkHarbor({ phase: "failed", latest: undefined, available: false, target: "0.36.0", error: { code: "build_failed", message: "The build stopped." } });
  mount();
  const view = await page();
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("Harbor didn’t update to Mage 0.36.0");
  expect(alert.textContent).toContain("It’s back online on 0.35.0. Chats and settings are unchanged.");
  expect(alert.textContent).toContain("The build stopped.");
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(await findByRole(document.body, "alertdialog", { name: "Update Harbor to Mage 0.36.0?" })).toBeTruthy();
});

it("shows the server's message for a refused start", async () => {
  const harbor = linkHarbor();
  harbor.start = () => Response.json({ error: "local_changes", message: "The checkout has local changes." }, { status: 409 });
  mount();
  const view = await page();
  fireEvent.click(await view.findByRole("button", { name: "Update Harbor" }));
  fireEvent.click(within(await findByRole(document.body, "alertdialog")).getByRole("button", { name: "Update Harbor" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("Harbor can’t update");
  expect(alert.textContent).toContain("The checkout has local changes.");
});

it.each([
  ["goes back to the update when the wait is cancelled", () => Response.json(idle), idle, "Harbor can update to Mage 0.36.0"],
  ["shows the restart, with no error, when Cancel comes too late", () => Response.json({ error: "restarting" }, { status: 409 }),
    { ...idle, phase: "restarting", target: "0.36.0" }, "Updating Harbor to Mage 0.36.0…"],
])("%s", async (_case, cancel, next, title) => {
  const harbor = linkHarbor({ phase: "waiting", target: "0.36.0", workingAgents: agents });
  mount();
  const view = await page();
  const button = await view.findByRole("button", { name: "Cancel update" });
  harbor.cancel = cancel;
  harbor.status = next;
  fireEvent.click(button);
  expect(await view.findByText(title)).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
});

it("offers Retry when the first status read fails", async () => {
  const harbor = linkHarbor();
  const status = harbor.status;
  const answer = fetch;
  let fail = true;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    fail && String(input).endsWith("/api/admin/gateway-update") ? Promise.reject(new TypeError("offline")) : answer(input, init));
  mount();
  const view = await page();
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("Couldn’t reach Harbor.");
  fail = false;
  harbor.status = status;
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await view.findByText("Harbor can update to Mage 0.36.0")).toBeTruthy();
});

it.each([
  ["an admin", "admin"], ["a member", "user"], ["a superadmin of an older gateway", "superadmin"],
])("gives %s no Updates item, and sends a direct link to General", async (_case, role) => {
  const harbor = linkHarbor({}, role, false);
  mount();
  expect(await findByRole(root, "heading", { name: "General", level: 1 })).toBeTruthy();
  expect((await sidebar()).queryByRole("link", { name: /^Updates/ })).toBeNull();
  expect(queryByText(root, "Couldn’t reach Harbor.")).toBeNull();
  expect(harbor.calls.filter((call) => call.includes("gateway-update"))).toEqual([]);
});

it("marks the gateway with an update in the picker, and keeps the page it opens", async () => {
  linkHarbor();
  const answer = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Atelier" }, { name: "Harbor" }] });
    if (path === "/api/relay/gateways/Atelier/api/capabilities") {
      return Response.json({ multiUser: true, extensions: {}, user: { id: "op", role: "superadmin" } });
    }
    return answer(input, init);
  });
  mount("/settings/admin/teams?gateway=Atelier");
  const settings = await sidebar();
  const trigger = await settings.findByRole("button", { name: /^Gateway to administer: Atelier/ });
  expect(await within(trigger).findByRole("img", { name: "Another gateway has an update" })).toBeTruthy();
  fireEvent.click(trigger);
  const harbor = await settings.findByRole("option", { name: /^Harbor\s*Update available$/ });
  fireEvent.click(harbor);
  await waitFor(() => expect(location.pathname + location.search).toBe("/settings/admin/teams?gateway=Harbor"));
});

it("leaves the Updates page when the role goes away during an update", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harbor = linkHarbor({ phase: "waiting", target: "0.36.0", workingAgents: agents });
  mount();
  await (await page()).findByText("Harbor restarts when 3 agents finish");
  const answer = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    if (path.endsWith("/Harbor/api/capabilities")) return Response.json({ multiUser: true, extensions: {}, user: { id: "op", role: "user" } });
    if (path.endsWith("/Harbor/api/admin/gateway-update")) { harbor.calls.push("denied"); return new Response(null, { status: 403 }); }
    return answer(input, init);
  });
  await vi.advanceTimersByTimeAsync(2_100);
  expect(await findByRole(root, "heading", { name: "General", level: 1 })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(6_000);
  expect(harbor.calls.filter((call) => call === "denied")).toHaveLength(1);
});

it("keeps the update dot when another gateway is linked", async () => {
  linkHarbor();
  mount("/settings/general");
  await (await sidebar()).findByRole("img", { name: "Update available" });
  const answer = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith("/api/relay/link/start") ? Response.json({ status: "linked", name: "Atelier" }) : answer(input, init));
  await startLink("https://atelier.example.test");
  await waitFor(async () => expect((await sidebar()).getByRole("img", { name: "Update available" })).toBeTruthy());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect((await sidebar()).getByRole("img", { name: "Update available" })).toBeTruthy();
});

async function confirmUpdate() {
  fireEvent.click(await (await page()).findByRole("button", { name: "Update Harbor" }));
  fireEvent.click(within(await findByRole(document.body, "alertdialog")).getByRole("button", { name: "Update Harbor" }));
}

it("waits for a start that takes longer than a status read may take", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // The fake clock drives the request timeouts too.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  const harbor = linkHarbor();
  const answer = fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    !String(input).endsWith("/gateway-update/start") ? answer(input, init) : new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError")));
      setTimeout(() => {
        harbor.status = { ...idle, phase: "preparing", target: "0.36.0" };
        resolve(Response.json(harbor.status));
      }, 15_000);
    }));
  mount();
  await confirmUpdate();
  await vi.advanceTimersByTimeAsync(16_000);
  expect(await (await page()).findByText("Updating Harbor to Mage 0.36.0…")).toBeTruthy();
});

it("finds an update that starts after the start answer was lost", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harbor = linkHarbor();
  harbor.start = () => new Response(null, { status: 504 });
  mount();
  await confirmUpdate();
  await vi.advanceTimersByTimeAsync(2_100);
  harbor.status = { ...idle, phase: "preparing", target: "0.36.0" };
  await vi.advanceTimersByTimeAsync(2_100);
  expect(await (await page()).findByText("Updating Harbor to Mage 0.36.0…")).toBeTruthy();
});

it("reads the capabilities again when the update ends before a restart is seen", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harbor = linkHarbor({ phase: "preparing", target: "0.36.0" });
  mount();
  await (await page()).findByText("Updating Harbor to Mage 0.36.0…");
  const reads = () => harbor.calls.filter((call) => call === "GET /api/capabilities").length;
  const before = reads();
  harbor.status = { ...idle, current: "0.36.0", available: false, phase: "updated", target: "0.36.0" };
  await vi.advanceTimersByTimeAsync(2_100);
  expect(await (await page()).findByText("Harbor now runs Mage 0.36.0")).toBeTruthy();
  expect(reads()).toBeGreaterThan(before);
});

it("opens Users, not Updates, on a gateway without updates", async () => {
  linkHarbor();
  const answer = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Atelier" }, { name: "Harbor" }] });
    if (path === "/api/relay/gateways/Atelier/api/capabilities") {
      return Response.json({ multiUser: true, extensions: {}, user: { id: "op", role: "superadmin" } });
    }
    return answer(input, init);
  });
  mount();
  await (await page()).findByText("Harbor can update to Mage 0.36.0");
  fireEvent.click(await (await sidebar()).findByRole("button", { name: /^Gateway to administer: Harbor/ }));
  fireEvent.click(await (await sidebar()).findByRole("option", { name: /^Atelier/ }));
  await waitFor(() => expect(location.pathname + location.search).toBe("/settings/admin/users?gateway=Atelier"));
});

it("gives an admin no Updates item, even when the gateway has the update routes", async () => {
  const harbor = linkHarbor({}, "admin");
  mount();
  expect(await findByRole(root, "heading", { name: "General", level: 1 })).toBeTruthy();
  expect((await sidebar()).queryByRole("link", { name: /^Updates/ })).toBeNull();
  expect(harbor.calls.filter((call) => call.includes("gateway-update"))).toEqual([]);
});

it("keeps a restarting gateway when another gateway is linked", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const harbor = linkHarbor({ phase: "restarting", target: "0.36.0" });
  mount();
  expect(await (await page()).findByText("Updating Harbor to Mage 0.36.0…")).toBeTruthy();
  harbor.status = "down";
  await vi.advanceTimersByTimeAsync(2_100);
  const answer = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith("/api/relay/link/start") ? Response.json({ status: "linked", name: "Atelier" }) : answer(input, init));
  await startLink("https://atelier.example.test");
  await vi.advanceTimersByTimeAsync(2_100);
  expect((await page()).getByText("Updating Harbor to Mage 0.36.0…")).toBeTruthy();
  harbor.status = { ...idle, current: "0.36.0", available: false, phase: "updated", target: "0.36.0" };
  await vi.advanceTimersByTimeAsync(2_100);
  expect(await (await page()).findByText("Harbor now runs Mage 0.36.0")).toBeTruthy();
});

it("reads the status when the start answer breaks off", async () => {
  const harbor = linkHarbor();
  harbor.start = () => {
    harbor.status = { ...idle, phase: "preparing", target: "0.36.0" };
    return new Response("{", { status: 200 });
  };
  mount();
  await confirmUpdate();
  expect(await (await page()).findByText("Updating Harbor to Mage 0.36.0…")).toBeTruthy();
});

it("treats a status with no selfUpdate as managed by its host", async () => {
  linkHarbor({ selfUpdate: undefined });
  mount();
  expect(await (await page()).findByText("Harbor runs Mage 0.35.0")).toBeTruthy();
  expect((await page()).queryByRole("button", { name: "Update Harbor" })).toBeNull();
  expect((await sidebar()).queryByRole("img", { name: "Update available" })).toBeNull();
});
