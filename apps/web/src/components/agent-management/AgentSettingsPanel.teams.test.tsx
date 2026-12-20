// @vitest-environment jsdom
import { findByRole, fireEvent, getByRole, queryByRole, queryByText, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent } from "../../api/types";
import type { AgentFork, Team } from "../../api/teams";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { AgentSettingsPanel } from "./AgentSettingsPanel";

const { useSessionMock } = vi.hoisted(() => ({ useSessionMock: vi.fn() }));
vi.mock("../../auth/client", () => ({ useSession: useSessionMock }));

const team = (id: string, name: string, canManage = true): Team => ({
  id, name, description: null, color: "#4f46e5", icon: "users", allUsers: false, private: false,
  memberCount: 3, canManage, createdBy: "root", createdAt: "now",
});
// The gateway lists teams by name.
const allTeams = [team("design", "Design"), team("eng", "Engineering"), team("fin", "Finance"), team("sales", "Sales")];
const forkOf = (teamIds: string[], isPublic = false): AgentFork => ({
  sourcePoolId: "fixture", forkAgentId: "fixture", teamId: null, createdBy: "root", createdAt: "now",
  assignedBy: null, assignedAt: null, public: isPublic, assignment: { mode: "list", teamIds },
});

type Setup = {
  role?: string | null;
  multiUser?: boolean;
  teams?: Team[];
  forks?: AgentFork[];
  /** What the gateway lists once the settings were saved, e.g. after an owner changed who may chat. */
  forksAfterPatch?: AgentFork[];
  settings?: Record<string, unknown>;
  gateway?: string;
  teamsFail?: boolean;
  onDirty?: (dirty: boolean) => void;
  onTeamsChanged?: () => void;
};

let root: HTMLElement;
let dispose: (() => void) | undefined;
let calls: Array<{ method: string; path: string; body?: unknown }>;
const remote = "/api/relay/gateways/ms";

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
  calls = [];
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
  useSessionMock.mockReset();
});

async function mount(setup: Setup = {}) {
  const { role = "superadmin", multiUser = true, gateway } = setup;
  const prefix = gateway ? remote : "";
  const initialForks = setup.forks ?? [forkOf(["design", "fin"])];
  const teams = setup.teams ?? allTeams;
  const settings = {
    canEditAgent: true, name: "Pif", public: false, canSetPublic: role === "superadmin",
    skills: { global: [], agent: [], user: [] }, ...setup.settings,
  };
  setCapabilitiesForTests({ multiUser });
  useSessionMock.mockReturnValue(() => ({ isPending: false, data: role ? { user: { id: "me", role } } : null }));
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (gateway && path === `${remote}/api/capabilities`) return Response.json({ multiUser, user: { id: "me", role } });
    if (path === `${prefix}/api/agents/fixture/settings`) return method === "PATCH" ? Response.json({ ok: true }) : Response.json(settings);
    if (path === "/api/agent-management/models" || path === `${prefix}/api/agent-management/models`) return Response.json({ models: [] });
    if (path === `${prefix}/api/teams`) return Response.json({ teams });
    if (path === `${prefix}/api/admin/forks`) {
      const patched = calls.some((call) => call.method === "PATCH");
      return Response.json({ forks: patched && setup.forksAfterPatch ? setup.forksAfterPatch : initialForks });
    }
    if (path === `${prefix}/api/admin/forks/fixture/teams`) {
      return setup.teamsFail ? Response.json({ error: "forbidden" }, { status: 403 }) : Response.json({ fork: null });
    }
    return new Response(null, { status: 404 });
  });
  const agent = { id: "fixture", name: "Pif", gateway } as Agent;
  dispose = render(() => <AgentSettingsPanel agent={agent} onDirty={setup.onDirty ?? (() => {})} onSaving={() => {}}
    onAgentChanged={() => {}} onTeamsChanged={setup.onTeamsChanged ?? (() => {})} />, root);
  await findByRole(root, "button", { name: "Save" });
}

const chips = () => Array.from(within(getByRole(root, "group", { name: "Teams" })).getAllByRole("button"));
const chip = (name: string) => within(getByRole(root, "group", { name: "Teams" })).getByRole("button", { name });
const putsOf = () => calls.filter((call) => call.method === "PUT");

it("shows a superadmin every team in gateway order, with the saved ones pressed", async () => {
  await mount();
  await waitFor(() => expect(chips().map((button) => button.textContent)).toEqual(["Design", "Engineering", "Finance", "Sales"]));
  expect(chips().map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "true", "false"]);
  expect(queryByText(root, "Members of its teams can chat with Pif.")).not.toBeNull();
  expect(queryByText(root, /You can change only the teams you belong to/)).toBeNull();
  expect(queryByText(root, "When off, only members of its teams can.")).not.toBeNull();
  expect(getByRole(root, "switch", { name: "Everyone in the company can chat with this agent" })).not.toBeNull();
  expect(queryByRole(root, "heading", { name: "Sharing" })).not.toBeNull();
});

const adminTeams = [team("design", "Design"), team("eng", "Engineering", false), team("fin", "Finance"), team("sales", "Sales", false)];
const click = (name: string) => fireEvent.click(chip(name));
const save = () => fireEvent.click(getByRole(root, "button", { name: "Save" }));

it("shows a team admin only their teams and saves only those, leaving the other links to the server", async () => {
  await mount({ role: "admin", teams: adminTeams, forks: [forkOf(["eng", "fin"])] });
  await waitFor(() => expect(chips().map((button) => button.textContent)).toEqual(["Design", "Finance"]));
  expect(queryByText(root, "Members of its teams can chat with Pif. You can change only the teams you belong to.")).not.toBeNull();
  click("Design");
  save();
  await waitFor(() => expect(putsOf()).toHaveLength(1));
  expect(putsOf()[0]).toMatchObject({ path: "/api/admin/forks/fixture/teams", body: { mode: "list", teamIds: ["fin", "design"] } });
});

const everyone = "Everyone in the company can chat with this agent";
const teamRequests = () => calls.filter((call) => call.path.endsWith("/api/teams") || call.path.endsWith("/api/admin/forks"));

it("shows a team admin no chips on a Private agent outside their teams, and the switch follows canSetPublic", async () => {
  await mount({ role: "admin", teams: adminTeams, forks: [forkOf(["eng"])], settings: { canSetPublic: true } });
  await waitFor(() => expect(teamRequests().length).toBe(2));
  await new Promise((resolve) => setTimeout(resolve, 30)); // the answers are in by now; chips would have drawn
  await findByRole(root, "switch", { name: everyone });
  expect(queryByRole(root, "group", { name: "Teams" })).toBeNull();
  expect(queryByText(root, /Members of its teams/)).toBeNull();
  expect(queryByText(root, "When off, only members of its teams can.")).toBeNull();
});

it("shows a team admin who may not edit agents a read-only identity and chips without a switch, and saves teams", async () => {
  await mount({ role: "admin", teams: adminTeams, forks: [forkOf(["fin"], true)], settings: { canEditAgent: false, canSetPublic: false, name: "Pif" } });
  await waitFor(() => expect(chips().map((button) => button.textContent)).toEqual(["Design", "Finance"]));
  expect(queryByRole(root, "textbox", { name: "Name" })).toBeNull();
  expect(queryByRole(root, "switch", { name: everyone })).toBeNull();
  click("Design");
  save();
  await waitFor(() => expect(putsOf()).toHaveLength(1));
  expect(putsOf()[0].body).toEqual({ mode: "list", teamIds: ["fin", "design"] });
});

it("shows a team admin who manages no team no Teams label, lead or hint", async () => {
  await mount({ role: "admin", teams: [team("eng", "Engineering", false)], forks: [forkOf(["eng"], true)], settings: { canSetPublic: true } });
  await findByRole(root, "switch", { name: everyone });
  expect(queryByText(root, "Teams")).toBeNull();
  expect(queryByText(root, /Members of its teams/)).toBeNull();
  expect(queryByText(root, "When off, only members of its teams can.")).toBeNull();
});

it("shows an owner who is a plain member only the switch, and never asks for teams", async () => {
  await mount({ role: "user", settings: { canSetPublic: true } });
  await findByRole(root, "switch", { name: everyone });
  expect(queryByRole(root, "heading", { name: "Sharing" })).not.toBeNull();
  expect(queryByRole(root, "group", { name: "Teams" })).toBeNull();
  expect(queryByText(root, /Members of its teams/)).toBeNull();
  expect(queryByText(root, "When off, only members of its teams can.")).toBeNull();
  expect(teamRequests()).toEqual([]);
});

it("shows a plain member or a single-user owner no Sharing section", async () => {
  await mount({ role: "user", settings: { canEditAgent: false, canSetPublic: false } });
  expect(queryByRole(root, "heading", { name: "Sharing" })).toBeNull();
  dispose?.();
  root.replaceChildren();
  await mount({ role: null, multiUser: false, settings: { canSetPublic: false } });
  expect(queryByRole(root, "heading", { name: "Sharing" })).toBeNull();
  expect(teamRequests()).toEqual([]);
});

const dialog = () => queryByRole(document.body, "alertdialog");
const fireButton = (name: string) => fireEvent.click(getByRole(document.body, "button", { name }));
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));

it("says what Save removes, and asks before any request when a saved team is dropped", async () => {
  await mount();
  await waitFor(() => expect(chips()).toHaveLength(4));
  click("Engineering");
  expect(queryByText(root, /^Removes/)).toBeNull(); // adding a team is not a loss
  click("Engineering");
  click("Finance");
  click("Design");
  expect(queryByText(root, "Removes Pif from Design, Finance.")).not.toBeNull();
  click("Design");
  expect(queryByText(root, "Removes Pif from Finance.")).not.toBeNull();
  const before = calls.length;
  save();
  await findByRole(document.body, "alertdialog", { name: "Remove Pif from Finance?" });
  expect(queryByText(document.body, "If you remove Pif from Finance, members of Finance can no longer chat with Pif.")).not.toBeNull();
  expect(calls.length).toBe(before);
  fireButton("Cancel");
  await settled();
  expect(dialog()).toBeNull();
  expect(putsOf()).toEqual([]);
  expect(chip("Finance").getAttribute("aria-pressed")).toBe("false");
});

const sentInOrder = () => calls.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.path}`);
const toggleEveryone = () => fireEvent.click(getByRole(root, "switch", { name: everyone }));

it("saves the settings first, then the teams, once the removal is confirmed; Public text follows the saved switch", async () => {
  await mount({ settings: { public: true } });
  await waitFor(() => expect(chips()).toHaveLength(4));
  fireEvent.input(getByRole(root, "textbox", { name: "Name" }), { target: { value: "Pif" } }); // unchanged
  fireEvent.input(getByRole(root, "textbox", { name: "Role" }), { target: { value: "Analyst" } });
  click("Finance");
  save();
  await findByRole(document.body, "alertdialog", { name: "Remove Pif from Finance?" });
  expect(queryByText(document.body, "If you remove Pif from Finance, Pif stays Public, so members of Finance can still chat with Pif.")).not.toBeNull();
  fireButton("Remove");
  await waitFor(() => expect(putsOf()).toHaveLength(1));
  expect(sentInOrder()).toEqual(["PATCH /api/agents/fixture/settings", "PUT /api/admin/forks/fixture/teams"]);
  expect(putsOf()[0].body).toEqual({ mode: "list", teamIds: ["design"] });
  await waitFor(() => expect(dialog()).toBeNull());
});

it("words the confirm for the Everyone value being saved, and saves the teams before turning Everyone off", async () => {
  await mount({ settings: { public: true } });
  await waitFor(() => expect(chips()).toHaveLength(4));
  toggleEveryone();
  click("Finance");
  save();
  await findByRole(document.body, "alertdialog", { name: "Remove Pif from Finance?" });
  expect(queryByText(document.body, "If you remove Pif from Finance, members of Finance can no longer chat with Pif.")).not.toBeNull();
  fireButton("Remove");
  await waitFor(() => expect(sentInOrder()).toHaveLength(2));
  expect(sentInOrder()).toEqual(["PUT /api/admin/forks/fixture/teams", "PATCH /api/agents/fixture/settings"]);
});

it("warns when no team is left", async () => {
  await mount({ forks: [forkOf(["fin"])] });
  await waitFor(() => expect(chips()).toHaveLength(4));
  click("Finance");
  save();
  await findByRole(document.body, "alertdialog", { name: "Remove Pif from Finance?" });
  expect(queryByText(document.body, "If you remove Pif from Finance, Pif has no team. Only a superadmin can assign Pif to a team again.")).not.toBeNull();
});

it("shows Couldn’t save the teams. when the teams request fails, keeps the selection and never repeats the saved settings", async () => {
  await mount({ teamsFail: true });
  await waitFor(() => expect(chips()).toHaveLength(4));
  fireEvent.input(getByRole(root, "textbox", { name: "Role" }), { target: { value: "Analyst" } });
  click("Sales");
  save();
  const alert = await findByRole(root, "alert");
  expect(alert.textContent).toBe("Couldn’t save the teams.");
  expect(chip("Sales").getAttribute("aria-pressed")).toBe("true");
  expect(queryByText(root, /forbidden/)).toBeNull();
  save();
  await waitFor(() => expect(putsOf()).toHaveLength(2));
  expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
});

it("counts team changes as unsaved, and Discard puts the chips back", async () => {
  const onDirty = vi.fn();
  await mount({ onDirty });
  await waitFor(() => expect(chips()).toHaveLength(4));
  expect(onDirty).toHaveBeenLastCalledWith(false);
  click("Sales");
  await waitFor(() => expect(onDirty).toHaveBeenLastCalledWith(true));
  fireEvent.click(getByRole(root, "button", { name: "Discard" }));
  fireEvent.click(getByRole(await findByRole(document.body, "alertdialog", { name: "Discard unsaved changes?" }), "button", { name: "Discard" }));
  await waitFor(() => expect(onDirty).toHaveBeenLastCalledWith(false));
  expect(chips().map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false", "true", "false"]);
});

it("asks for the teams of a linked agent on its own gateway, and refreshes extensions after a team save", async () => {
  const onTeamsChanged = vi.fn();
  await mount({ gateway: "ms", onTeamsChanged });
  await waitFor(() => expect(chips()).toHaveLength(4));
  expect(calls.some((call) => call.path === `${remote}/api/teams`)).toBe(true);
  expect(calls.some((call) => call.path === `${remote}/api/admin/forks`)).toBe(true);
  click("Sales");
  save();
  await waitFor(() => expect(onTeamsChanged).toHaveBeenCalledTimes(1));
  expect(putsOf()[0].path).toBe(`${remote}/api/admin/forks/fixture/teams`);
});

it("shows chips once an admin owner makes their Private agent Public", async () => {
  await mount({ role: "admin", teams: adminTeams, forks: [forkOf(["eng"])], forksAfterPatch: [forkOf(["eng"], true)], settings: { canSetPublic: true } });
  await findByRole(root, "switch", { name: everyone });
  await waitFor(() => expect(teamRequests().length).toBe(2));
  expect(queryByRole(root, "group", { name: "Teams" })).toBeNull();
  fireEvent.click(getByRole(root, "switch", { name: everyone }));
  save();
  await waitFor(() => expect(chips().map((button) => button.textContent)).toEqual(["Design", "Finance"]));
});

it("turns Everyone off before removing a team admin's last managed link", async () => {
  await mount({
    role: "admin", teams: adminTeams, forks: [forkOf(["eng", "fin"], true)],
    settings: { public: true, canSetPublic: true }, teamsFail: true,
  });
  await findByRole(root, "group", { name: "Teams" });
  toggleEveryone();
  click("Finance");
  save();
  await findByRole(document.body, "alertdialog", { name: "Remove Pif from Finance?" });
  expect(sentInOrder()).toEqual([]);
  fireButton("Remove");

  expect((await findByRole(root, "alert")).textContent).toBe("Couldn’t save the teams.");
  expect(sentInOrder()).toEqual(["PATCH /api/agents/fixture/settings", "PUT /api/admin/forks/fixture/teams"]);
  expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ public: false });
  expect(putsOf()[0].body).toEqual({ mode: "list", teamIds: [] });
  expect(chip("Finance").getAttribute("aria-pressed")).toBe("false");

  await waitFor(() => expect(dialog()).toBeNull());
  save();
  await findByRole(document.body, "alertdialog", { name: "Remove Pif from Finance?" });
  fireButton("Remove");
  await waitFor(() => expect(putsOf()).toHaveLength(2));
  expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
});
