// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getAllByRole, getByRole, getByText, queryByRole, queryByText, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { ErrorBoundary, Suspense } from "solid-js";
import { Route, Router } from "@solidjs/router";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { Skills } from "./Skills";
import { ToastHost } from "../lib/toast";
import AdminSkills from "./admin/Skills";

let root: HTMLDivElement;
let dispose: (() => void) | undefined;
const requests: Array<{ path: string; method: string; body?: unknown }> = [];
const row = (id: string, name: string, extra = {}) => ({ id, name, description: `${name} guidance`, kind: "user", ownerName: "Ada", enabled: false, locked: false, shadowed: false, shares: [], mode: "write", updatedAt: null, canRead: true, canWrite: true, canManage: true, ...extra });
let mine: ReturnType<typeof row>[];
let respond: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined;

beforeEach(() => {
  mine = [row("s1", "meeting-notes")];
  requests.length = 0;
  respond = () => undefined;
  setCapabilitiesForTests({ multiUser: true, user: { id: "u1", name: "Ada", role: "user" } });
  history.replaceState({}, "", "/skills");
  root = document.createElement("div"); document.body.appendChild(root);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET";
    requests.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
    const custom = await respond(path, init); if (custom) return custom;
    if (path === "/api/skills" && method === "GET") return Response.json({ mine, sharedWithMe: [], agent: [] });
    if (path === "/api/agents") return Response.json([{ id: "hr", name: "HR", avatar: "🦊" }, { id: "sales", name: "Sales" }]);
    return Response.json({});
  }));
});
afterEach(() => { dispose?.(); root.remove(); resetCapabilitiesForTests(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function control<T extends HTMLElement>(role: string, label: string): T {
  const candidate = Array.from(document.body.querySelectorAll<T>(`[role="${role}"], ${role === "button" ? "button" : role === "link" ? "a" : "input, select, textarea"}`)).find((element) => element.getAttribute("aria-label") === label || element.textContent?.trim() === label);
  expect(candidate, `${role}: ${label}`).toBeDefined(); return candidate!;
}
const click = (name: string) => control<HTMLButtonElement>("button", name).click();
const actions = () => click("More for meeting-notes");
async function mount() { dispose = render(() => <Router><Route path="/skills" component={Skills} /><Route path="/skills/:id" component={Skills} /></Router>, root); await vi.waitFor(() => expect(root.textContent).toContain("meeting-notes guidance")); }

describe("Skills", () => {
  it("shows enabled agent names and distinguishes an empty list from an older gateway", async () => {
    mine = [
      row("s1", "meeting-notes", { enabledAgents: ["hr", "missing", "sales"] }),
      row("s2", "weekly-review", { enabledAgents: [] }),
      row("s3", "inbox-summary"),
    ];
    await mount();
    await vi.waitFor(() => expect(getByText(root, "On for HR, Sales")).toBeTruthy());
    expect(getByText(root, "Not on for any agent")).toBeTruthy();
    expect(control<HTMLAnchorElement>("link", "inbox-summary").closest("li")?.textContent).not.toContain("for any agent");
  });
  it("includes enabled library skills and marks disabled workspace skills on an agent page", async () => {
    history.replaceState({}, "", "/skills?view=agents&agent=hr");
    const id = "agent:hr:skills/onboarding";
    respond = (path) => {
      if (path === "/api/skills") return Response.json({
        mine: [row("s1", "meeting-notes", { enabledAgents: ["hr"] }), row("s2", "weekly-review", { enabledAgents: [] })],
        sharedWithMe: [],
        agent: [row(id, "onboarding", { kind: "agent", agentId: "hr", agentName: "HR" })],
      });
      if (path === "/api/agents/hr/settings") return Response.json({ skills: { agent: [{ id, enabled: false }] } });
    };
    await mount();
    await vi.waitFor(() => expect(getByText(root, "Off for HR")).toBeTruthy());
    expect(root.textContent).toContain("Your skills on for HR");
    expect(root.textContent).not.toContain("weekly-review");
  });
  it("keeps workspace rows available when agent settings are forbidden", async () => {
    history.replaceState({}, "", "/skills?view=agents&agent=hr");
    respond = (path) => {
      if (path === "/api/skills") return Response.json({
        mine: [], sharedWithMe: [],
        agent: [row("agent:hr:skills/onboarding", "meeting-notes", { kind: "agent", agentId: "hr", agentName: "HR" })],
      });
      if (path === "/api/agents/hr/settings") return new Response(null, { status: 403 });
    };
    await mount();
    expect(requests.some(({ path }) => path === "/api/agents/hr/settings")).toBe(true);
    expect(queryByText(root, "Off for HR")).toBeNull();
    expect(queryByRole(root, "alert")).toBeNull();
    expect(getByRole(root, "link", { name: "meeting-notes" })).toBeTruthy();
  });

  it("previews four skills from a ten-skill workspace and searches past the preview", async () => {
    history.replaceState({}, "", "/skills?view=agents");
    respond = (path) => path === "/api/skills" ? Response.json({
      mine: [], sharedWithMe: [],
      agent: ["meeting-notes", "announcements", "budgets", "forms", "guidelines", "invoices", "leave", "minutes", "renewals", "reviews"]
        .map((name) => row(`agent:hr:${name}`, name, { kind: "agent", agentId: "hr", agentName: "HR" })),
    }) : undefined;
    await mount();
    expect(getAllByRole(root, "listitem")).toHaveLength(4);
    expect(getByRole(root, "link", { name: "Show all 10" }).getAttribute("href")).toBe("/skills?view=agents&agent=hr");
    fireEvent.input(getByRole(root, "searchbox"), { target: { value: "invoices" } });
    expect(getByRole(root, "link", { name: "invoices" })).toBeTruthy();
    expect(getAllByRole(root, "listitem")).toHaveLength(1);
    expect(queryByRole(root, "link", { name: "Show all 10" })).toBeNull();
  });

  it("shows private and named access on a multi-user gateway", async () => {
    mine.push(row("s2", "inbox-summary", { shares: [{ kind: "user", id: "audrey", mode: "read" }] }));
    respond = (path) => path === "/api/skills/recipients"
      ? Response.json({ users: [{ id: "audrey", name: "Audrey", email: "audrey@example.test" }] }) : undefined;
    await mount();
    expect(getByText(root, "Private")).toBeTruthy();
    await vi.waitFor(() => expect(getByText(root, "Shared with Audrey")).toBeTruthy());
    expect(requests.filter(({ path }) => path === "/api/skills/recipients")).toHaveLength(1);
  });

  it("shows the owner and access of a shared skill with no editing controls for a viewer", async () => {
    history.replaceState({}, "", "/skills?view=shared");
    respond = (path) => path === "/api/skills" ? Response.json({
      mine: [], agent: [],
      sharedWithMe: [row("s1", "meeting-notes", { ownerName: "Audrey", mode: "read", canWrite: false, canManage: false })],
    }) : undefined;
    await mount();
    expect(getByText(root, "Shared by Audrey · Can view")).toBeTruthy();
    expect(queryByRole(root, "button", { name: "More for meeting-notes" })).toBeNull();
  });

  it("hides access metadata on a single-user gateway", async () => {
    setCapabilitiesForTests({ multiUser: false });
    await mount();
    expect(queryByText(root, "Private")).toBeNull();
    expect(getByRole(root, "button", { name: "More for meeting-notes" })).toBeTruthy();
  });

  it("returns focus to the row menu trigger when dismissed with Escape", async () => {
    await mount();
    const trigger = getByRole(root, "button", { name: "More for meeting-notes" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const first = getByRole(root, "menuitem", { name: "Share…" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "Escape" });
    expect(queryByRole(root, "menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it("shows Your skills for an unknown category and searches within it", async () => {
    history.replaceState({}, "", "/skills?view=unknown");
    await mount();
    expect(root.querySelector("h1")?.textContent).toBe("Your skills");
    expect(root.querySelector('[role="switch"]')).toBeNull();
    expect(root.textContent).toContain("Skills you made, uploaded or imported. Turn one on for an agent from its page.");
    const search = control<HTMLInputElement>("searchbox", "Search skills"); search.value = "dashboard"; search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.textContent).toContain("No skills match “dashboard”."));
    getByText(root, "Clear search").click();
    expect(document.activeElement).toBe(search);
    expect(root.textContent).toContain("meeting-notes guidance");
  });
  it("asks before replacing an owned skill after a zip upload conflicts", async () => {
    respond = (path, init) => path === "/api/skills" && init?.method === "POST" ? Response.json({ error: "skill_exists", id: "s1" }, { status: 409 }) : undefined;
    await mount(); click("Add skill"); click("Upload zip");
    const file = control<HTMLInputElement>("file", "Skill zip file");
    Object.defineProperty(file, "files", { value: [new File(["zip-data"], "notes.zip", { type: "application/zip" })], configurable: true });
    file.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(document.body.textContent).toContain("Replace existing skill"));
    expect(requests.some((request) => request.method === "PUT")).toBe(false);
    click("Replace");
    await vi.waitFor(() => expect(requests.some((request) => request.path === "/api/skills/s1/content" && request.method === "PUT")).toBe(true));
  });
  it("shares with a named writer and offers platform access only for reading", async () => {
    respond = (path) => path === "/api/skills/recipients" ? Response.json({ users: [{ id: "bob", name: "Bob", email: "bob@example.com" }] }) : undefined;
    await mount(); actions(); click("Share…");
    await vi.waitFor(() => expect(document.body.textContent).toContain("People with access"));
    const picker = control<HTMLInputElement>("combobox", "Select a user"); await vi.waitFor(() => expect(picker.disabled).toBe(false)); picker.focus(); picker.value = "Bob"; picker.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(document.body.textContent).toContain("Bob (bob@example.com)"));
    control<HTMLElement>("option", "BBob (bob@example.com)").click(); click("Add");
    click("Permission for Bob");
    control<HTMLElement>("menuitemradio", "Can edit").click();
    click("General access");
    control<HTMLElement>("menuitemradio", "Everyone on the platform").click();
    expect(getByText(document.body, "Can view")).toBeTruthy();
    expect(queryByRole(document.body, "button", { name: "Everyone permission" })).toBeNull();
    click("Save");
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1/shares", method: "PUT", body: { shares: [{ kind: "user", id: "bob", mode: "write" }, { kind: "all", mode: "read" }] } }));
  });
  it("shows a one-time import prompt and revokes an active token", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/import-token") return Response.json(init?.method === "POST" ? { id: "t1", token: "test-import-only", expiresAt: "2026-10-20T12:00:00Z", prompt: "Send only skill files to https://example.test/api/skills/import" } : { tokens: [{ id: "t1", createdAt: "2026-10-19T12:00:00Z", expiresAt: "2026-10-20T12:00:00Z" }] });
    };
    await mount(); click("Add skill"); click("Import from Claude or ChatGPT");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Active import tokens"));
    click("Generate import token");
    await vi.waitFor(() => expect(control<HTMLTextAreaElement>("textbox", "Import prompt").value).toContain("Send only skill files"));
    expect(control<HTMLInputElement>("textbox", "Import token").value).toBe("test-import-only");
    click("Revoke import token t1");
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/import-token/t1", method: "DELETE", body: undefined }));
  });
  it("says to use the computer when the gateway refuses an import token on a signed-in device", async () => {
    respond = (path, init) => path !== "/api/skills/import-token" ? undefined
      : init?.method === "POST" ? Response.json({ error: "computer_only" }, { status: 403 }) : Response.json({ tokens: [] });
    await mount(); click("Add skill"); click("Import from Claude or ChatGPT");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Active import tokens"));
    click("Generate import token");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Open Mage on your computer to do this."));
  });
  it("rolls back a saved version and confirms deletion", async () => {
    respond = (path) => path === "/api/skills/s1/versions" ? Response.json({ versions: [{ id: "v1", createdAt: "2026-10-18T12:00:00Z" }] }) : undefined;
    await mount(); actions(); click("Version history");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Versions of meeting-notes"));
    await vi.waitFor(() => expect(control<HTMLButtonElement>("button", "Restore version 1").disabled).toBe(false)); click("Restore version 1");
    await vi.waitFor(() => expect(requests.some((request) => request.path === "/api/skills/s1/versions/v1/restore" && request.method === "POST")).toBe(true));
    await vi.waitFor(() => expect(control<HTMLButtonElement>("button", "Close versions").disabled).toBe(false)); click("Close versions"); actions(); click("Delete");
    expect(requests.some((request) => request.method === "DELETE")).toBe(false);
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === "Delete")!.click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1", method: "DELETE", body: undefined }));
  });
  it("opens read-only skill instructions and file sizes without edit controls for readers", async () => {
    respond = (path) => path === "/api/skills/shared1" ? Response.json({ ...row("shared1", "meeting-notes", { canManage: false, canWrite: false, mode: "read" }), skillMd: "---\nname: meeting-notes\ndescription: meeting-notes guidance\n---\n# Minutes\nRecord decisions and owners.", files: [{ path: "SKILL.md", size: 122 }, { path: "references/example.md", size: 44 }] }) : undefined;
    history.replaceState({}, "", "/skills/shared1"); await mount();
    expect(root.textContent).toContain("Record decisions and owners.");
    expect(root.textContent).toContain("references/example.md"); expect(root.textContent).toContain("44 bytes");
    expect(Array.from(root.querySelectorAll("button")).some((button) => button.textContent?.includes("Update"))).toBe(false);
    expect(Array.from(root.querySelectorAll("button")).some((button) => button.textContent?.includes("Share"))).toBe(false);
  });
  it("lets a superadmin inspect collisions and disable a platform-wide skill", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "admin", name: "Admin", role: "superadmin" } });
    respond = (path) => {
      if (path === "/api/skills/recipients") return Response.json({ users: [{ id: "bob", name: "Bob", email: "bob@example.com" }] });
      if (path === "/api/admin/skills") return Response.json({
        skills: [{ ...row("s1", "meeting-notes", { shares: [{ kind: "all", mode: "read" }, { kind: "user", id: "bob", mode: "write" }] }), enabledCount: 3, collisions: ["default:meeting-notes"], ownerActive: true, ownerId: "u1" }],
        agent: [],
        system: [row("builtin:dashboard", "dashboard", { kind: "builtin", locked: true }), row("default:meeting-notes", "meeting-notes", { kind: "default", locked: true }), row("default:hr-writing", "hr-writing", { kind: "default", locked: true, agents: ["hr"] })],
      });
      return undefined;
    };
    history.replaceState({}, "", "/admin/skills");
    dispose = render(() => <Router><Route path="/admin/skills" component={AdminSkills} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("Same name as meeting-notes"));
    expect((getByText(root, "Same name as meeting-notes").closest("[title]"))?.getAttribute("title")).toBe("A system skill with the same name takes precedence.");
    expect(root.textContent).toContain("Ada"); expect(root.textContent).toContain("Enabled by 3 users");
    expect(root.textContent).toContain("Always on"); expect(control<HTMLAnchorElement>("link", "dashboard").getAttribute("href")).toBe("/skills/builtin%3Adashboard");
    expect(root.textContent).toContain("All agents"); expect(root.textContent).toContain("hr-writing");
    await vi.waitFor(() => expect(root.textContent).toContain("Bob · edit")); expect(root.textContent).not.toContain("bob · edit");
    click("Actions for meeting-notes");
    getByRole(root, "menuitem", { name: "Disable for everyone" }).click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1/admin", method: "PUT", body: { disabledByAdmin: true } }));
  });
  it("redraws the admin page for a multi-user superadmin with the place title and meta rows", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "admin", name: "Admin", role: "superadmin" } });
    respond = (path) => {
      if (path === "/api/skills/recipients") return Response.json({ users: [{ id: "bob", name: "Bob", email: "bob@example.com" }] });
      if (path === "/api/admin/skills") return Response.json({
        skills: [
          { ...row("s1", "brand-voice", { shares: [{ kind: "all", mode: "read" }, { kind: "user", id: "bob", mode: "write" }], updatedAt: "2026-12-14T12:00:00" }), enabledCount: 1, collisions: [], ownerActive: true, ownerId: "u1" },
          { ...row("s2", "old-deck", { ownerName: "Camille Petit", shares: [], updatedAt: null }), enabledCount: 0, collisions: [], ownerActive: false, ownerId: "u2" },
        ],
        agent: [row("agent:jony:baseline", "baseline-ui", { kind: "agent", agentId: "jony", agentName: "Jony", updatedAt: null, system: true })],
        system: [row("builtin:dashboard", "dashboard", { kind: "builtin", locked: true }), row("default:hr-writing", "hr-writing", { kind: "default", locked: true, agents: ["hr"] })],
      });
      return undefined;
    };
    history.replaceState({}, "", "/admin/skills");
    dispose = render(() => <Router><Route path="/admin/skills" component={AdminSkills} /></Router>, root);
    await vi.waitFor(() => expect(root.querySelector("h1")?.textContent).toBe("Skills on this gateway"));
    expect(getByText(root, "Review the skills on this gateway. Disable or delete a skill that is shared with everyone.")).toBeTruthy();
    await vi.waitFor(() => expect(getAllByRole(root, "heading", { level: 2 }).map((node) => node.textContent)).toEqual(["User skills2", "Always on2", "From agent workspaces"]));
    expect(queryByRole(root, "table")).toBeNull();
    await vi.waitFor(() => expect(getByText(root, "Ada · Everyone · view, Bob · edit · Enabled by 1 user · Updated Dec 14")).toBeTruthy());
    expect(root.textContent).toContain("Camille Petit · Owner inactive · Private · Enabled by 0 users");
    expect(getByText(root, "Comes with Mage · All agents")).toBeTruthy();
    expect(getByText(root, "Default · Agents: hr")).toBeTruthy();
    expect(getByRole(root, "switch", { name: "Mark baseline-ui as system" })).toBeTruthy();
  });
  it("lets a superadmin mark an agent skill as system on the admin page", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "admin", name: "Admin", role: "superadmin" } });
    const onboarding = row("agent:hr:skills/onboarding", "onboarding", { kind: "agent", agentId: "hr", agentName: "HR", locked: true, canWrite: false, canManage: false, system: false });
    respond = (path) => path === "/api/skills/recipients" ? Response.json({ users: [] }) : path === "/api/admin/skills" ? Response.json({ skills: [], agent: [onboarding], system: [] }) : undefined;
    history.replaceState({}, "", "/admin/skills");
    dispose = render(() => <Router><Route path="/admin/skills" component={AdminSkills} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("onboarding guidance"));
    expect(root.querySelector("[role=tabpanel]")?.getAttribute("aria-label")).toBe("HR");
    expect(control<HTMLAnchorElement>("link", "onboarding").getAttribute("href")).toBe("/skills/agent%3Ahr%3Askills%2Fonboarding");
    const toggle = () => getByRole<HTMLButtonElement>(root, "switch", { name: "Mark onboarding as system" });
    expect(toggle().closest("[title]")?.getAttribute("title")).toBe("Hide it from the Skills page. The agent still uses it.");
    toggle().click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/agent%3Ahr%3Askills%2Fonboarding/system", method: "PUT", body: { system: true } }));
    await vi.waitFor(() => expect(toggle().disabled).toBe(false));
  });
  it("offers row menu actions by sharing and state on the admin page", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "admin", name: "Admin", role: "superadmin" } });
    const base = (id: string, name: string, extra = {}) => ({ ...row(id, name, extra), enabledCount: 0, collisions: [], ownerActive: true, ownerId: "u1" });
    respond = (path) => {
      if (path === "/api/skills/recipients") return Response.json({ users: [] });
      if (path === "/api/admin/skills") return Response.json({
        skills: [
          base("wide", "wide-skill", { shares: [{ kind: "all", mode: "read" }] }),
          base("private", "private-skill", { shares: [] }),
          base("wide-off", "wide-off", { shares: [{ kind: "all", mode: "read" }], disabledByAdmin: true }),
          base("private-off", "private-off", { shares: [], disabledByAdmin: true }),
        ],
        agent: [], system: [],
      });
      return undefined;
    };
    history.replaceState({}, "", "/admin/skills");
    dispose = render(() => <Router><Route path="/admin/skills" component={AdminSkills} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("wide-skill guidance"));
    expect(root.textContent).toContain("No system skills.");
    expect(root.textContent).toContain("No agent workspace skills.");
    const items = (name: string) => {
      click(`Actions for ${name}`);
      const names = getAllByRole(root, "menuitem").map((node) => node.textContent);
      click(`Actions for ${name}`);
      return names;
    };
    expect(items("wide-skill")).toEqual(["Transfer…", "Disable for everyone", "Delete"]);
    expect(items("private-skill")).toEqual(["Transfer…"]);
    expect(items("wide-off")).toEqual(["Transfer…", "Delete"]);
    expect(items("private-off")).toEqual(["Transfer…"]);
    expect(getByRole(root, "button", { name: "Restore wide-off" })).toBeTruthy();
    expect(getByRole(root, "button", { name: "Restore private-off" })).toBeTruthy();
    expect(queryByRole(root, "button", { name: "Restore wide-skill" })).toBeNull();
  });
  it("transfers a skill from the restyled dialog after picking a new owner", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "admin", name: "Admin", role: "superadmin" } });
    respond = (path) => {
      if (path === "/api/skills/recipients") return Response.json({ users: [
        { id: "u1", name: "Audrey U.", email: "audrey@algodyn.ai" },
        { id: "u2", name: "Marc B.", email: "marc@algodyn.ai" },
        { id: "u3", name: "Léo R.", email: "leo@algodyn.ai" },
      ] });
      if (path === "/api/admin/skills") return Response.json({
        skills: [{ ...row("s1", "brand-voice", { ownerName: "Audrey U.", shares: [] }), enabledCount: 0, collisions: [], ownerActive: true, ownerId: "u1" }],
        agent: [], system: [],
      });
      return undefined;
    };
    history.replaceState({}, "", "/admin/skills");
    dispose = render(() => <Router><Route path="/admin/skills" component={AdminSkills} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("brand-voice guidance"));
    click("Actions for brand-voice");
    getByRole(root, "menuitem", { name: "Transfer…" }).click();
    const dialog = within(await vi.waitFor(() => { const node = document.body.querySelector<HTMLElement>('[role="alertdialog"]'); expect(node).toBeTruthy(); return node!; }));
    expect(dialog.getByRole("heading").textContent).toBe("Transfer brand-voice");
    expect(dialog.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(dialog.getByText("Give brand-voice to another user. The new owner can edit, share and delete it. The current owner loses access unless it is shared with them.")).toBeTruthy();
    expect(dialog.getByText("New owner")).toBeTruthy();
    dialog.getByRole("button", { name: "Transfer" }).click();
    await vi.waitFor(() => expect(dialog.getByText("Choose a new owner.")).toBeTruthy());
    expect(requests.some((request) => request.path === "/api/skills/s1/owner")).toBe(false);
    const picker = dialog.getByRole<HTMLInputElement>("combobox", { name: "Select a user" });
    picker.focus();
    picker.value = "audrey";
    picker.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(dialog.getByText("No matching users")).toBeTruthy());
    picker.value = "marc@algodyn.ai";
    picker.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(dialog.getByRole("option", { name: "Marc B. (marc@algodyn.ai)" })).toBeTruthy());
    expect(dialog.getByText("(marc@algodyn.ai)")).toBeTruthy();
    dialog.getByRole("option", { name: "Marc B. (marc@algodyn.ai)" }).click();
    await vi.waitFor(() => expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Transfer" }).disabled).toBe(false));
    dialog.getByRole("button", { name: "Transfer" }).click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1/owner", method: "PUT", body: { ownerId: "u2" } }));
    await vi.waitFor(() => expect(document.body.querySelector('[role="alertdialog"]')).toBeNull());
  });
  it("makes an agent skill default after showing outside paths in the admin dialog", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "admin", name: "Admin", role: "superadmin" } });
    const check = Promise.withResolvers<Response>();
    const onboarding = row("agent:jony:baseline", "baseline-ui", { kind: "agent", agentId: "jony", agentName: "Jony", system: false });
    respond = (path, init) => {
      if (path === "/api/skills/recipients") return Response.json({ users: [] });
      if (path === "/api/admin/skills") return Response.json({ skills: [], agent: [onboarding], system: [] });
      if (path === "/api/skills/agent%3Ajony%3Abaseline/default" && (init?.method ?? "GET") === "GET") return check.promise;
      if (path === "/api/skills/agent%3Ajony%3Abaseline/default" && init?.method === "POST") return Response.json({ id: "default:baseline", name: "baseline-ui" });
      return undefined;
    };
    history.replaceState({}, "", "/admin/skills");
    dispose = render(() => <Router><Route path="/admin/skills" component={AdminSkills} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("baseline-ui guidance"));
    getByRole(root, "button", { name: "Make baseline-ui a default skill" }).click();
    const dialog = within(await vi.waitFor(() => { const node = document.body.querySelector<HTMLElement>('[role="alertdialog"]'); expect(node).toBeTruthy(); return node!; }));
    expect(dialog.getByRole("heading").textContent).toBe("Make baseline-ui a default skill?");
    expect(dialog.getByText("It moves from Jony’s workspace to the default skills, and is removed from the workspace. Every agent gets it, always on.")).toBeTruthy();
    expect(dialog.getByRole("status").textContent).toBe("Checking file paths…");
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Make default" }).disabled).toBe(true);
    check.resolve(Response.json({ outsidePaths: Array.from({ length: 10 }, (_, index) => `/outside/file-${index + 1}.md`) }));
    await vi.waitFor(() => expect(dialog.getByText(/This skill refers to files outside its folder\. Other agents may not have them:/)).toBeTruthy());
    expect(dialog.getByText("/outside/file-1.md")).toBeTruthy();
    expect(dialog.getByText("/outside/file-8.md")).toBeTruthy();
    expect(dialog.queryByText("/outside/file-9.md")).toBeNull();
    await vi.waitFor(() => expect(dialog.getByText(/And 2 more\./)).toBeTruthy());
    dialog.getByRole("button", { name: "Make default anyway" }).click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/agent%3Ajony%3Abaseline/default", method: "POST", body: undefined }));
  });
  it("shows the admin load error and keeps the other sections when user skills are empty", async () => {
    setCapabilitiesForTests({ multiUser: true, user: { id: "admin", name: "Admin", role: "superadmin" } });
    let failing = true;
    respond = (path) => {
      if (path === "/api/skills/recipients") return Response.json({ users: [] });
      if (path === "/api/admin/skills") return failing ? Response.json({ error: "unavailable" }, { status: 503 }) : Response.json({ skills: [], agent: [], system: [row("builtin:dashboard", "dashboard", { kind: "builtin", locked: true })] });
      return undefined;
    };
    history.replaceState({}, "", "/admin/skills");
    dispose = render(() => <Router><Route path="/admin/skills" component={AdminSkills} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("Couldn’t load the skills on this gateway."));
    expect(getByRole(root, "button", { name: "Retry" })).toBeTruthy();
    failing = false;
    getByRole(root, "button", { name: "Retry" }).click();
    await vi.waitFor(() => expect(root.textContent).toContain("No user skills yet. They show here after someone uploads, creates or imports a skill."));
    expect(getAllByRole(root, "heading", { level: 2 }).map((node) => node.textContent)).toEqual(["User skills0", "Always on1", "From agent workspaces"]);
    expect(root.textContent).toContain("Comes with Mage · All agents");
    expect(root.textContent).toContain("No agent workspace skills.");
  });
  it("refreshes on focus and discovers a newly imported skill through polling", async () => {
    vi.useFakeTimers();
    await mount();
    mine.push(row("s2", "inbox-summary")); window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(root.textContent).toContain("inbox-summary guidance"));
    mine.push(row("s3", "weekly-review"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(root.textContent).toContain("weekly-review guidance");
  });
  it("closes the Add skill menu when the user clicks elsewhere on the page", async () => {
    await mount(); click("Add skill");
    expect(document.body.textContent).toContain("Upload zip");
    control<HTMLInputElement>("searchbox", "Search skills").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await vi.waitFor(() => expect(document.body.textContent).not.toContain("Upload zip"));
  });
  it("closes a skill actions menu when the user clicks elsewhere on the page", async () => {
    await mount(); actions();
    await vi.waitFor(() => expect(control<HTMLElement>("button", "More for meeting-notes").getAttribute("aria-expanded")).toBe("true"));
    control<HTMLInputElement>("searchbox", "Search skills").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await vi.waitFor(() => expect(control<HTMLElement>("button", "More for meeting-notes").getAttribute("aria-expanded")).toBe("false"));
  });
  it("opens the detail page of a skill whose id needs URL encoding", async () => {
    const notes = row("agent:hr:notes", "notes", { kind: "agent", agentId: "hr", agentName: "HR", locked: true, canWrite: false, canManage: false });
    respond = (path) => path === "/api/skills" ? Response.json({ mine, sharedWithMe: [], agent: [notes] }) : path === "/api/skills/agent%3Ahr%3Anotes" ? Response.json({ ...notes, skillMd: "Notes instructions", files: [{ path: "SKILL.md", size: 18 }] }) : undefined;
    history.replaceState({}, "", "/skills?view=agents");
    dispose = render(() => <Router><Route path="/skills" component={Skills} /><Route path="/skills/:id" component={Skills} /></Router>, root);
    await vi.waitFor(() => expect(root.querySelector('a[href="/skills/agent%3Ahr%3Anotes"]')).toBeTruthy());
    control<HTMLAnchorElement>("link", "notes").click();
    await vi.waitFor(() => expect(root.textContent).toContain("Notes instructions"));
    expect(root.textContent).not.toContain("Couldn’t load skills from this computer");
  });
  it("keeps the selected workspace while refreshing and searches within it", async () => {
    const agentRow = (agentId: string, agentName: string, name: string) => row(`agent:${agentId}:${name}`, name, { kind: "agent", agentId, agentName, locked: true, canWrite: false, canManage: false });
    respond = (path) => path === "/api/skills" ? Response.json({ mine, sharedWithMe: [], agent: [agentRow("sales", "Sales", "pitch"), agentRow("hr", "HR", "onboarding"), agentRow("hr", "HR", "leave")] }) : undefined;
    history.replaceState({}, "", "/skills?view=agents&agent=sales");
    dispose = render(() => <Router><Route path="/skills" component={Skills} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("pitch guidance"));
    expect(root.querySelector("h1")?.textContent).toBe("Sales");
    expect(root.textContent).not.toContain("onboarding guidance");
    expect(root.textContent).not.toContain("Sales workspace");
    expect(root.querySelector('[role="tablist"]')).toBeNull();
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(requests.filter((request) => request.path === "/api/skills").length).toBeGreaterThan(1));
    const search = control<HTMLInputElement>("searchbox", "Search skills");
    search.value = "nothing-matches"; search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.textContent).not.toContain("pitch guidance"));
    search.value = ""; search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(root.textContent).toContain("pitch guidance"));
    expect(root.textContent).not.toContain("onboarding guidance");
  });
  it("keeps the page on screen while a background refresh is in flight", async () => {
    dispose = render(() => <Router><Route path="/skills" component={() => <Suspense fallback={<p>Booting</p>}><Skills /></Suspense>} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("meeting-notes guidance"));
    let release!: () => void;
    respond = (path, init) => path === "/api/skills" && (init?.method ?? "GET") === "GET" ? new Promise<Response>((resolve) => { release = () => resolve(Response.json({ mine, sharedWithMe: [], agent: [] })); }) : undefined;
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(requests.filter((request) => request.path === "/api/skills").length).toBe(2));
    expect(root.textContent).toContain("meeting-notes guidance");
    expect(root.textContent).not.toContain("Booting");
    expect(root.textContent).not.toContain("Loading skills");
    release();
  });
  it("shows a toast after a successful or failed zip upload", async () => {
    let fail = false;
    respond = (path, init) => path === "/api/skills" && init?.method === "POST" ? (fail ? Response.json({ error: "missing_skill_md" }, { status: 400 }) : Response.json({ id: "s9", name: "notes" }, { status: 201 })) : undefined;
    dispose = render(() => <><ToastHost /><Router><Route path="/skills" component={Skills} /></Router></>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("meeting-notes guidance"));
    const send = () => {
      const file = control<HTMLInputElement>("file", "Skill zip file");
      Object.defineProperty(file, "files", { value: [new File(["zip-data"], "notes.zip", { type: "application/zip" })], configurable: true });
      file.dispatchEvent(new Event("change", { bubbles: true }));
    };
    send();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Skill "notes" added.'));
    fail = true; send();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Upload failed: Add a SKILL.md file at the top level of the skill."));
  });
  it("strips the browser folder root in multipart paths", async () => {
    await mount(); click("Add skill"); click("Upload folder");
    const skill = new File(["skill content"], "SKILL.md"); Object.defineProperty(skill, "webkitRelativePath", { value: "my-folder/SKILL.md" });
    const reference = new File(["reference"], "example.txt"); Object.defineProperty(reference, "webkitRelativePath", { value: "my-folder/references/example.txt" });
    const input = control<HTMLInputElement>("file", "Skill folder files"); Object.defineProperty(input, "files", { value: [skill, reference], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(requests.some((request) => request.path === "/api/skills" && request.method === "POST")).toBe(true));
    const body = requests.find((request) => request.path === "/api/skills" && request.method === "POST")!.body as FormData;
    expect(body.getAll("files").map((file) => (file as File).name)).toEqual(["SKILL.md", "references/example.txt"]);
  });
  it("keeps keyboard focus in an open skill menu after the list refreshes", async () => {
    await mount();
    const trigger = getByRole(root, "button", { name: "More for meeting-notes" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(document.activeElement).toBe(getByRole(root, "menuitem", { name: "Share…" }));
    mine = [row("s1", "meeting-notes", { description: "Updated meeting notes guidance" })];
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(getByText(root, "Updated meeting notes guidance")).toBeTruthy());
    const share = getByRole(root, "menuitem", { name: "Share…" });
    expect(document.activeElement).toBe(share);
    fireEvent.keyDown(share, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    const versions = getByRole(root, "menuitem", { name: "Version history" });
    expect(document.activeElement).toBe(versions);
    versions.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Versions of meeting-notes"));
  });
  it("shows a recoverable list error when the server is unavailable", async () => {
    respond = (path) => path === "/api/skills" ? Response.json({ error: "unavailable" }, { status: 503 }) : undefined;
    dispose = render(() => <Router><Route path="/skills" component={() => <ErrorBoundary fallback={<p role="alert">Page crashed</p>}><Skills /></ErrorBoundary>} /></Router>, root);
    await vi.waitFor(() => expect(root.textContent).toContain("Couldn’t load skills from this computer."));
    respond = () => undefined; click("Retry");
    await vi.waitFor(() => expect(root.textContent).toContain("meeting-notes guidance"));
  });
  it("lets a named writer replace by id without offering ownership actions", async () => {
    respond = (path) => path === "/api/skills" ? Response.json({ mine: [], sharedWithMe: [row("shared1", "meeting-notes", { canManage: false, ownerName: "Bob" })], agent: [] }) : undefined;
    history.replaceState({}, "", "/skills?view=shared");
    await mount(); actions();
    expect(root.querySelector("h1")?.textContent).toBe("Shared with me");
    expect(root.textContent).toContain("Can edit");
    expect(Array.from(root.querySelectorAll("button")).some((button) => button.textContent === "Share" || button.textContent === "Delete")).toBe(false);
    click("Upload new version"); click("Update from folder");
    const skill = new File(["replacement"], "SKILL.md"); Object.defineProperty(skill, "webkitRelativePath", { value: "replacement/SKILL.md" });
    const input = control<HTMLInputElement>("file", "Skill folder files"); Object.defineProperty(input, "files", { value: [skill], configurable: true }); input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(requests.some((request) => request.path === "/api/skills/shared1/content" && request.method === "PUT")).toBe(true));
  });

  it("uses the same Delete text on a list row with what the row knows", async () => {
    mine = [row("s1", "meeting-notes", { shares: [{ kind: "user", id: "audrey", mode: "read" }], enabledAgents: ["hr"] })];
    respond = (path) => path === "/api/skills/recipients" ? Response.json({ users: [{ id: "audrey", name: "Audrey", email: "audrey@example.test" }] }) : undefined;
    await mount();
    await vi.waitFor(() => expect(getByText(root, "Shared with Audrey")).toBeTruthy());
    actions(); click("Delete");
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    expect(dialog.querySelector("h3")?.textContent).toBe("Delete meeting-notes?");
    await vi.waitFor(() => expect(dialog.querySelector("p")?.textContent).toBe("Its share with Audrey goes too. HR stops using it. This can’t be undone."));
  });
});
