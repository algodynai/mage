// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { findByRole, getByRole, queryAllByRole, queryByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { LeftNavShell } from "../components/LeftNavShell";
import { ToastHost } from "../lib/toast";
import { Dashboards } from "./Dashboards";
import { PageNavigationContext } from "../api/core";
import type { DashboardRow } from "../api/dashboards";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { defaultAvatarSources, defaultAvatarUrl } from "../lib/default-avatar.fixture";
import { ownershipLabel } from "../components/DashboardListRow";

let root: HTMLDivElement;
let dispose: () => void;
beforeAll(async () => {
  await import("../components/DashboardsSidebar");
});
beforeEach(() => { root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => { dispose?.(); root.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); resetCapabilitiesForTests(); });

const row = (id: string, isOwner: boolean): DashboardRow => ({
  id, title: id, agentId: "agent", agentName: "Agent", slug: `${id}.html`, link: `/d/${id}`,
  chatHref: null, params: [], linksTo: [], updatedAt: null, publishedAt: null, legacy: false,
  isOwner, shared: !isOwner, ownerName: isOwner ? "Alice" : "Bob", mode: "read", pinned: false,
});
const dashboard = (title: string) => queryAllByRole(getByRole(root, "main"), "listitem").find((element) => within(element).queryByRole("link", { name: title }))!;
const titles = () => queryAllByRole(getByRole(root, "main"), "listitem").map((element) => within(element).getAllByRole("link")[0]?.textContent);
const more = (title: string) => getByRole(root, "button", { name: `More actions for ${title}` });
const pin = (title: string) => within(dashboard(title)).getByRole("button", { name: /^(Pin|Unpin)$/ }) as HTMLButtonElement;
const item = (name: string) => getByRole(root, "menuitem", { name }) as HTMLButtonElement;
const clickItem = (title: string, name: string) => { more(title).click(); item(name).click(); };
const deleteDialog = (title: string) => getByRole(document.body, "alertdialog", { name: `Delete “${title}”?` });
const sidebar = () => getByRole(root, "navigation", { name: "Dashboards" });
const pinnedLink = (title: string) => queryByRole(sidebar(), "link", { name: title });

function showPage(path = "/dashboards") {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("scrollTo", () => {});
  const history = createMemoryHistory();
  history.set({ value: path });
  dispose = render(() => <MemoryRouter history={history} root={(props) => <><LeftNavShell>{props.children}</LeftNavShell><ToastHost /></>}>
    <Route path="/dashboards" component={Dashboards} />
    <Route path="/remote-gateways" component={() => <p>Links</p>} />
    <Route path="/remote-dashboards/:gateway/:id" component={() => <h1>Remote dashboard</h1>} />
  </MemoryRouter>, root);
  return history;
}

it("shows only the user's dashboards and hides sharing controls on an unlinked single-user gateway", async () => {
  setCapabilitiesForTests({ multiUser: false });
  vi.stubGlobal("fetch", async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    return Response.json([]);
  });
  showPage();
  await vi.waitFor(() => expect(dashboard("Local budget")).toBeDefined());
  await findByRole(root, "navigation", { name: "Dashboards" });

  expect(queryByRole(sidebar(), "link", { name: "Shared with me" })).toBeNull();
  expect(dashboard("Local budget").textContent).not.toContain("Private");
  more("Local budget").click();
  expect(queryByRole(root, "menuitem", { name: "Manage access…" })).toBeNull();
  expect(item("Delete")).toBeDefined();
});

it("has a toolbar Back button that returns to the previous page", async () => {
  setCapabilitiesForTests({ multiUser: false });
  vi.stubGlobal("fetch", async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    return Response.json([]);
  });
  const history = showPage("/remote-gateways");
  await vi.waitFor(() => expect(root.textContent).toContain("Links"));
  history.set({ value: "/dashboards" });
  await vi.waitFor(() => expect(dashboard("Local budget")).toBeDefined());

  getByRole(root, "button", { name: "Back" }).click();
  await vi.waitFor(() => expect(root.textContent).toContain("Links"));
});

it.each(["failure", "timeout"])("rolls back a pin on %s and lets another gateway’s same-ID row pin independently", async (failure) => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), milliseconds);
    return controller.signal;
  });
  const remote = "/api/relay/gateways/Mac-Studio/api/dashboards";
  let failLocal!: () => void;
  let finishRemote!: () => void;
  const request = vi.fn((input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [{ name: "Mac-Studio" }] }));
    if (input === "/api/agents") return Promise.resolve(Response.json([]));
    if (input === "/api/dashboards") return Promise.resolve(Response.json({ owned: [{ ...row("budget", true), title: "Local budget" }], shared: [] }));
    if (input === remote) return Promise.resolve(Response.json({ owned: [{
      ...row("budget", true), title: "Remote budget", agentId: "agent@Mac-Studio",
    }], shared: [] }));
    if (input === "/api/dashboards/budget/pin") return new Promise<Response>((resolve, reject) => {
      failLocal = () => resolve(new Response("Unavailable", { status: 500 }));
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
    if (input === `${remote}/budget/pin`) return new Promise<Response>((resolve) => {
      finishRemote = () => resolve(Response.json({ ok: true, pinned: true }));
    });
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  showPage();
  await vi.advanceTimersByTimeAsync(0);
  expect(pinnedLink("Local budget")).toBeNull();
  expect(dashboard("Local budget")).toBeTruthy();
  expect(dashboard("Remote budget")).toBeTruthy();
  pin("Local budget").click();
  expect(pinnedLink("Local budget")).toBeTruthy();
  expect(dashboard("Local budget")).toBeTruthy();
  expect(pin("Local budget").getAttribute("aria-disabled")).toBe("true");

  await vi.advanceTimersByTimeAsync(1000);
  pin("Remote budget").click();
  expect(request.mock.calls.some(([url, init]) => url === `${remote}/budget/pin` && init?.method === "PUT")).toBe(true);
  expect(pinnedLink("Remote budget")).toBeTruthy();
  finishRemote();
  if (failure === "timeout") await vi.advanceTimersByTimeAsync(14_000);
  else { failLocal(); await vi.advanceTimersByTimeAsync(0); }
  expect(getByRole(root, "alert").textContent).toContain(failure === "timeout" ? "Unable to update pin" : "500");
  expect(pinnedLink("Local budget")).toBeNull();
  expect(pinnedLink("Remote budget")).toBeTruthy();
  expect(dashboard("Local budget")).toBeTruthy();
  expect(pin("Local budget").getAttribute("aria-disabled")).toBeNull();
  expect(pin("Local budget").getAttribute("aria-pressed")).toBe("false");
});

it("keeps a successful pin when an overlapping delete refresh returns an older snapshot", async () => {
  let finishPin!: () => void;
  let finishRefresh!: () => void;
  let refreshing = false;
  vi.stubGlobal("fetch", vi.fn((input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [] }));
    if (input === "/api/agents") return Promise.resolve(Response.json([]));
    if (input === "/api/dashboards" && !refreshing) return Promise.resolve(Response.json({ owned: [row("Own", true), row("Other", true)], shared: [] }));
    if (input === "/api/dashboards") return new Promise<Response>((resolve) => {
      finishRefresh = () => resolve(Response.json({ owned: [row("Own", true), row("Other", true)], shared: [] }));
    });
    if (input === "/api/dashboards/Own/pin") return new Promise<Response>((resolve) => {
      finishPin = () => resolve(Response.json({ ok: true, pinned: true }));
    });
    if (input === "/api/dashboards/Other" && init?.method === "DELETE") {
      refreshing = true;
      return Promise.resolve(Response.json({ ok: true }));
    }
    throw new Error(`Unexpected request: ${input}`);
  }));
  showPage();
  await vi.waitFor(() => expect(dashboard("Other")).toBeTruthy());
  pin("Own").click();
  clickItem("Other", "Delete");
  within(deleteDialog("Other")).getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(finishRefresh).toBeTypeOf("function"));
  finishPin();
  finishRefresh();
  await vi.waitFor(() => expect(queryByRole(document.body, "alertdialog")).toBeNull());
  expect(dashboard("Other")).toBeUndefined();
  expect(pinnedLink("Own")).toBeTruthy();
  expect(pin("Own").getAttribute("aria-disabled")).toBeNull();
  expect(pin("Own").getAttribute("aria-pressed")).toBe("true");
});

it("updates cached sidebar pins and counts after deleting a linked dashboard", async () => {
  const remote = "/api/relay/gateways/Mac-Studio/api/dashboards";
  const localBudget = { ...row("budget", true), title: "Local budget", pinned: true };
  const remoteBudget = { ...row("budget", true), title: "Remote budget", agentId: "agent@Mac-Studio", pinned: true };
  let deleted = false;
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Mac-Studio" }] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [localBudget], shared: [] });
    if (input === remote) return Response.json({ owned: deleted ? [] : [remoteBudget], shared: [] });
    if (input === `${remote}/budget` && init?.method === "DELETE") {
      deleted = true;
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  const history = showPage();
  const ownedCount = (label: string) => within(within(sidebar()).getByRole("link", { name: /Your dashboards/ }))
    .getByRole("img", { name: label });
  await vi.waitFor(() => expect(ownedCount("2 items")).toBeTruthy());
  expect(pinnedLink("Remote budget")).toBeTruthy();

  const picker = within(sidebar()).getByRole<HTMLSelectElement>("combobox", { name: "Gateway" });
  picker.value = "Mac-Studio";
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(ownedCount("1 item")).toBeTruthy());
  clickItem("Remote budget", "Delete");
  within(deleteDialog("Remote budget")).getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(ownedCount("0 items")).toBeTruthy());

  const callsBeforeNavigation = request.mock.calls.length;
  history.set({ value: "/remote-dashboards/Mac-Studio/another-dashboard" });
  await vi.waitFor(() => expect(getByRole(root, "heading", { name: "Remote dashboard" })).toBeTruthy());
  expect(pinnedLink("Remote budget")).toBeNull();
  expect(pinnedLink("Local budget")).toBeTruthy();
  expect(ownedCount("1 item")).toBeTruthy();
  expect(request.mock.calls).toHaveLength(callsBeforeNavigation);
});

it.each([
  { action: "Unpin", nextAction: "Pin", method: "DELETE", initiallyPinned: true, pinned: false },
  { action: "Pin", nextAction: "Unpin", method: "PUT", initiallyPinned: false, pinned: true },
])("updates the All gateways sidebar after $action on a linked gateway", async ({ nextAction, method, initiallyPinned, pinned }) => {
  const remote = "/api/relay/gateways/Mac-Studio/api/dashboards";
  const localBudget = { ...row("budget", true), title: "Local budget", pinned: true };
  const remoteBudget = { ...row("budget", true), title: "Remote budget", agentId: "agent@Mac-Studio", pinned: initiallyPinned };
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Mac-Studio" }] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [localBudget], shared: [] });
    if (input === remote) return Response.json({ owned: [remoteBudget], shared: [] });
    if (input === `${remote}/budget/pin` && init?.method === method) {
      return Response.json({ ok: true, pinned });
    }
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  const history = showPage();
  await vi.waitFor(() => expect(within(sidebar()).getByRole("img", { name: "2 items" })).toBeTruthy());
  expect(Boolean(pinnedLink("Remote budget"))).toBe(initiallyPinned);

  const picker = within(sidebar()).getByRole<HTMLSelectElement>("combobox", { name: "Gateway" });
  picker.value = "Mac-Studio";
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(within(sidebar()).getByRole("img", { name: "1 item" })).toBeTruthy());
  pin("Remote budget").click();
  await vi.waitFor(() => {
    expect(pin("Remote budget").getAttribute("aria-label")).toBe(nextAction);
    expect(pin("Remote budget").getAttribute("aria-disabled")).toBeNull();
  });

  const callsBeforeNavigation = request.mock.calls.length;
  history.set({ value: "/remote-dashboards/Mac-Studio/another-dashboard" });
  await vi.waitFor(() => expect(getByRole(root, "heading", { name: "Remote dashboard" })).toBeTruthy());
  expect(pinnedLink("Remote budget")?.getAttribute("href")).toBe(pinned ? "/remote-dashboards/Mac-Studio/budget" : undefined);
  expect(pinnedLink("Local budget")).toBeTruthy();
  expect(request.mock.calls).toHaveLength(callsBeforeNavigation);
});

it("shows the default avatar on a row from an agent without an avatar", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (input === "/api/agents") return Response.json([{ id: "a", name: "Agent" }]);
    if (input === "/api/dashboards") return Response.json({ owned: [{ ...row("Own", true), agentId: "a" }], shared: [] });
    throw new Error(`Unexpected request: ${input}`);
  }));
  showPage();
  await vi.waitFor(() => expect(defaultAvatarSources(dashboard("Own"))).toContain(defaultAvatarUrl("a")));
});

it("shows local dashboards immediately and merges linked rows when they arrive", async () => {
  let answerRemote!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((input: string) => {
    if (input === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [{ name: "Mac-Studio" }] }));
    if (input === "/api/agents") return Promise.resolve(Response.json([]));
    if (input === "/api/dashboards") return Promise.resolve(Response.json({ owned: [{ ...row("Local budget", true), pinned: true }], shared: [] }));
    if (input === "/api/relay/gateways/Mac-Studio/api/dashboards") return new Promise<Response>((resolve) => { answerRemote = resolve; });
    throw new Error(`Unexpected request: ${input}`);
  }));
  showPage();
  await vi.waitFor(() => expect(dashboard("Local budget").textContent).toContain("This computer"));
  expect(queryByRole(root, "status", { name: "Loading" })).toBeNull();
  const shortcut = pinnedLink("Local budget")!;
  shortcut.focus();
  answerRemote(Response.json({ owned: [{ ...row("Team budget", true), agentId: "agent@Mac-Studio" }], shared: [] }));
  await vi.waitFor(() => expect(dashboard("Team budget").textContent).toContain("Mac-Studio"));
  expect(document.activeElement).toBe(shortcut);
  expect(titles()).toEqual(["Local budget", "Team budget"]);
});

it("keeps category and gateway in history and loads only local dashboards for _local", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("scrollTo", () => {});
  const request = vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Mac-Studio" }] });
    if (input === "/api/relay/gateways/Mac-Studio/api/capabilities") return Response.json({ version: 2, multiUser: true, extensions: {}, agents: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    if (input === "/api/relay/gateways/Mac-Studio/api/dashboards") {
      return Response.json({ owned: [], shared: [{ ...row("Team budget", false), agentId: "agent@Mac-Studio" }] });
    }
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  const history = createMemoryHistory();
  history.set({ value: "/dashboards?gateway=_local", replace: true });
  dispose = render(() => <MemoryRouter history={history} root={(props) => <LeftNavShell>{props.children}</LeftNavShell>}>
    <Route path="/dashboards" component={Dashboards} />
  </MemoryRouter>, root);
  const nav = () => root.querySelector('nav[aria-label="Dashboards"]')!;
  const category = (text: string) => Array.from(nav().querySelectorAll("a")).find((link) => link.textContent?.startsWith(text))!;
  const picker = () => nav().querySelector<HTMLSelectElement>('select[aria-label="Gateway"]')!;
  await vi.waitFor(() => expect(picker().value).toBe("_local"));
  await vi.waitFor(() => expect(category("Your dashboards").querySelector('[aria-label="1 item"]')).toBeTruthy());
  expect(category("Your dashboards").getAttribute("aria-current")).toBe("page");
  expect([...picker().options].map(({ text }) => text)).toEqual(["All computers", "This computer", "Mac-Studio"]);
  expect(dashboard("Local budget").textContent).not.toContain("This computer");
  expect(request.mock.calls.some(([url]) => url.includes("/Mac-Studio/api/dashboards"))).toBe(false);
  await vi.waitFor(() => expect(category("Shared with me")).toBeDefined());
  category("Shared with me").click();
  await vi.waitFor(() => expect(history.get()).toBe("/dashboards?view=shared&gateway=_local"));
  expect(category("Shared with me").getAttribute("aria-current")).toBe("page");
  expect(category("Shared with me").querySelector('[aria-label="0 items"]')).toBeTruthy();
  picker().value = "Mac-Studio";
  picker().dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(history.get()).toBe("/dashboards?view=shared&gateway=Mac-Studio"));
  await vi.waitFor(() => expect(dashboard("Team budget").textContent).toContain("Shared by Bob"));
  expect(dashboard("Team budget").textContent).not.toContain("Mac-Studio");
  history.back();
  await vi.waitFor(() => expect(picker().value).toBe("_local"));
  expect(category("Shared with me").getAttribute("aria-current")).toBe("page");
});

it.each(["500 response", "timeout"])("retries only the failed gateway after a %s, keeping local rows and withholding partial counts", async (failure) => {
  vi.useFakeTimers();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Request timed out", "TimeoutError")), milliseconds);
    return controller.signal;
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("scrollTo", () => {});
  let remoteAttempts = 0;
  let finishRetry!: (response: Response) => void;
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Mac-Studio" }] });
    if (input === "/api/relay/gateways/Mac-Studio/api/capabilities") return Response.json({ version: 2, multiUser: true, extensions: {}, agents: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    if (input === "/api/relay/gateways/Mac-Studio/api/dashboards") {
      if (++remoteAttempts === 1) {
        if (failure === "500 response") return new Response(null, { status: 500 });
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        });
      }
      return new Promise<Response>((resolve) => { finishRetry = resolve; });
    }
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  const history = createMemoryHistory();
  history.set({ value: "/dashboards" });
  dispose = render(() => <MemoryRouter history={history} root={(props) => <LeftNavShell>{props.children}</LeftNavShell>}>
    <Route path="/dashboards" component={Dashboards} />
  </MemoryRouter>, root);
  const warning = () => root.querySelector('[role="alert"]');
  const retry = () => getByRole(root, "button", { name: /^Retry/ }) as HTMLButtonElement;
  const counts = () => root.querySelectorAll('nav[aria-label="Dashboards"] [role="img"]');
  await vi.advanceTimersByTimeAsync(0);
  expect(dashboard("Local budget")).toBeTruthy();
  expect(counts()).toHaveLength(0);
  if (failure === "timeout") await vi.advanceTimersByTimeAsync(15_000);
  await vi.waitFor(() => expect(warning()?.textContent).toContain("Couldn’t load dashboards from Mac-Studio. The other gateways loaded."));
  expect(dashboard("Local budget")).toBeTruthy();
  expect(counts()).toHaveLength(0);
  expect(retry().textContent).toBe("Retry");
  retry().click();
  expect(retry().disabled).toBe(true);
  expect(dashboard("Local budget")).toBeTruthy();
  finishRetry(Response.json({ owned: [{ ...row("Team budget", true), agentId: "agent@Mac-Studio" }], shared: [] }));
  await vi.waitFor(() => expect(dashboard("Team budget")).toBeTruthy());
  expect(warning()).toBeNull();
  expect(Array.from(counts(), (count) => count.getAttribute("aria-label"))).toEqual(["2 items", "0 items"]);
  expect(request.mock.calls.filter(([url]) => url === "/api/dashboards")).toHaveLength(1);
  expect(remoteAttempts).toBe(2);
});

it("keeps cached unclaimed dashboards in the sidebar count after pinning and a failed scope reload", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("scrollTo", () => {});
  const remote = "/api/relay/gateways/Mac-Studio/api/dashboards";
  const legacy: DashboardRow = { ...row("legacy", false), title: "Legacy budget", legacy: true, ownerName: null, shared: false };
  let localCalls = 0;
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Mac-Studio" }] });
    if (input === "/api/relay/gateways/Mac-Studio/api/capabilities") return Response.json({ version: 2, multiUser: true, extensions: {}, agents: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") {
      if (++localCalls === 1) return Response.json({ owned: [{ ...row("Owned", true), title: "Owned" }], shared: [], unclaimed: [legacy] });
      return new Response(null, { status: 500 });
    }
    if (input === "/api/dashboards/Owned/pin" && init?.method === "PUT") return Response.json({ ok: true, pinned: true });
    if (input === remote) return Response.json({ owned: [], shared: [], unclaimed: [] });
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  const history = showPage("/dashboards?gateway=_local");
  await vi.waitFor(() => expect(dashboard("Legacy budget")).toBeTruthy());
  await vi.waitFor(() => expect(within(sidebar()).getByRole("img", { name: "2 items" })).toBeTruthy());
  pin("Owned").click();
  await vi.waitFor(() => expect(pin("Owned").getAttribute("aria-label")).toBe("Unpin"));
  history.set({ value: "/dashboards" });
  await vi.waitFor(() => expect(root.textContent).toContain("Couldn’t load dashboards from This computer."));
  await vi.waitFor(() => expect(within(sidebar()).getByRole("img", { name: "2 items" })).toBeTruthy());
});

it("keeps the sidebar counts and pins from the last good load while the list reloads or a gateway is down", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("scrollTo", () => {});
  let remote: "ok" | "slow" | "down" = "ok";
  let discovering = false;
  let finishDiscovery: (() => void) | undefined;
  let releaseRemote!: () => void;
  const remoteData = { owned: [{ ...row("Team budget", true), agentId: "agent@Mac-Studio", pinned: true }], shared: [] };
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") {
      const gateways = { gateways: [{ name: "Mac-Studio" }] };
      if (discovering) return new Promise<Response>((resolve) => { finishDiscovery = () => resolve(Response.json(gateways)); });
      return Response.json(gateways);
    }
    if (input === "/api/relay/gateways/Mac-Studio/api/capabilities") return Response.json({ version: 2, multiUser: true, extensions: {}, agents: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    if (input === "/api/relay/gateways/Mac-Studio/api/dashboards") {
      if (remote === "down") return new Response(null, { status: 500 });
      if (remote === "slow") return new Promise<Response>((resolve) => { releaseRemote = () => resolve(Response.json(remoteData)); });
      return Response.json(remoteData);
    }
    throw new Error(`Unexpected request: ${input}`);
  }));
  const history = showPage();
  const counts = () => Array.from(root.querySelectorAll('nav[aria-label="Dashboards"] [role="img"]'), (count) => count.getAttribute("aria-label"));
  await vi.waitFor(() => expect(counts()).toEqual(["2 items", "0 items"]));
  expect(pinnedLink("Team budget")).toBeTruthy();

  remote = "slow";
  history.set({ value: "/remote-gateways" });
  await vi.waitFor(() => expect(root.textContent).toContain("Links"));
  discovering = true;
  history.set({ value: "/dashboards" });
  await vi.waitFor(() => expect(finishDiscovery).toBeDefined());
  expect(counts()).toEqual(["2 items", "0 items"]);
  expect(pinnedLink("Team budget")).toBeTruthy();
  discovering = false;
  finishDiscovery?.();
  await vi.waitFor(() => expect(releaseRemote).toBeDefined());
  expect(counts()).toEqual(["2 items", "0 items"]);
  expect(pinnedLink("Team budget")).toBeTruthy();
  releaseRemote();

  remote = "down";
  history.set({ value: "/remote-gateways" });
  await vi.waitFor(() => expect(root.textContent).toContain("Links"));
  history.set({ value: "/dashboards" });
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t load dashboards from Mac-Studio"));
  expect(counts()).toEqual(["2 items", "0 items"]);
  expect(pinnedLink("Team budget")).toBeTruthy();
});

it("opens the row actions from the keyboard, restores focus, and reserves owner actions for owners", async () => {
  vi.stubGlobal("scrollTo", () => {});
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({
      owned: [row("Budget", true)], shared: [row("Team report", false)],
    });
    throw new Error(`Unexpected request: ${input}`);
  }));
  const history = createMemoryHistory();
  history.set({ value: "/dashboards" });
  dispose = render(() => <MemoryRouter history={history}>
    <Route path="/dashboards" component={Dashboards} />
  </MemoryRouter>, root);
  const more = (title: string) => getByRole(root, "button", { name: `More actions for ${title}` });
  const items = () => within(getByRole(root, "menu")).getAllByRole("menuitem");
  await vi.waitFor(() => expect(more("Budget").getAttribute("aria-expanded")).toBe("false"));
  const button = more("Budget");
  button.focus();
  button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(items().map((item) => item.textContent?.trim())).toEqual(["Open in new tab", "Copy link", "Manage access…", "Delete"]);
  expect(document.activeElement).toBe(items()[0]);
  items()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(queryByRole(root, "menu")).toBeNull();
  expect(document.activeElement).toBe(button);
  button.click();
  getByRole(root, "heading", { name: "Your dashboards" }).dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  expect(queryByRole(root, "menu")).toBeNull();
  history.set({ value: "/dashboards?view=shared", scroll: false });
  await vi.waitFor(() => expect(more("Team report")).toBeTruthy());
  more("Team report").click();
  expect(items().map((item) => item.textContent?.trim())).toEqual(["Open in new tab", "Copy link"]);
});

it("shows the linked agent's avatar and opens pinned rows through the same targets as the page", async () => {
  const avatar = "/api/agents/assistant%40east/avatar?v=distinct-remote-avatar";
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }] });
    if (input === "/api/agents") return Response.json([
      { id: "assistant", name: "Local Assistant", avatar: "/local.png" },
      { id: "assistant@east", name: "Remote Assistant", avatar },
    ]);
    if (input === "/api/dashboards") return Response.json({ owned: [], shared: [] });
    if (input === "/api/relay/gateways/east/api/dashboards") return Response.json({
      owned: [
        { ...row("report", true), agentId: "assistant@east", pinned: true, chatHref: "/chat/assistant?session=review" },
        { ...row("by-week", true), agentId: "assistant@east", pinned: true, params: ["week"], chatHref: "/chat/assistant" },
        { ...row("detached", true), agentId: "assistant@east", pinned: true, params: ["week"] },
      ], shared: [],
    });
    throw new Error(`Unexpected request: ${input}`);
  }));
  showPage();
  await vi.waitFor(() => expect(pinnedLink("report")?.querySelector("img")?.getAttribute("src")).toBe(avatar));
  expect(within(dashboard("report")).getByRole("link", { name: "report" }).getAttribute("href")).toBe("/remote-dashboards/east/report");
  expect(pinnedLink("report")?.getAttribute("href")).toBe("/remote-dashboards/east/report");
  expect(pinnedLink("report")?.getAttribute("target")).toBeNull();
  expect(dashboard("report").querySelector("img")?.getAttribute("src")).toBe(avatar);
  expect(within(dashboard("report")).getByRole("link", { name: "Ask Agent" }).getAttribute("href"))
    .toBe("/chat/assistant%40east?session=review&dashboard=report");
  expect(within(dashboard("by-week")).getByRole("link", { name: "Ask Agent" }).getAttribute("href"))
    .toBe("/chat/assistant%40east?dashboard=by-week&new=1");
  expect(within(dashboard("detached")).queryByRole("link", { name: "Ask Agent" })).toBeNull();
  for (const title of ["by-week", "detached"]) {
    expect(within(dashboard(title)).getByRole("link", { name: title }).getAttribute("href")).toBe(`/remote-dashboards/east/${title}`);
    expect(pinnedLink(title)?.getAttribute("href")).toBe(`/remote-dashboards/east/${title}`);
  }
});

it("re-reads configured gateway names after linking and disconnecting without a reload", async () => {
  let linked = false;
  const request = vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: linked ? [{ name: "Mac-Studio" }] : [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    if (input === "/api/relay/gateways/Mac-Studio/api/dashboards") {
      return Response.json({ owned: [{ ...row("Team budget", true), agentId: "agent@Mac-Studio" }], shared: [] });
    }
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  const history = showPage();
  const picker = () => within(sidebar()).queryByRole("combobox", { name: "Gateway" });
  await vi.waitFor(() => expect(dashboard("Local budget")).toBeTruthy());
  expect(picker()).toBeNull();
  history.set({ value: "/remote-gateways", scroll: false });
  await vi.waitFor(() => expect(root.textContent).toContain("Links"));
  linked = true;
  history.back();
  await vi.waitFor(() => expect(dashboard("Team budget")).toBeTruthy());
  expect(picker()).toBeTruthy();
  history.set({ value: "/remote-gateways", scroll: false });
  await vi.waitFor(() => expect(root.textContent).toContain("Links"));
  linked = false;
  history.back();
  await vi.waitFor(() => expect(picker()).toBeNull());
  expect(dashboard("Team budget")).toBeUndefined();
  expect(request.mock.calls.filter(([url]) => url === "/api/relay/gateways/Mac-Studio/api/dashboards")).toHaveLength(1);
});

it("offers Retry when the names request fails and makes no list call for an unknown gateway", async () => {
  let namesReady = false;
  const request = vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") {
      return namesReady ? Response.json({ gateways: [{ name: "east" }] }) : new Response(null, { status: 500 });
    }
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    if (input === "/api/relay/gateways/east/api/dashboards") return Response.json({ owned: [], shared: [] });
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  const history = showPage();
  await vi.waitFor(() => expect(getByRole(root, "alert").textContent).toContain("Could not read the linked gateways."));
  expect(dashboard("Local budget")).toBeTruthy();
  namesReady = true;
  getByRole(root, "button", { name: "Retry" }).click();
  await vi.waitFor(() => expect(within(sidebar()).getByRole("combobox", { name: "Gateway" })).toBeTruthy());
  const before = request.mock.calls.filter(([url]) => url.endsWith("/api/dashboards")).length;
  history.set({ value: "/dashboards?gateway=missing", scroll: false });
  await vi.waitFor(() => expect(getByRole(root, "alert").textContent).toContain('The gateway "missing" is not linked.'));
  expect(dashboard("Local budget")).toBeUndefined();
  expect(request.mock.calls.filter(([url]) => url.endsWith("/api/dashboards"))).toHaveLength(before);
});

it("keeps a navigation-scoped local request alive as the gateway list resolves", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/relay/gateways/east/api/dashboards") return Response.json({ owned: [], shared: [] });
    if (input === "/api/dashboards") return new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      setTimeout(() => resolve(Response.json({ owned: [row("Local budget", true)], shared: [] })), 10);
    });
    throw new Error(`Unexpected request: ${input}`);
  }));
  const history = createMemoryHistory();
  history.set({ value: "/dashboards" });
  dispose = render(() => <MemoryRouter history={history}>
    <Route path="/dashboards" component={() => <PageNavigationContext.Provider value={() => true}>
      <Dashboards />
    </PageNavigationContext.Provider>} />
  </MemoryRouter>, root);
  await vi.waitFor(() => expect(dashboard("Local budget")).toBeTruthy());
  history.set({ value: "/dashboards?gateway=_local", scroll: false });
  await vi.waitFor(() => {
    expect(dashboard("Local budget")?.textContent).toContain("Local budget");
    expect(dashboard("Local budget")?.textContent).not.toContain("This computer");
  });
  expect(queryByRole(root, "alert")).toBeNull();
});

it("re-reads names on a new visit while the previous visit’s names request is pending", async () => {
  vi.useFakeTimers();
  let attempts = 0;
  let finishOld!: (value: Response) => void;
  const initialNames = new Promise<Response>((resolve) => { finishOld = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") {
      if (++attempts <= 2) return initialNames.then((response) => response.clone());
      return Response.json({ gateways: [{ name: "Mac-Studio" }] });
    }
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [row("Local budget", true)], shared: [] });
    if (input === "/api/relay/gateways/Mac-Studio/api/dashboards") {
      return Response.json({ owned: [{ ...row("Team budget", true), agentId: "agent@Mac-Studio" }], shared: [] });
    }
    throw new Error(`Unexpected request: ${input}`);
  }));
  const history = showPage();
  await vi.advanceTimersByTimeAsync(0);
  expect(dashboard("Local budget")).toBeTruthy();
  expect(within(sidebar()).queryByRole("combobox", { name: "Gateway" })).toBeNull();
  history.set({ value: "/remote-gateways", scroll: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(root.textContent).toContain("Links");
  history.back();
  await vi.advanceTimersByTimeAsync(0);
  expect(dashboard("Team budget")).toBeTruthy();
  finishOld(Response.json({ gateways: [] }));
  await vi.advanceTimersByTimeAsync(0);
  expect(within(sidebar()).getByRole("option", { name: "Mac-Studio" })).toBeTruthy();
  expect(dashboard("Team budget")).toBeTruthy();
});

const dashboardsFetch = (lists: { owned?: DashboardRow[]; shared?: DashboardRow[] }, extra: Record<string, () => Response | Promise<Response>> = {}) =>
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: lists.owned ?? [], shared: lists.shared ?? [] });
    if (extra[input]) return extra[input]();
    throw new Error(`Unexpected request: ${input}`);
  }));

it("groups dashboards newest first with a one-line meta, and links the whole row to the dashboard view even when it takes inputs", async () => {
  const remote = "/api/relay/gateways/Mac-Studio/api/dashboards";
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [{ name: "Mac-Studio" }] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json({ owned: [
      { ...row("old", true), title: "Portfolio drift", agentName: "Ray", agentId: "ray", params: ["account", "year"], updatedAt: new Date(2020, 2, 5, 10, 0).toISOString() },
      { ...row("fresh", true), title: "Quota use", agentName: "Pif", updatedAt: new Date().toISOString() },
      { ...row("undated", true), title: "Scratch", agentName: "Pif" },
    ], shared: [] });
    if (input === remote) return Response.json({ owned: [], shared: [] });
    if (input === "/api/dashboards/recipients") return Response.json({ users: [] });
    throw new Error(`Unexpected request: ${input}`);
  }));
  showPage();
  await vi.waitFor(() => expect(dashboard("Quota use")).toBeTruthy());
  expect(titles()).toEqual(["Quota use", "Portfolio drift", "Scratch"]);
  expect(Array.from(getByRole(root, "main").querySelectorAll("h3"), (heading) => heading.textContent)).toEqual(["Today", "March 2020", "Earlier"]);
  expect(dashboard("Quota use").textContent).toMatch(/Pif · Owned by you · Today, \d{1,2}:\d{2} [AP]M · This computer/);
  expect(dashboard("Portfolio drift").textContent).toContain("Ray · Owned by you · Mar 5, 2020, 10:00 AM · This computer · Needs account, year");
  expect(dashboard("Scratch").textContent).toContain("Pif · Owned by you · This computer");
  expect(within(dashboard("Portfolio drift")).getByRole("link", { name: "Portfolio drift" }).getAttribute("href")).toBe("/dashboards/old");
});

it("narrows the list by search text and by pressed agent chips, and clears both from the no-match line", async () => {
  dashboardsFetch({ owned: [
    { ...row("a", true), title: "Spending by month", agentId: "pif", agentName: "Pif" },
    { ...row("b", true), title: "Portfolio drift", agentId: "ray", agentName: "Ray" },
    { ...row("c", true), title: "Disk cleanup", agentId: "iris", agentName: "Iris" },
  ] });
  showPage();
  await vi.waitFor(() => expect(dashboard("Disk cleanup")).toBeTruthy());
  const toolbar = () => getByRole(root, "main");
  const chip = (name: RegExp) => within(toolbar()).getByRole("button", { name });
  expect(chip(/^Pif 1$/)).toBeTruthy();

  chip(/^Ray/).click();
  chip(/^Iris/).click();
  expect(titles()).toEqual(["Portfolio drift", "Disk cleanup"]);
  expect(chip(/^Ray/).getAttribute("aria-pressed")).toBe("true");

  const search = getByRole(toolbar(), "searchbox", { name: "Search dashboards" }) as HTMLInputElement;
  search.value = "  DISK ";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(titles()).toEqual(["Disk cleanup"]);
  expect(chip(/^Ray 1$/)).toBeTruthy();

  search.value = "invoice";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(root.textContent).toContain("No dashboards match “invoice”.");
  getByRole(toolbar(), "button", { name: "Clear filters" }).click();
  expect(titles()).toEqual(["Spending by month", "Portfolio drift", "Disk cleanup"]);
  expect(search.value).toBe("");
  expect(chip(/^Ray/).getAttribute("aria-pressed")).toBe("false");
});

it("clears a pressed agent when its last dashboard is removed, even if a new dashboard from that agent arrives", async () => {
  const spending = { ...row("spending", true), agentId: "pif", agentName: "Pif" };
  const portfolio = { ...row("portfolio", true), agentId: "ray", agentName: "Ray" };
  const lists = { owned: [spending, portfolio] };
  dashboardsFetch(lists, {
    "/api/dashboards/portfolio": () => {
      lists.owned = [spending, { ...portfolio, id: "forecast", title: "forecast" }];
      return Response.json({ ok: true });
    },
  });
  showPage();
  await vi.waitFor(() => expect(dashboard("portfolio")).toBeTruthy());
  const ray = () => getByRole(root, "button", { name: "Ray 1" });
  ray().click();
  expect(titles()).toEqual(["portfolio"]);
  clickItem("portfolio", "Delete");
  within(deleteDialog("portfolio")).getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(dashboard("forecast")).toBeTruthy());
  expect(ray().getAttribute("aria-pressed")).toBe("false");
  expect(titles()).toEqual(["spending", "forecast"]);
});

it("keeps keyboard focus on a chip after pressing it", async () => {
  dashboardsFetch({ owned: [
    { ...row("a", true), title: "Spending by month", agentId: "pif", agentName: "Pif" },
    { ...row("b", true), title: "Portfolio drift", agentId: "ray", agentName: "Ray" },
  ] });
  showPage();
  await vi.waitFor(() => expect(dashboard("Portfolio drift")).toBeTruthy());
  const ray = getByRole(root, "button", { name: /^Ray/ });
  ray.focus();
  ray.click();
  expect(titles()).toEqual(["Portfolio drift"]);
  expect(document.activeElement).toBe(getByRole(root, "button", { name: /^Ray/ }));
});

it("keeps keyboard focus on the Pin button after pinning a row", async () => {
  dashboardsFetch({ owned: [row("a", true)] }, { "/api/dashboards/a/pin": () => Response.json({ ok: true, pinned: true }) });
  showPage();
  await vi.waitFor(() => expect(dashboard("a")).toBeTruthy());
  pin("a").focus();
  pin("a").click();
  await vi.waitFor(() => expect(pin("a").getAttribute("aria-pressed")).toBe("true"));
  expect(document.activeElement).toBe(pin("a"));
});

it("hides the agent chips when one agent built every dashboard", async () => {
  dashboardsFetch({ owned: [row("a", true), row("b", true)] });
  showPage();
  await vi.waitFor(() => expect(dashboard("a")).toBeTruthy());
  expect(within(getByRole(root, "main")).queryAllByRole("button", { name: /^Agent/ })).toHaveLength(0);
});

it("shows four skeleton rows while loading, then an empty state that opens the main agent's chat", async () => {
  let answer!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((input: string) => {
    if (input === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [] }));
    if (input === "/api/agents") return Promise.resolve(Response.json([]));
    if (input === "/api/me/main-agent") return Promise.resolve(Response.json({ mainAgentId: "pif", accessible: true, pickerDismissedAt: null }));
    if (input === "/api/dashboards") return new Promise<Response>((resolve) => { answer = resolve; });
    throw new Error(`Unexpected request: ${input}`);
  }));
  const history = showPage();
  await vi.waitFor(() => expect(getByRole(root, "status", { name: "Loading" })).toBeTruthy());
  expect(queryByRole(root, "searchbox")).toBeNull();
  answer(Response.json({ owned: [], shared: [] }));
  await vi.waitFor(() => expect(getByRole(root, "heading", { name: "No dashboards yet" })).toBeTruthy());
  expect(root.textContent).toContain("Ask any agent in chat: “Build me a dashboard of my spending by month.” It shows up here, with live data.");
  expect(queryByRole(root, "searchbox")).toBeNull();
  getByRole(root, "button", { name: "Open a chat" }).click();
  await vi.waitFor(() => expect(history.get()).toBe("/chat/pif"));
});

it("opens the Chats home from the empty state when no main agent is set", async () => {
  dashboardsFetch({}, { "/api/me/main-agent": () => Response.json({ mainAgentId: null, accessible: false, pickerDismissedAt: null }) });
  const history = showPage();
  await vi.waitFor(() => expect(getByRole(root, "button", { name: "Open a chat" })).toBeTruthy());
  getByRole(root, "button", { name: "Open a chat" }).click();
  await vi.waitFor(() => expect(history.get()).toBe("/"));
});

it("says nothing is shared yet, without a button, on an empty Shared with me", async () => {
  dashboardsFetch({});
  showPage("/dashboards?view=shared");
  await vi.waitFor(() => expect(getByRole(root, "heading", { name: "Nothing shared with you yet" })).toBeTruthy());
  expect(root.textContent).toContain("When someone shares a dashboard with you, it shows here.");
  expect(within(getByRole(root, "main")).queryAllByRole("button")).toHaveLength(0);
});

it("confirms a delete with the row's title and what goes with it, then removes the row and its pin", async () => {
  let deleted = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards" && init?.method === "DELETE") return Response.json({});
    if (input === "/api/dashboards") return Response.json({ owned: deleted ? [] : [{ ...row("budget", true), title: "Budget", pinned: true }], shared: [] });
    if (input === "/api/dashboards/budget" && init?.method === "DELETE") { deleted = true; return Response.json({ ok: true }); }
    throw new Error(`Unexpected request: ${input}`);
  }));
  showPage();
  await vi.waitFor(() => expect(pinnedLink("Budget")).toBeTruthy());
  clickItem("Budget", "Delete");
  expect(deleteDialog("Budget").textContent).toContain("Its published page and history go too. Shared databases are kept. This can’t be undone.");
  within(deleteDialog("Budget")).getByRole("button", { name: "Delete" }).click();
  await vi.waitFor(() => expect(dashboard("Budget")).toBeUndefined());
  expect(pinnedLink("Budget")).toBeNull();
});

it("opens a dashboard's published page in a new tab and copies its absolute link with a toast", async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  dashboardsFetch({ owned: [{ ...row("budget", true), title: "Budget" }] });
  showPage();
  await vi.waitFor(() => expect(dashboard("Budget")).toBeTruthy());
  clickItem("Budget", "Copy link");
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/d/budget`));
  await vi.waitFor(() => expect(document.body.textContent).toContain("Link copied"));
  clickItem("Budget", "Open in new tab");
  expect(open).toHaveBeenCalledWith("/d/budget", "_blank", "noopener,noreferrer");
});

it("shows who a dashboard is shared with from the gateway's recipients, falling back to a head count", async () => {
  const users = [{ id: "u1", name: "Audrey", email: "a@x" }, { id: "u2", name: "Sam", email: "s@x" }, { id: "u3", name: "Dana", email: "d@x" }];
  const shared = (id: string, ids: string[]) => ({ ...row(id, true), title: id, shares: ids.map((userId) => ({ kind: "user" as const, id: userId, mode: "read" as const })) });
  dashboardsFetch({ owned: [
    { ...row("private", true), title: "private" }, shared("one", ["u1"]), shared("two", ["u1", "u2"]), shared("three", ["u1", "u2", "u3"]),
    { ...row("everyone", true), title: "everyone", shares: [{ kind: "all", mode: "read" }] },
  ] }, { "/api/dashboards/recipients": () => Response.json({ users }) });
  showPage();
  await vi.waitFor(() => expect(dashboard("one").textContent).toContain("Audrey"));
  expect(dashboard("private").textContent).toContain("Private");
  expect(dashboard("two").textContent).toContain("Audrey, Sam");
  expect(dashboard("three").textContent).toContain("Audrey +2");
  expect(dashboard("everyone").textContent).toContain("Everyone");
});

it("counts people until the recipients load, and keeps counting when they fail", async () => {
  dashboardsFetch({ owned: [{ ...row("one", true), title: "one", shares: [{ kind: "user", id: "u1", mode: "read" }] },
    { ...row("two", true), title: "two", shares: [{ kind: "user", id: "u1", mode: "read" }, { kind: "user", id: "u2", mode: "write" }] }] },
  { "/api/dashboards/recipients": () => new Response(null, { status: 500 }) });
  showPage();
  await vi.waitFor(() => expect(dashboard("one").textContent).toContain("1 person"));
  expect(dashboard("two").textContent).toContain("2 people");
});

it("tells a recipient who shared the dashboard and whether they can view or edit it", async () => {
  dashboardsFetch({ shared: [
    { ...row("view", false), title: "view", mode: "read", ownerName: "Audrey" },
    { ...row("edit", false), title: "edit", mode: "write", ownerName: "Audrey" },
  ] });
  showPage("/dashboards?view=shared");
  await vi.waitFor(() => expect(dashboard("view")).toBeTruthy());
  expect(dashboard("view").textContent).toContain("Agent · Shared by Audrey");
  expect(dashboard("view").textContent).toContain("Can view");
  expect(dashboard("edit").textContent).toContain("Can edit");
  more("edit").click();
  expect(within(getByRole(root, "menu")).queryByRole("menuitem", { name: "Delete" })).toBeNull();
});

it("lists an unclaimed dashboard in Your dashboards, shows Claim… without Pin or Delete, and claims it in single-user mode", async () => {
  setCapabilitiesForTests({ multiUser: false });
  const legacy: DashboardRow = { ...row("legacy", false), title: "Legacy budget", legacy: true, ownerName: null, shared: false, chatHref: null };
  const claimed: DashboardRow = { ...row("legacy", true), title: "Legacy budget", ownerName: "You", chatHref: null };
  let done = false;
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (input === "/api/agents") return Response.json([]);
    if (input === "/api/dashboards") return Response.json(done ? { owned: [claimed], shared: [] } : { owned: [], shared: [], unclaimed: [legacy] });
    if (input === "/api/dashboards/legacy/claim" && init?.method === "POST") { done = true; return Response.json({ dashboard: claimed }); }
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  showPage();
  await vi.waitFor(() => expect(dashboard("Legacy budget")).toBeTruthy());
  expect(dashboard("Legacy budget").textContent).toContain("Not claimed");
  expect(within(sidebar()).getByRole("img", { name: "1 item" })).toBeTruthy();
  expect(within(dashboard("Legacy budget")).queryByRole("button", { name: /Pin/ })).toBeNull();
  more("Legacy budget").click();
  expect(within(getByRole(root, "menu")).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Open in new tab", "Copy link", "Claim…"]);
  item("Claim…").click();
  const dialog = getByRole(document.body, "alertdialog", { name: "Claim “Legacy budget”?" });
  expect(dialog.textContent).toContain("This publishes the current HTML and makes you its owner.");
  expect(within(dialog).getByRole("button", { name: "Claim dashboard" })).toBeTruthy();
  within(dialog).getByRole("button", { name: "Claim dashboard" }).click();
  await vi.waitFor(() => expect(queryByRole(document.body, "alertdialog")).toBeNull());
  expect(request.mock.calls.some(([url, init]) => url === "/api/dashboards/legacy/claim" && init?.method === "POST")).toBe(true);
  expect(within(dashboard("Legacy budget")).getByRole("button", { name: "Pin" })).toBeTruthy();
  more("Legacy budget").click();
  expect(within(getByRole(root, "menu")).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Open in new tab", "Copy link", "Delete"]);
});

it("shows the multi-user Claim dialog, keeps its busy label and error, and claims a linked dashboard through its gateway", async () => {
  setCapabilitiesForTests({ multiUser: true, user: { id: "alice", role: "superadmin" } });
  const remote = "/api/relay/gateways/Mac-Studio/api/dashboards";
  const legacy: DashboardRow = { ...row("legacy", false), title: "Remote legacy", legacy: true, ownerName: null, shared: false, agentId: "agent@Mac-Studio", chatHref: "/chat/agent%40Mac-Studio?dashboard=legacy&new=1" };
  const claimed: DashboardRow = { ...legacy, isOwner: true, legacy: false, ownerName: "Alice", mode: "write", shares: [] };
  let done = false;
  let fail = true;
  let finish!: (response: Response) => void;
  const request = vi.fn((input: string, init?: RequestInit) => {
    if (input === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [{ name: "Mac-Studio" }] }));
    if (input === "/api/relay/gateways/Mac-Studio/api/capabilities") return Promise.resolve(Response.json({ version: 2, multiUser: true, extensions: {}, agents: ["agent"], user: { id: "remote-alice", role: "superadmin" } }));
    if (input === "/api/agents") return Promise.resolve(Response.json([]));
    if (input === "/api/dashboards") return Promise.resolve(Response.json({ owned: [], shared: [], unclaimed: [] }));
    if (input === remote) return Promise.resolve(Response.json(done ? { owned: [claimed], shared: [], unclaimed: [] } : { owned: [], shared: [], unclaimed: [legacy] }));
    if (input === `${remote}/legacy/claim` && init?.method === "POST") {
      if (fail) { fail = false; return new Promise<Response>((resolve) => { finish = resolve; }); }
      done = true;
      return Promise.resolve(Response.json({ dashboard: claimed }));
    }
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", request);
  showPage();
  await vi.waitFor(() => expect(dashboard("Remote legacy")).toBeTruthy());
  expect(dashboard("Remote legacy").textContent).toContain("Not claimed");
  expect(within(dashboard("Remote legacy")).getByRole("link", { name: "Ask Agent" }).getAttribute("href")).toBe("/chat/agent%40Mac-Studio?dashboard=legacy&new=1");
  clickItem("Remote legacy", "Claim…");
  const dialog = getByRole(document.body, "alertdialog", { name: "Claim “Remote legacy”?" });
  expect(dialog.textContent).toContain("This publishes the current HTML and makes the dashboard private to you. Previous viewers lose access until you share it.");
  within(dialog).getByRole("button", { name: "Claim dashboard" }).click();
  await vi.waitFor(() => expect(within(dialog).getByRole("button", { name: "…" })).toBeTruthy());
  finish(Response.json({ error: "nope" }, { status: 409 }));
  await vi.waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("Dashboard request failed (409)"));
  expect(within(dialog).getByRole("button", { name: "Claim dashboard" })).toBeTruthy();
  within(dialog).getByRole("button", { name: "Claim dashboard" }).click();
  await vi.waitFor(() => expect(dashboard("Remote legacy").textContent).toContain("Owned by you"));
  expect(request.mock.calls.some(([url, init]) => url === `${remote}/legacy/claim` && init?.method === "POST")).toBe(true);
  expect(within(dashboard("Remote legacy")).getByRole("button", { name: "Pin" })).toBeTruthy();
});

it("shows the last rows, also of linked gateways, in the first frame of a return visit", async () => {
  let slow = false;
  vi.stubGlobal("fetch", vi.fn((input: string) => {
    if (slow) return new Promise<Response>(() => {});
    if (input === "/api/relay/gateways") return Promise.resolve(Response.json({ gateways: [{ name: "Mac-Studio" }] }));
    if (input === "/api/dashboards") return Promise.resolve(Response.json({ owned: [row("Local budget", true)], shared: [] }));
    if (input === "/api/relay/gateways/Mac-Studio/api/dashboards") {
      return Promise.resolve(Response.json({ owned: [{ ...row("Team budget", true), agentId: "agent@Mac-Studio" }], shared: [] }));
    }
    return Promise.resolve(Response.json([]));
  }));
  const history = showPage();
  await vi.waitFor(() => expect(titles()).toEqual(["Local budget", "Team budget"]));
  history.set({ value: "/remote-gateways" });
  await vi.waitFor(() => expect(root.textContent).toContain("Links"));
  slow = true;
  history.set({ value: "/dashboards" });
  await vi.waitFor(() => expect(getByRole(root, "main")).toBeTruthy());
  expect(titles()).toEqual(["Local budget", "Team budget"]);
  expect(queryByRole(root, "status", { name: "Loading" })).toBeNull();
});

describe("ownershipLabel", () => {
  const dashboard = { legacy: false, isOwner: false, shared: false, ownerName: "Alice" };

  it("says Owned by you for owners", () => {
    expect(ownershipLabel({ ...dashboard, isOwner: true })).toBe("Owned by you");
  });
  it("says Shared by owner for recipients the dashboard was shared to", () => {
    expect(ownershipLabel({ ...dashboard, shared: true })).toBe("Shared by Alice");
  });
  it("says Owned by owner for an admin who was not shared the dashboard", () => {
    expect(ownershipLabel(dashboard)).toBe("Owned by Alice");
  });
  it("says Not claimed for legacy dashboards", () => {
    expect(ownershipLabel({ ...dashboard, legacy: true, ownerName: null })).toBe("Not claimed");
  });
  it("names an unknown user when the gateway sends no owner", () => {
    expect(ownershipLabel({ ...dashboard, ownerName: null })).toBe("Owned by Unknown user");
  });
});
