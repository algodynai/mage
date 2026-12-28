// @vitest-environment jsdom
import { fireEvent, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("../DashboardAccessDialog", () => ({
  DashboardAccessDialog: (props: { dashboard: { title: string }; gateway?: string; onClose: () => void; onSaved: () => void }) =>
    <div role="dialog" aria-label={`Share “${props.dashboard.title}”`} data-gateway={props.gateway ?? ""}>
      <button type="button" onClick={() => { props.onSaved(); props.onClose(); }}>Save</button>
    </div>,
}));
import type { DashboardRow } from "../../api/dashboards";
import { ArtifactsHome } from "./ArtifactsHome";
import { DashboardDialogs } from "./DashboardDialogs";
import { createAgentDashboards } from "./agent-dashboards";
import { createArtifactList } from "./artifactList";
import { DashboardsPanel } from "./DashboardsPanel";
import { dashboardRow, dashboardsNow, fixtureDashboards, localAt, requesterOf } from "./dashboards-test-utils";

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(dashboardsNow);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(options: { requester?: Parameters<typeof requesterOf>[0]; onOpen?: (title: string) => void; answers?: (() => Response)[]; rows?: DashboardRow[]; claim?: () => Response; agent?: string; gateway?: string } = {}) {
  const fetches: string[] = [];
  const answers = [...(options.answers ?? [])];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    fetches.push(path);
    if (path.includes("/claim")) return options.claim?.() ?? Response.json({ dashboard: {} });
    if (path.includes("/dashboards")) return answers.shift()?.() ?? Response.json(options.rows ?? fixtureDashboards);
    return Response.json({ items: [], total: 0, agentTotal: 3, nextCursor: null });
  }));
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => {
    const [view, setView] = createSignal<"files" | "dashboards">("files");
    const [filesQuery, setFilesQuery] = createSignal("");
    const list = createArtifactList(() => ({ agentId: "pif" }), filesQuery);
    void list.refresh();
    const dashboards = createAgentDashboards({
      agent: () => ({ id: options.agent ?? "pif", gateway: options.gateway }), requester: () => requesterOf(options.requester), shown: () => view() === "dashboards",
    });
    return <>
      <ArtifactsHome agentName="Pif" view={view()} setView={setView}
      files={{ list, query: filesQuery(), setQuery: setFilesQuery, onOpen: () => {}, onShowInChat: () => {} }}
      dashboards={dashboards} onOpenDashboard={(row) => options.onOpen?.(row.title)} />
      <DashboardDialogs state={dashboards} />
    </>;
  }, root);
  return { root, fetches, screen: within(root) };
}

const openDashboards = async (screen: ReturnType<typeof within>) => {
  fireEvent.click(screen.getByRole("tab", { name: "Dashboards" }));
  await vi.waitFor(() => expect(screen.queryByRole("status", { name: "Loading dashboards" })).toBeNull());
};

test("loads dashboards only when the Dashboards view is first shown, newest first in date groups", async () => {
  const { fetches, screen } = mount({ requester: { isSuperadmin: true } });
  expect(screen.getByRole("tablist", { name: "Show" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Files", selected: true })).toBeTruthy();
  expect(fetches.some((path) => path.includes("/dashboards"))).toBe(false);

  fireEvent.click(screen.getByRole("tab", { name: "Dashboards" }));
  expect(screen.getByRole("status", { name: "Loading dashboards" })).toBeTruthy();
  expect(screen.getByRole("searchbox", { name: "Search Pif's dashboards" }).hasAttribute("disabled")).toBe(true);
  await screen.findByRole("button", { name: "Open Spending by month" });

  expect(fetches.filter((path) => path.includes("/dashboards"))).toEqual(["/api/agents/pif/dashboards"]);
  expect(screen.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual([
    "Today", "This week", "Earlier in December", "Previous", "Detail pages · 1",
  ]);
  const titles = (group: string) => within(screen.getByRole("region", { name: group })).getAllByRole("listitem").map((item) => item.querySelector(".artifact-row-title")!.textContent);
  expect(titles("Today")).toEqual(["Spending by month"]);
  expect(titles("This week")).toEqual(["Weekly notes"]);
  expect(titles("Earlier in December")).toEqual(["Budget vs. actual, 2026"]);
  expect(titles("Previous")).toEqual(["Receipts to file"]);
  // Another user's private dashboard stays hidden without the eye, and does not count.
  expect(screen.queryByText("Cash forecast, Q1")).toBeNull();
  expect(screen.getByRole("searchbox").getAttribute("placeholder")).toBe("Search 4 dashboards");

  fireEvent.click(screen.getByRole("tab", { name: "Files" }));
  fireEvent.click(screen.getByRole("tab", { name: "Dashboards" }));
  expect(fetches.filter((path) => path.includes("/dashboards"))).toHaveLength(1);
});

const metaOf = (screen: ReturnType<typeof within>, title: string) =>
  screen.getByRole("button", { name: `Open ${title}` }).closest("li")!.querySelector(".artifact-row-meta")?.textContent;

test("searches titles case-insensitively with the match marked, hides detail pages while searching, and keeps each view's own text", async () => {
  const { screen } = mount();
  await openDashboards(screen);
  const search = () => screen.getByRole("searchbox", { name: "Search Pif's dashboards" }) as HTMLInputElement;
  fireEvent.input(search(), { target: { value: "BUDGET" } });
  expect(screen.getAllByRole("listitem").map((item) => item.querySelector(".artifact-row-title")!.textContent)).toEqual(["Budget vs. actual, 2026"]);
  expect(screen.getByRole("button", { name: "Open Budget vs. actual, 2026" }).closest("li")!.querySelector("mark")!.textContent).toBe("Budget");
  expect(screen.queryByText(/Detail pages/)).toBeNull();

  fireEvent.click(screen.getByRole("tab", { name: "Files" }));
  expect((screen.getByRole("searchbox", { name: "Search Pif's artifacts" }) as HTMLInputElement).value).toBe("");
  fireEvent.click(screen.getByRole("tab", { name: "Dashboards" }));
  expect(search().value).toBe("BUDGET");

  fireEvent.input(search(), { target: { value: "tax 2025" } });
  expect(screen.getByText("Nothing matches “tax 2025”")).toBeTruthy();
  fireEvent.click(screen.getByText("Clear search"));
  expect(search().value).toBe("");
  expect(screen.getByRole("button", { name: "Open Spending by month" })).toBeTruthy();
});

test("a row shows its owner and access, a detail page shows what it needs and which dashboards use it", async () => {
  const { screen } = mount({ requester: { isSuperadmin: true } });
  await openDashboards(screen);
  expect(metaOf(screen, "Spending by month")).toBe("Owned by you · 1 person");
  expect(metaOf(screen, "Budget vs. actual, 2026")).toBe("Owned by you · Private");
  expect(metaOf(screen, "Weekly notes")).toBe("Shared by Audrey · Can view");
  expect(metaOf(screen, "Receipts to file")).toBe("Not claimed");
  const detail = within(screen.getByRole("region", { name: "Detail pages" }));
  expect(detail.getByText("They need a value in the URL, so they open from a dashboard that links to them.")).toBeTruthy();
  const note = detail.getByText("Category detail").closest("li")!;
  expect(note.querySelector(".artifact-row-meta")!.textContent).toBe("Needs category · Used by Spending by month · Owned by you");
  const used = within(note as HTMLElement).getByRole("link", { name: "Spending by month" });
  expect(used.getAttribute("href")).toBe("/d/spending");
  expect(used.getAttribute("target")).toBe("_blank");
  expect(within(note as HTMLElement).queryByRole("button", { name: "Open Category detail" })).toBeNull();
});

test("a single-user owner sees one-line rows, with Not claimed only on legacy ones", async () => {
  const { screen } = mount({ requester: { multiUser: false, user: undefined } });
  await openDashboards(screen);
  expect(metaOf(screen, "Spending by month")).toBeUndefined();
  expect(metaOf(screen, "Receipts to file")).toBe("Not claimed");
});

test("only a superadmin gets the eye, and it reveals other users' private dashboards", async () => {
  localStorage.clear();
  const member = mount();
  await openDashboards(member.screen);
  expect(member.screen.queryByRole("button", { name: "Show other users’ private items" })).toBeNull();
  dispose?.();
  document.body.replaceChildren();

  const admin = mount({ requester: { isSuperadmin: true } });
  await openDashboards(admin.screen);
  expect(admin.screen.queryByText("Cash forecast, Q1")).toBeNull();
  const eye = admin.screen.getByRole("button", { name: "Show other users’ private items" });
  expect(eye.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(eye);
  expect(eye.getAttribute("aria-pressed")).toBe("true");
  expect(metaOf(admin.screen, "Cash forecast, Q1")).toBe("Owned by Audrey · Can view");
  expect(admin.screen.getByRole("searchbox").getAttribute("placeholder")).toBe("Search 5 dashboards");
  // The eye is a Dashboards-view control.
  fireEvent.click(admin.screen.getByRole("tab", { name: "Files" }));
  expect(admin.screen.queryByRole("button", { name: "Show other users’ private items" })).toBeNull();
  localStorage.clear();
});

test("shows an empty state, and an error state whose Retry fetches again", async () => {
  const empty = mount({ answers: [() => Response.json([])] });
  await openDashboards(empty.screen);
  expect(empty.screen.getByText("No dashboards yet")).toBeTruthy();
  expect(empty.screen.getByText(/Ask Pif in chat to build one\. It shows up here\./)).toBeTruthy();
  expect(empty.screen.queryByRole("searchbox")).toBeNull();
  dispose?.();
  document.body.replaceChildren();

  const failing = mount({ answers: [() => new Response("no", { status: 500 })] });
  await openDashboards(failing.screen);
  expect(failing.screen.getByText("Couldn’t load Pif’s dashboards")).toBeTruthy();
  expect(failing.screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(failing.screen.getByRole("button", { name: "Retry" }));
  await failing.screen.findByRole("button", { name: "Open Spending by month" });
  expect(failing.fetches.filter((path) => path.includes("/dashboards"))).toHaveLength(2);
});

const menuOf = (screen: ReturnType<typeof within>, title: string) => {
  fireEvent.click(screen.getByRole("button", { name: `More for ${title}` }));
  const labels = within(screen.getByRole("menu")).getAllByRole("menuitem").map((item) => item.textContent);
  return labels;
};

test("a row menu offers only the actions that apply to that kind of row", async () => {
  const { screen } = mount({ requester: { isSuperadmin: true } });
  await openDashboards(screen);
  expect(menuOf(screen, "Spending by month")).toEqual(["Open in browser", "Copy link", "Manage access…"]);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(menuOf(screen, "Receipts to file")).toEqual(["Open in browser", "Copy link", "Claim…"]);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(menuOf(screen, "Category detail")).toEqual(["Copy link", "Manage access…"]);
  fireEvent.keyDown(document, { key: "Escape" });
  // The hover action and the menu open the same link in a new tab.
  const hover = screen.getByRole("link", { name: "Open Spending by month in browser" });
  expect(hover.getAttribute("href")).toBe("/d/spending");
  expect(hover.getAttribute("target")).toBe("_blank");
});

test("a row without an open target has no Open in browser, and single-user has no Manage access", async () => {
  const draft = dashboardRow("draft", { title: "Draft", link: "", updatedAt: localAt(11, 17, 9) });
  const { screen } = mount({ rows: [draft], requester: { multiUser: false } });
  await openDashboards(screen);
  expect(screen.queryByRole("link", { name: "Open Draft in browser" })).toBeNull();
  expect(menuOf(screen, "Draft")).toEqual(["Copy link"]);
});

test("copying a link shows Copied in the row for a moment, and nothing when the copy fails", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const { screen } = mount();
  await openDashboards(screen);
  const row = () => screen.getByRole("button", { name: "Open Spending by month" }).closest("li")!;
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: dashboardsNow });
  menuOf(screen, "Spending by month");
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(within(row()).getByRole("status").textContent).toBe("Copied");
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/d/spending`);
  expect(screen.queryByRole("menu")).toBeNull();
  await vi.advanceTimersByTimeAsync(1500);
  expect(within(row()).getByRole("status").textContent).toBe("4:10 PM");

  menuOf(screen, "Spending by month");
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(writeText).toHaveBeenCalledTimes(2);
  expect(within(row()).getByRole("status").textContent).toBe("4:10 PM");
});

test("a row click opens the dashboard", async () => {
  const opened = vi.fn();
  const { screen } = mount({ onOpen: opened });
  await openDashboards(screen);
  fireEvent.click(screen.getByRole("button", { name: "Open Budget vs. actual, 2026" }));
  expect(opened).toHaveBeenCalledWith("Budget vs. actual, 2026");
});

test("claiming names the dashboard, refetches and closes on success, and shows the error on failure", async () => {
  let claim = () => new Response("no", { status: 500 });
  const { screen, fetches } = mount({ claim: () => claim() });
  await openDashboards(screen);
  menuOf(screen, "Receipts to file");
  fireEvent.click(screen.getByRole("menuitem", { name: "Claim…" }));
  const dialog = within(document.body).getByRole("alertdialog");
  expect(within(dialog).getByText("Claim “Receipts to file”?")).toBeTruthy();
  expect(within(dialog).getByText("This publishes the current HTML and makes the dashboard private to you. Previous viewers lose access until you share it.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Claim dashboard" }));
  await within(dialog).findByText("Dashboard request failed (500)");
  claim = () => Response.json({ dashboard: {} });
  fireEvent.click(within(dialog).getByRole("button", { name: "Claim dashboard" }));
  await vi.waitFor(() => expect(within(document.body).queryByRole("alertdialog")).toBeNull());
  expect(fetches.filter((path) => path.includes("/claim"))).toEqual(["/api/dashboards/id-receipts/claim", "/api/dashboards/id-receipts/claim"]);
  expect(fetches.filter((path) => path.endsWith("/dashboards"))).toHaveLength(2);
});

test("claiming in single-user mode says it makes you the owner", async () => {
  const { screen } = mount({ requester: { multiUser: false } });
  await openDashboards(screen);
  menuOf(screen, "Receipts to file");
  fireEvent.click(screen.getByRole("menuitem", { name: "Claim…" }));
  expect(within(document.body).getByText("This publishes the current HTML and makes you its owner.")).toBeTruthy();
});

test("Manage access opens the access dialog on the agent's gateway, and saving refetches", async () => {
  const { screen, fetches } = mount({ gateway: "ms", agent: "pom" });
  await openDashboards(screen);
  menuOf(screen, "Spending by month");
  fireEvent.click(screen.getByRole("menuitem", { name: "Manage access…" }));
  const dialog = within(document.body).getByRole("dialog", { name: "Share “Spending by month”" });
  expect(dialog.getAttribute("data-gateway")).toBe("ms");
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(fetches.filter((path) => path.endsWith("/dashboards"))).toHaveLength(2));
  expect(within(document.body).queryByRole("dialog")).toBeNull();
});

test("a new agent drops the list, the search and the dialogs, and a late answer for the old agent", async () => {
  let late!: () => void;
  const oldAnswer = new Promise<Response>((resolve) => { late = () => resolve(Response.json(fixtureDashboards)); });
  const fetches: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    fetches.push(path);
    if (path.includes("/agents/old/dashboards")) return oldAnswer;
    return Response.json([dashboardRow("fresh", { title: "Fresh one", updatedAt: localAt(11, 17, 9) })]);
  }));
  const root = document.createElement("div");
  document.body.append(root);
  let switchAgent!: (id: string) => void;
  dispose = render(() => {
    const [agent, setAgent] = createSignal("old");
    switchAgent = setAgent;
    const dashboards = createAgentDashboards({ agent: () => ({ id: agent() }), requester: () => requesterOf(), shown: () => true });
    return <>
      <DashboardsPanel agentName="Agent" state={dashboards} onOpen={() => {}} />
      <DashboardDialogs state={dashboards} />
    </>;
  }, root);
  const screen = within(root);
  expect(screen.getByRole("status", { name: "Loading dashboards" })).toBeTruthy();
  switchAgent("new");
  await screen.findByRole("button", { name: "Open Fresh one" });
  late();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("button", { name: "Open Spending by month" })).toBeNull();
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  expect(fetches).toEqual(["/api/agents/old/dashboards", "/api/agents/new/dashboards"]);
});

test("switching agent clears a typed search and closes an open dialog", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) =>
    Response.json(String(input).includes("/agents/old/") ? fixtureDashboards : [dashboardRow("fresh", { title: "Fresh one", updatedAt: localAt(11, 17, 9) })])));
  const root = document.createElement("div");
  document.body.append(root);
  let switchAgent!: (id: string) => void;
  dispose = render(() => {
    const [agent, setAgent] = createSignal("old");
    switchAgent = setAgent;
    const dashboards = createAgentDashboards({ agent: () => ({ id: agent() }), requester: () => requesterOf(), shown: () => true });
    return <>
      <DashboardsPanel agentName="Agent" state={dashboards} onOpen={() => {}} />
      <DashboardDialogs state={dashboards} />
    </>;
  }, root);
  const screen = within(root);
  await screen.findByRole("button", { name: "Open Spending by month" });
  fireEvent.input(screen.getByRole("searchbox"), { target: { value: "spending" } });
  menuOf(screen, "Spending by month");
  fireEvent.click(screen.getByRole("menuitem", { name: "Manage access…" }));
  expect(within(document.body).getByRole("dialog", { name: "Share “Spending by month”" })).toBeTruthy();

  switchAgent("new");
  await screen.findByRole("button", { name: "Open Fresh one" });
  expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  expect(within(document.body).queryByRole("dialog")).toBeNull();
});
