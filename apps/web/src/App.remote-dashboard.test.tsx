// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, getByRole, getByTitle, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

const ID = "d".repeat(32);
const NEXT = "e".repeat(32);
const origin = window.location.origin;
const handleOf = (n: number) => String(n).padStart(43, "h");
const meta = { dashboardId: ID, agentId: "agent-7", canWrite: true, canEdit: true, chat: { sessionId: "sess-1" }, annotation: true };
const localReport = {
  id: ID, title: "Local report", agentId: "iris", agentName: "Iris",
  link: `http://localhost:4000/d/${ID}`, chatHref: `/chat/iris?session=review&dashboard=${ID}`,
  params: [], updatedAt: "2026-11-28T16:12:00Z", pinned: true,
};
const linkedReport = {
  ...localReport, title: "Linked report", agentId: "agent-7@east", agentName: "Ray",
  chatHref: "/chat/agent-7?session=from-list",
};

let root: HTMLDivElement;
let dispose: (() => void) | undefined;
let prepareBodies: Array<Record<string, unknown>>;
let hasAgentAccess: boolean;
class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 0;
  onopen?: () => void;
  constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
  send() {}
  close() { this.readyState = 3; }
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  prepareBodies = [];
  hasAgentAccess = true;
  history.replaceState({}, "", "/");
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/capabilities") return Response.json({ multiUser: false, extensions: [], agents: [], apps: { available: false }, version: "test" });
    if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }] });
    if (path === "/api/dashboards") return Response.json({ owned: [localReport], shared: [] });
    if (path === "/api/relay/gateways/east/api/capabilities") return Response.json({ version: 2, multiUser: true, extensions: {}, agents: [] });
    if (path === "/api/relay/gateways/east/api/dashboards") return Response.json({ owned: [], shared: [linkedReport] });
    if (path === "/api/relay/dashboard-views") {
      const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
      prepareBodies.push(body);
      const n = prepareBodies.length;
      return Response.json({
        handle: handleOf(n), instance: `instance-${n}`, shellUrl: `/api/relay/dashboard-views/${handleOf(n)}/shell`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(), gateway: body.gateway, dashboardId: body.dashboardId,
      }, { status: 201 });
    }
    if (path === "/api/relay/dashboard-views/read") {
      const dashboardId = prepareBodies.at(-1)!.dashboardId;
      return Response.json({
        expiresAt: new Date(Date.now() + 60_000).toISOString(), state: "delivered", gateway: "east", dashboardId,
        meta: { ...meta, dashboardId, chat: hasAgentAccess ? meta.chat : null, annotation: hasAgentAccess },
      });
    }
    return Response.json([]);
  }));
  root = document.createElement("div");
  document.body.append(root);
});
afterEach(() => {
  dispose?.();
  root.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

const shell = (title = "Linked report") => getByTitle(root, `${title} dashboard`) as HTMLIFrameElement;
const fromShell = (frame: HTMLIFrameElement, n: number, event: string, extra: Record<string, unknown> = {}) =>
  window.dispatchEvent(new MessageEvent("message", { data: { channel: "yoplai-shell", instance: `instance-${n}`, event, ...extra }, source: frame.contentWindow, origin }));

const dashboardBar = () => within(getByRole(root, "button", { name: "Toggle sidebar" }).closest("header")!);

it("opens a local dashboard in the app on a fresh visit", async () => {
  history.replaceState({}, "", `/dashboards/${ID}?week=3`);
  dispose = render(() => <App />, root);
  const bar = await waitFor(() => {
    const toolbar = dashboardBar();
    expect(toolbar.getByRole("heading", { name: "Local report", level: 1 })).toBeTruthy();
    return toolbar;
  });
  const page = within(getByRole(root, "main"));
  expect(bar.getByText(/^Iris · Updated /)).toBeTruthy();
  expect(bar.getByRole("link", { name: "Your dashboards" }).getAttribute("href")).toBe("/dashboards");
  expect(bar.getByRole("button", { name: "Unpin" }).getAttribute("aria-pressed")).toBe("true");
  expect(bar.getByRole("link", { name: "Ask Iris" }).getAttribute("href")).toBe(`/chat/iris?session=review&dashboard=${ID}`);
  const open = bar.getByRole("link", { name: "Open in new tab" });
  expect(open.getAttribute("href")).toBe(`http://localhost:4000/d/${ID}?week=3`);
  expect(open.getAttribute("target")).toBe("_blank");
  expect(open.getAttribute("rel")).toBe("noopener noreferrer");
  const frame = page.getByTitle("Local report dashboard");
  expect(frame.getAttribute("src")).toBe(`/d/${ID}?week=3`);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-forms allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox");
  expect(page.queryByRole("link", { name: "Open in browser" })).toBeNull();
});

it("asks for missing values before mounting a parameterized local dashboard", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => String(input) === "/api/dashboards"
    ? Promise.resolve(Response.json({ owned: [{ ...localReport, params: ["account", "start_date"] }], shared: [] }))
    : original(input, init));
  history.replaceState({}, "", `/dashboards/${ID}?account=Discarded&account=Acme&week=3&start_date=2026-12-01&start_date=`);
  dispose = render(() => <App />, root);
  const view = within(await waitFor(() => getByRole(root, "main")));
  await waitFor(() => expect(view.getByRole("heading", { name: "Pick the inputs" })).toBeTruthy());
  expect(view.queryByTitle("Local report dashboard")).toBeNull();
  expect((view.getByRole("textbox", { name: "Account" }) as HTMLInputElement).value).toBe("Acme");
  const show = view.getByRole("button", { name: "Show dashboard" }) as HTMLButtonElement;
  expect(show.disabled).toBe(true);
  fireEvent.input(view.getByRole("textbox", { name: "Start date" }), { target: { value: " 2026-12-17 " } });
  fireEvent.click(show);
  await waitFor(() => expect(view.getByTitle("Local report dashboard").getAttribute("src"))
    .toBe(`/d/${ID}?account=Acme&week=3&start_date=2026-12-17`));
  await waitFor(() => expect(location.search).toBe("?account=Acme&week=3&start_date=2026-12-17"));
});

it("opens a linked dashboard with Ask based on checked access and follows its history", async () => {
  history.replaceState({}, "", `/remote-dashboards/east/${ID}?week=3`);
  dispose = render(() => <App />, root);
  await waitFor(() => expect(prepareBodies).toHaveLength(1));
  expect(prepareBodies[0]).toMatchObject({ gateway: "east", dashboardId: ID, query: "week=3" });
  await waitFor(() => expect(shell().getAttribute("src")).toBe(`/api/relay/dashboard-views/${handleOf(1)}/shell`));
  const page = within(getByRole(root, "main"));
  const bar = dashboardBar();
  expect(bar.getByRole("heading", { name: "Linked report", level: 1 })).toBeTruthy();
  expect(bar.getByText(/^Ray · Updated .* · on east$/)).toBeTruthy();
  expect(bar.getByRole("link", { name: "Shared with me" }).getAttribute("href")).toBe("/dashboards?view=shared");
  const open = bar.getByRole("link", { name: "Open in new tab" });
  expect(open.getAttribute("href")).toBe(`/remote-dashboards/east/${ID}?week=3`);
  expect(open.getAttribute("target")).toBe("_blank");
  expect(open.getAttribute("rel")).toBe("noopener noreferrer");
  expect(bar.queryByRole("link", { name: "Ask Ray" })).toBeNull();
  expect(page.queryByRole("button", { name: "Copy link" })).toBeNull();
  // The address bar holds the public route only.
  expect(location.pathname + location.search).toBe(`/remote-dashboards/east/${ID}?week=3`);
  const frame = shell();
  fromShell(frame, 1, "renderer-loaded");
  fromShell(frame, 1, "renderer-ready");
  await waitFor(() => expect(bar.getByRole("link", { name: "Ask Ray" }).getAttribute("href")).toBe(`/chat/agent-7%40east?session=sess-1&dashboard=${ID}`));

  // A dashboard link of the same gateway moves the route and prepares a fresh view.
  fromShell(frame, 1, "link-request", { href: `${origin}/api/relay/dashboard-views/${NEXT}/?week=4` });
  await waitFor(() => expect(location.pathname + location.search).toBe(`/remote-dashboards/east/${NEXT}?week=4`));
  await waitFor(() => expect(prepareBodies).toHaveLength(2));
  expect(prepareBodies[1]).toMatchObject({ gateway: "east", dashboardId: NEXT, query: "week=4" });
  expect(queryByRole(root, "link", { name: /^Ask / })).toBeNull();
  await waitFor(() => expect(shell("Dashboard").getAttribute("src")).toContain(handleOf(2)));
  expect(shell("Dashboard")).not.toBe(frame);
  fromShell(shell("Dashboard"), 2, "renderer-loaded");
  fromShell(shell("Dashboard"), 2, "renderer-ready");
  await waitFor(() => expect(bar.getByRole("link", { name: "Ask agent" }).getAttribute("href"))
    .toBe(`/chat/agent-7%40east?session=sess-1&dashboard=${NEXT}`));

  // Back prepares a new view of the first dashboard. The old frame never returns.
  hasAgentAccess = false;
  history.back();
  await waitFor(() => expect(prepareBodies).toHaveLength(3));
  expect(prepareBodies[2]).toMatchObject({ dashboardId: ID, query: "week=3" });
  await waitFor(() => expect(shell().getAttribute("src")).toContain(handleOf(3)));
  fromShell(shell(), 3, "renderer-loaded");
  fromShell(shell(), 3, "renderer-ready");
  await waitFor(() => expect(page.queryByRole("progressbar")).toBeNull());
  expect(queryByRole(root, "link", { name: /^Ask / })).toBeNull();
});

it("marks only the open linked dashboard current on a cold visit with a same-ID local pin", async () => {
  history.replaceState({}, "", `/remote-dashboards/east/${ID}?gateway=_local&view=shared`);
  dispose = render(() => <App />, root);
  await waitFor(() => expect(prepareBodies[0]).toMatchObject({
    gateway: "east", dashboardId: ID, query: "gateway=_local&view=shared",
  }));
  const sidebar = within(getByRole(root, "navigation", { name: "Dashboards" }));
  await waitFor(() => expect((sidebar.getByRole("combobox", { name: "Gateway" }) as HTMLSelectElement).value).toBe(""));
  expect(sidebar.getByRole("link", { name: /^Your dashboards/ }).getAttribute("href")).toBe("/dashboards");
  expect((await sidebar.findByRole("link", { name: /^Shared with me/ })).getAttribute("href")).toBe("/dashboards?view=shared");
  await waitFor(() => expect(sidebar.getByRole("link", { name: "Linked report", current: "page" }).getAttribute("href"))
    .toBe(`/remote-dashboards/east/${ID}`));
  const local = sidebar.getByRole("link", { name: "Local report" });
  expect(local.getAttribute("href")).toBe(`/dashboards/${ID}`);
  expect(local.getAttribute("target")).toBeNull();
  expect(local.getAttribute("aria-current")).toBeNull();
  expect(sidebar.getAllByRole("link", { current: "page" })).toHaveLength(1);
});

it("follows list and pinned links in the same tab, and returns to the remembered list", async () => {
  history.replaceState({}, "", "/dashboards?gateway=_local");
  dispose = render(() => <App />, root);
  const open = await waitFor(() => getByRole(getByRole(root, "main"), "link", { name: "Local report" }));
  expect(open.getAttribute("href")).toBe(`/dashboards/${ID}`);
  expect(open.getAttribute("target")).toBeNull();
  fireEvent.click(open);
  await waitFor(() => expect(location.pathname).toBe(`/dashboards/${ID}`));
  const sidebar = within(getByRole(root, "navigation", { name: "Dashboards" }));
  const current = await waitFor(() => sidebar.getByRole("link", { name: "Local report", current: "page" }));
  expect(current.getAttribute("target")).toBeNull();
  expect((await sidebar.findByRole("link", { name: "Linked report" })).getAttribute("aria-current")).toBeNull();
  const back = dashboardBar().getByRole("link", { name: "Your dashboards" });
  expect(back.getAttribute("href")).toBe("/dashboards?gateway=_local");
  fireEvent.click(back);
  await waitFor(() => expect(location.pathname + location.search).toBe("/dashboards?gateway=_local"));
  fireEvent.click(await waitFor(() => sidebar.getByRole("link", { name: "Local report" })));
  await waitFor(() => expect(location.pathname).toBe(`/dashboards/${ID}`));
  history.back();
  await waitFor(() => expect(location.pathname + location.search).toBe("/dashboards?gateway=_local"));
});

it("removes the current pinned shortcut when an unpin finishes after opening its dashboard", async () => {
  const fetchApp = vi.mocked(fetch).getMockImplementation()!;
  let finishUnpin: (response: Response) => void = () => { throw new Error("Unpin request did not start"); };
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (input === `/api/dashboards/${ID}/pin` && init?.method === "DELETE") {
      return new Promise((resolve) => { finishUnpin = resolve; });
    }
    return fetchApp(input, init);
  });
  history.replaceState({}, "", "/dashboards?gateway=_local");
  dispose = render(() => <App />, root);
  const unpin = await waitFor(() => getByRole(getByRole(root, "main"), "button", { name: "Unpin" }));
  fireEvent.click(unpin);
  fireEvent.click(getByRole(getByRole(root, "main"), "link", { name: "Local report" }));
  const sidebar = within(getByRole(root, "navigation", { name: "Dashboards" }));
  await waitFor(() => expect(sidebar.getByRole("link", { name: "Local report", current: "page" })).toBeTruthy());
  finishUnpin(Response.json({ ok: true, pinned: false }));
  await waitFor(() => expect(sidebar.queryByRole("link", { name: "Local report" })).toBeNull());
  expect(getByRole(root, "heading", { name: "Local report", level: 1 })).toBeTruthy();
});

it("keeps the loading bar through the iframe load and shows it again on reload", async () => {
  const request = vi.mocked(fetch).getMockImplementation()!;
  let deliver: (response: Response) => void = () => { throw new Error("List request did not start"); };
  const pending = new Promise<Response>((resolve) => { deliver = resolve; });
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/dashboards" ? pending : request(input, init));
  history.replaceState({}, "", `/dashboards/${ID}`);
  dispose = render(() => <App />, root);
  const stage = within(await waitFor(() => getByRole(root, "main")));
  expect(stage.getByRole("progressbar", { name: "Loading Dashboard" })).toBeTruthy();
  expect(stage.queryByTitle("Dashboard dashboard")).toBeNull();
  deliver(Response.json({ owned: [localReport], shared: [] }));
  const frame = await waitFor(() => stage.getByTitle("Local report dashboard"));
  expect(stage.getByRole("progressbar", { name: "Loading Local report" })).toBeTruthy();
  expect(stage.queryByText("Loading dashboard…")).toBeNull();
  fireEvent.load(frame);
  await waitFor(() => expect(stage.queryByRole("progressbar")).toBeNull());
  fireEvent.click(dashboardBar().getByRole("button", { name: "More dashboard actions" }));
  fireEvent.click(dashboardBar().getByRole("menuitem", { name: "Reload" }));
  expect(stage.getByTitle("Local report dashboard")).not.toBe(frame);
  expect(stage.getByRole("progressbar", { name: "Loading Local report" })).toBeTruthy();
});

it("asks for values from a linked list row and submits them to the checked viewer", async () => {
  const request = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/relay/gateways/east/api/dashboards"
    ? Promise.resolve(Response.json({ owned: [], shared: [{ ...linkedReport, params: ["account"] }] }))
    : request(input, init));
  history.replaceState({}, "", "/dashboards?view=shared");
  dispose = render(() => <App />, root);
  const link = await waitFor(() => getByRole(getByRole(root, "main"), "link", { name: "Linked report" }));
  fireEvent.click(link);
  const account = await waitFor(() => getByRole(getByRole(root, "main"), "textbox", { name: "Account" }));
  expect(prepareBodies).toHaveLength(0);
  expect(dashboardBar().getByRole("link", { name: "Ask Ray" }).getAttribute("href")).toBe(`/chat/agent-7%40east?session=from-list&dashboard=${ID}`);
  fireEvent.input(account, { target: { value: "Checking & savings" } });
  fireEvent.click(getByRole(getByRole(root, "main"), "button", { name: "Show dashboard" }));
  await waitFor(() => expect(prepareBodies).toHaveLength(1));
  expect(prepareBodies[0]).toMatchObject({ gateway: "east", dashboardId: ID, query: "account=Checking+%26+savings" });
  expect(dashboardBar().queryByRole("link", { name: "Ask Ray" })).toBeNull();
});

it("retries a failed local list request without probing the dashboard iframe", async () => {
  const request = vi.mocked(fetch).getMockImplementation()!;
  let refused = true;
  vi.mocked(fetch).mockImplementation((input, init) => input === "/api/dashboards" && refused
    ? Promise.resolve(Response.json({}, { status: 503 }))
    : request(input, init));
  history.replaceState({}, "", `/dashboards/${ID}`);
  dispose = render(() => <App />, root);
  const alert = await waitFor(() => within(getByRole(root, "alert")));
  expect(alert.getByText("This computer couldn’t send this dashboard. Reload to try again.")).toBeTruthy();
  expect(within(getByRole(root, "main")).queryByTitle("Dashboard dashboard")).toBeNull();
  refused = false;
  fireEvent.click(alert.getByRole("button", { name: "Reload" }));
  await waitFor(() => expect(shell("Local report").getAttribute("src")).toBe(`/d/${ID}`));
  expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).startsWith("/d/"))).toBe(false);
});

it.each([
  { name: "multi-user owner", linked: true, owner: true, canManage: true },
  { name: "single-user owner", linked: false, owner: true, canManage: false },
  { name: "shared recipient", linked: true, owner: false, canManage: false },
])("shows the actions available to a $name and dismisses them with Escape", async ({ linked, owner, canManage }) => {
  const request = vi.mocked(fetch).getMockImplementation()!;
  const listPath = linked ? "/api/relay/gateways/east/api/dashboards" : "/api/dashboards";
  const report = { ...(linked ? linkedReport : localReport), isOwner: owner };
  vi.mocked(fetch).mockImplementation((input, init) => input === listPath
    ? Promise.resolve(Response.json({ owned: owner ? [report] : [], shared: owner ? [] : [report] }))
    : request(input, init));
  history.replaceState({}, "", linked ? `/remote-dashboards/east/${ID}` : `/dashboards/${ID}`);
  dispose = render(() => <App />, root);
  await waitFor(() => expect(dashboardBar().getByRole("heading", { name: report.title })).toBeTruthy());
  const more = dashboardBar().getByRole("button", { name: "More dashboard actions" });
  fireEvent.click(more);
  const menu = await dashboardBar().findByRole("menu");
  expect(!!within(menu).queryByRole("menuitem", { name: "Manage access…" })).toBe(canManage);
  expect(!!within(menu).queryByRole("menuitem", { name: "Delete" })).toBe(owner);
  expect(!!within(menu).queryByRole("separator")).toBe(owner);
  fireEvent.keyDown(menu, { key: "Escape" });
  expect(dashboardBar().queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(more);
});

it("copies the current values after a pin failure and can retry pinning", async () => {
  const request = vi.mocked(fetch).getMockImplementation()!;
  const pinMethods: string[] = [];
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (input === `/api/dashboards/${ID}/pin` && init?.method) {
      pinMethods.push(init.method);
      if (pinMethods.length === 1) return Promise.resolve(Response.json({ error: "Pin unavailable" }, { status: 503 }));
      return Promise.resolve(Response.json({ ok: true, pinned: init.method === "PUT" }));
    }
    return request(input, init);
  });
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    history.replaceState({}, "", `/dashboards/${ID}?account=Acme`);
    dispose = render(() => <App />, root);
    fireEvent.click(await waitFor(() => dashboardBar().getByRole("button", { name: "Unpin" })));
    const main = within(getByRole(root, "main"));
    await main.findByText("Dashboard request failed (503)");
    fireEvent.click(dashboardBar().getByRole("button", { name: "More dashboard actions" }));
    fireEvent.click(dashboardBar().getByRole("menuitem", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith(`http://localhost:4000/d/${ID}?account=Acme`);
    await main.findByText("Link copied");
    fireEvent.click(dashboardBar().getByRole("button", { name: "Unpin" }));
    await waitFor(() => expect(dashboardBar().getByRole("button", { name: "Pin to sidebar" }).hasAttribute("aria-disabled")).toBe(false));
    fireEvent.click(dashboardBar().getByRole("button", { name: "Pin to sidebar" }));
    await waitFor(() => expect(dashboardBar().getByRole("button", { name: "Unpin" }).getAttribute("aria-pressed")).toBe("true"));
    expect(pinMethods).toEqual(["DELETE", "DELETE", "PUT"]);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("deletes an owned dashboard after confirmation and returns to the list", async () => {
  const request = vi.mocked(fetch).getMockImplementation()!;
  let deleted = false;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (input === "/api/dashboards") {
      return Promise.resolve(Response.json({ owned: deleted ? [] : [{ ...localReport, isOwner: true }], shared: [] }));
    }
    if (input === `/api/dashboards/${ID}` && init?.method === "DELETE") {
      deleted = true;
      return Promise.resolve(Response.json({ ok: true }));
    }
    return request(input, init);
  });
  history.replaceState({}, "", `/dashboards/${ID}`);
  dispose = render(() => <App />, root);
  await waitFor(() => expect(dashboardBar().getByRole("heading", { name: "Local report" })).toBeTruthy());
  fireEvent.click(dashboardBar().getByRole("button", { name: "More dashboard actions" }));
  fireEvent.click(dashboardBar().getByRole("menuitem", { name: "Delete" }));
  const dialog = within(await waitFor(() => getByRole(document.body, "alertdialog")));
  expect(dialog.getByText("Delete “Local report”?")).toBeTruthy();
  expect(deleted).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(location.pathname).toBe("/dashboards"));
  expect(deleted).toBe(true);
});

it("keeps the next dashboard open when a deletion finishes after browser Back", async () => {
  const request = vi.mocked(fetch).getMockImplementation()!;
  const next = { ...localReport, id: NEXT, title: "Another report", pinned: false, isOwner: true };
  let deleted = false;
  let finish: (() => void) | undefined;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (input === "/api/dashboards") {
      return Promise.resolve(Response.json({ owned: deleted ? [next] : [{ ...localReport, isOwner: true }, next], shared: [] }));
    }
    if (input === `/api/dashboards/${ID}` && init?.method === "DELETE") {
      return new Promise((resolve) => {
        finish = () => {
          deleted = true;
          resolve(Response.json({ ok: true }));
        };
      });
    }
    return request(input, init);
  });
  history.replaceState({}, "", `/dashboards/${NEXT}`);
  history.pushState({}, "", `/dashboards/${ID}`);
  dispose = render(() => <App />, root);
  await waitFor(() => expect(dashboardBar().getByRole("heading", { name: "Local report" })).toBeTruthy());
  fireEvent.click(dashboardBar().getByRole("button", { name: "More dashboard actions" }));
  fireEvent.click(dashboardBar().getByRole("menuitem", { name: "Delete" }));
  const dialog = within(getByRole(document.body, "alertdialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  history.back();
  await waitFor(() => expect(dashboardBar().getByRole("heading", { name: "Another report" })).toBeTruthy());
  const confirmationOnNextDashboard = queryByRole(document.body, "alertdialog");
  finish?.();
  const sidebar = within(getByRole(root, "navigation", { name: "Dashboards" }));
  await waitFor(() => expect(sidebar.queryByRole("link", { name: "Local report" })).toBeNull());
  expect(confirmationOnNextDashboard).toBeNull();
  expect(dashboardBar().getByRole("heading", { name: "Another report" })).toBeTruthy();
  expect(location.pathname).toBe(`/dashboards/${NEXT}`);
});

it("shows a visible failure with Reload on the public route when the gateway refuses", async () => {
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/capabilities") return Response.json({ multiUser: false, extensions: [], agents: [], apps: { available: false }, version: "test" });
    if (path === "/api/relay/dashboard-views") return Response.json({ error: "unknown_gateway" }, { status: 404 });
    if (path === "/api/dashboards") return Response.json({ owned: [], shared: [] });
    return Response.json([]);
  });
  history.replaceState({}, "", `/remote-dashboards/west/${ID}`);
  dispose = render(() => <App />, root);
  const error = await waitFor(() => getByRole(root, "alert"));
  expect(within(error).getByRole("heading", { name: "This dashboard didn’t load" })).toBeTruthy();
  expect(within(error).getByText("west couldn’t send this dashboard. Reload to try again.")).toBeTruthy();
  expect(within(error).getByText("No linked gateway has this name.")).toBeTruthy();
  fireEvent.click(getByRole(root, "button", { name: "Reload" }));
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([path]) => String(path) === "/api/relay/dashboard-views")).toHaveLength(2));
});

it("shows the Agents heading in the page, not the top bar, which keeps the sidebar toggle", async () => {
  history.replaceState({}, "", "/agents");
  dispose = render(() => <App />, root);
  await waitFor(() => {
    expect(within(root).getByRole("button", { name: "Toggle sidebar" })).toBeTruthy();
    expect(within(root).getByRole("heading", { name: "Agents", level: 1 })).toBeTruthy();
  });
  const topBar = root.querySelector<HTMLElement>(".shell-toolbar")!;
  expect(within(topBar).getByRole("button", { name: "Toggle sidebar" })).toBeTruthy();
  expect(within(topBar).queryByRole("heading", { name: "Agents" })).toBeNull();
  expect(within(root).getAllByRole("heading", { name: "Agents", level: 1 })).toHaveLength(1);
});
