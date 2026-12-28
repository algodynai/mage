// @vitest-environment jsdom
import { fireEvent, getByRole, getByTitle, queryByRole, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PanelDefinition } from "../ui/PanelHost";
import { createAgentDashboards } from "./agent-dashboards";
import { DashboardDialogs } from "./DashboardDialogs";
import { ChatPanelTabs } from "./ChatPanelTabs";
import { createAppViews, type AppViewCall } from "./appViews";
import { createDashboardAnnotations, DashboardAnnotationsContext } from "./dashboardAnnotations";
import { dashboardRow, fixtureDashboards, localAt, requesterOf, spending } from "./dashboards-test-utils";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
beforeEach(() => sessionStorage.clear());

vi.mock("../DashboardAccessDialog", () => ({
  DashboardAccessDialog: (props: { dashboard: { title: string } }) => <div role="dialog" aria-label={`Share “${props.dashboard.title}”`} />,
}));

const home: PanelDefinition = {
  id: "artifacts", label: "Artifacts", title: () => "Pif's artifacts", icon: () => <span />, homeTab: true, content: () => <div />,
};

function mount(options: {
  rows?: unknown[]; requester?: Parameters<typeof requesterOf>[0]; withHome?: boolean; phone?: boolean; calls?: AppViewCall[]; open?: boolean;
} = {}) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/agents/pif/dashboards") return Response.json(options.rows ?? fixtureDashboards);
    if (path.endsWith("/data")) return Response.json({ args: {}, result: { structuredContent: { id: spending.id, title: spending.title } } });
    return Response.json({}, { status: 404 });
  }));
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => {
    const dashboards = createAgentDashboards({ agent: () => ({ id: "pif" }), requester: () => requesterOf(options.requester), shown: () => true });
    const views = createAppViews(() => "session", () => options.calls ?? []);
    if (options.open !== false) views.openFrame({ kind: "dashboard", id: spending.id, title: spending.title });
    else views.open(`yoplai\nui://yoplai/dashboard\n${spending.id}`);
    const annotations = createDashboardAnnotations(() => "pif");
    return <DashboardAnnotationsContext.Provider value={annotations}>
      <ChatPanelTabs appViews={views} agentId="pif" sessionId="session" agentName="Pif" dashboards={dashboards}
        home={options.withHome === false ? undefined : home} phone={options.phone} homeSelected={false} onUserMessage={async () => {}} />
      <DashboardDialogs state={dashboards} />
    </DashboardAnnotationsContext.Provider>;
  }, root);
  return within(root);
}
const screenTabs = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("aria-label"));
const controls = (header: HTMLElement) => [...header.querySelectorAll<HTMLElement>("button, a")].map((control) => control.getAttribute("aria-label"));

test("a dashboard tab shows who owns it, its access and update time, with the tools in order and no Collapse beside a tab strip", async () => {
  const screen = mount();
  expect(screen.getByRole("tab", { name: "Spending by month" }).querySelector(".lucide-layout-dashboard")).not.toBeNull();
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toBe("Owned by you · 1 person · Updated Dec 17, 4:10 PM"));
  const header = document.querySelector<HTMLElement>(".artifact-toolbar")!;
  expect(controls(header)).toEqual(["Manage access", "Copy link", "Open in browser"]);
  expect(within(header).getByRole("link", { name: "Open in browser" }).getAttribute("href")).toBe(`/d/${spending.id}`);
  expect(within(header).getByRole("link", { name: "Open in browser" }).getAttribute("target")).toBe("_blank");
});

test("a lone desktop dashboard keeps Collapse when the Artifacts panel is closed", async () => {
  mount({ withHome: false });
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toContain("Owned by you"));
  expect(screenTabs()).toEqual([]);
  expect(getByRole(document.body, "button", { name: "Collapse" })).toBeTruthy();
});

test("a lone phone dashboard has a tab strip and a separate Close panel button", async () => {
  mount({ withHome: false, phone: true });
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toContain("Owned by you"));
  const bar = document.querySelector<HTMLElement>(".chat-panel-tab-bar")!;
  expect(within(bar).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Close Spending by month", "Close panel"]);
  fireEvent.click(within(bar).getByRole("button", { name: "Close panel" }));
  expect(screenTabs()).toEqual([]);
});

test("a dashboard missing from the list has an empty meta and no Manage access", async () => {
  mount({ rows: [dashboardRow("other", { title: "Other" })] });
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar")).not.toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toBe("");
  expect(controls(document.querySelector<HTMLElement>(".artifact-toolbar")!)).toEqual(["Copy link", "Open in browser"]);
});

test("meta and Manage access follow the ownership rules of single-user and legacy dashboards", async () => {
  const dated = { updatedAt: localAt(11, 17, 16, 10) };
  mount({ rows: [{ ...spending, ...dated }], requester: { multiUser: false } });
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toBe("Updated Dec 17, 4:10 PM"));
  expect(controls(document.querySelector<HTMLElement>(".artifact-toolbar")!)).toEqual(["Copy link", "Open in browser"]);
  dispose?.();
  document.body.replaceChildren();

  mount({ rows: [{ ...spending, ...dated, legacy: true, isOwner: false }] });
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toBe("Not claimed · Updated Dec 17, 4:10 PM"));
  expect(controls(document.querySelector<HTMLElement>(".artifact-toolbar")!)).toEqual(["Copy link", "Open in browser"]);
});

test("Manage access opens the access dialog for the displayed dashboard", async () => {
  mount();
  fireEvent.click(await vi.waitFor(() => getByRole(document.body, "button", { name: "Manage access" })));
  expect(getByRole(document.body, "dialog", { name: "Share “Spending by month”" })).toBeTruthy();
});

test("Copy link copies the dashboard URL and shows Copied for a moment", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  mount();
  const copy = await vi.waitFor(() => getByRole(document.body, "button", { name: "Copy link" }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(copy);
    await vi.advanceTimersByTimeAsync(0);
    expect(copy.querySelector(".lucide-check")).not.toBeNull();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/d/${spending.id}`);
    await vi.advanceTimersByTimeAsync(1500);
    expect(copy.querySelector(".lucide-check")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("Annotate appears when the framed page announces itself, and toggles through the header", async () => {
  mount();
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toContain("Owned by you"));
  expect(queryByRole(document.body, "button", { name: "Annotate" })).toBeNull();
  const frame = getByTitle(document.body, "Spending by month dashboard") as HTMLIFrameElement;
  window.dispatchEvent(new MessageEvent("message", {
    data: { channel: "yoplai-annotate", type: "ready", id: spending.id, slug: "spending.html", agentId: "pif", title: spending.title, params: {} },
    source: frame.contentWindow,
  }));
  const annotate = await vi.waitFor(() => getByRole(document.body, "button", { name: "Annotate" }));
  expect(annotate.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(annotate);
  expect(annotate.getAttribute("aria-pressed")).toBe("true");
  expect(controls(document.querySelector<HTMLElement>(".artifact-toolbar")!)).toEqual(["Manage access", "Copy link", "Annotate", "Open in browser"]);
});

test("a dashboard tab that is a captured chat result has the same header", async () => {
  mount({
    open: false,
    calls: [{ id: "result", timestamp: 1, result: { view: { server: "yoplai", tool: "dashboard", resourceUri: "ui://yoplai/dashboard", key: spending.id, recordId: "r" } } }],
  });
  await vi.waitFor(() => expect(document.querySelector(".artifact-toolbar-meta")?.textContent).toBe("Owned by you · 1 person · Updated Dec 17, 4:10 PM"));
  expect(controls(document.querySelector<HTMLElement>(".artifact-toolbar")!)).toEqual(["Manage access", "Copy link", "Open in browser"]);
});
