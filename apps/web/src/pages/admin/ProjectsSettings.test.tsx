// @vitest-environment jsdom
// Whole app with HTTP fixtures: the settings page and its navigation (seam of the Testing Decisions of ALG-1268).
import { fireEvent, findByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import App from "../../App";
import { resetCapabilitiesForTests } from "../../lib/capabilities";

const sessionState = vi.hoisted(() => ({ data: null as { user: { id: string; name: string; approved: boolean; role: string } } | null }));
vi.mock("../../auth/client", () => ({
  useSession: () => () => ({ data: sessionState.data, isPending: false }),
  signOut: vi.fn(),
}));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  localStorage.clear();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

type Setting = { use: string; chooseFolder: string; projectsFolder?: string; projectsFolderShort?: string };

function open(path = "/settings/admin/projects", options: {
  setting?: Partial<Setting>; role?: string; multiUser?: boolean; projects?: boolean;
  put?: (body: Partial<Setting>) => Response | undefined;
  folders?: (url: URL) => Response | Promise<Response>;
} = {}) {
  const multiUser = options.multiUser ?? true;
  const user = multiUser ? { id: "mira", name: "Mira", approved: true, role: options.role ?? "superadmin" } : undefined;
  sessionState.data = user ? { user } : null;
  let setting: Setting = { use: "anyone", chooseFolder: "superadmin", ...options.setting };
  const calls: string[] = [];
  const writes: unknown[] = [];
  history.replaceState(null, "", path);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const full = new URL(String(input), location.origin).pathname;
    calls.push(`${init?.method ?? "GET"} ${full}`);
    const resource = full.replace(/^\/api\/relay\/gateways\/[^/]+/, "");
    const extensions = options.projects === false ? {} : { projects: true };
    if (resource === "/api/capabilities") {
      return Response.json(resource === full
        ? { version: 2, multiUser, extensions, agents: [], user, apps: { available: false }, relayLink: { available: !multiUser } }
        : { version: 2, multiUser: true, extensions, user: { id: "operator", role: "superadmin" } });
    }
    if (resource === "/api/relay/gateways") return Response.json({ gateways: multiUser ? [] : [{ name: "Harbor" }] });
    if (resource === "/api/admin/projects/folders") {
      if (options.folders) return options.folders(new URL(String(input), location.origin));
      const path = new URL(String(input), location.origin).searchParams.get("path");
      if (path === null) return Response.json({ recent: [], places: [{ path: "~" }] });
      return Response.json({ path, found: true, folders: path === "~" ? [{ path: "~/notes" }, { path: "~/projects" }] : [] });
    }
    if (resource === "/api/admin/features") return Response.json({}, { status: 500 });
    if (resource === "/api/admin/projects") {
      if (init?.method !== "PUT") return Response.json(setting);
      const body = JSON.parse(String(init.body));
      writes.push(body);
      const answer = options.put?.(body);
      if (answer) return answer;
      setting = { ...setting, ...body };
      if (body.projectsFolder) setting.projectsFolderShort = body.projectsFolder.replace("/Users/mira", "~");
      return Response.json(setting);
    }
    return Response.json([]);
  });
  dispose = render(() => <App />, document.body);
  return { calls, writes };
}

const scope = () => within(document.body);
const page = async () => within(await findByRole(document.body, "main", { name: "Projects" }));
const sidebar = async () => within(await findByRole(document.body, "navigation", { name: "Settings" }));
const adminLinks = async () => (await sidebar()).getAllByRole("link")
  .filter((link) => link.getAttribute("href")?.startsWith("/settings/admin/")).map((link) => link.textContent?.trim());
const row = async (name: string) => (await page()).findByRole("radiogroup", { name });
const described = (group: HTMLElement) => group.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent);
const checked = (group: HTMLElement) => within(group).getByRole("radio", { checked: true }).textContent;

it("lists Projects below Skills for a superadmin and shows the current permissions", async () => {
  open();
  const use = await row("Who can use Projects");
  expect((await page()).getByText("Who can use projects on this gateway, and which folders they can reach.")).toBeTruthy();
  expect(described(use)).toEqual(["Applies to the Projects page and to New project.", "Every approved user can start projects and sees only their own."]);
  const choose = await row("Who can choose any folder");
  expect(described(choose)).toEqual(["They can start a project in a folder that already exists, such as a repo.", "Only superadmins can look through the folders on this gateway."]);
  for (const group of [use, choose]) expect(within(group).getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Off", "Superadmins", "Admins", "Anyone"]);
  expect([checked(use), checked(choose)]).toEqual(["Anyone", "Superadmins"]);
  const links = await adminLinks();
  expect(links[links.indexOf("Skills") + 1]).toBe("Projects");
  expect((await sidebar()).getByRole("link", { name: "Projects", current: "page" }).getAttribute("href")).toBe("/settings/admin/projects");
  expect(document.title).toContain("Projects");
});

it("saves each pick by itself and describes folder choosing by the lower of the two levels", async () => {
  const { writes } = open(undefined, { setting: { use: "anyone", chooseFolder: "anyone" } });
  const use = await row("Who can use Projects");
  const choose = await row("Who can choose any folder");
  const line = (group: HTMLElement) => described(group)[1];
  expect(line(choose)).toBe("Every approved user can look through the folders on this gateway.");
  fireEvent.click(within(use).getByRole("radio", { name: "Admins" }));
  await waitFor(() => expect(line(use)).toBe("Admins and superadmins use Projects."));
  await waitFor(() => expect(line(choose)).toBe("Admins and superadmins can look through the folders on this gateway."));
  expect(checked(choose)).toBe("Anyone");
  await waitFor(() => expect(use.getAttribute("aria-busy")).toBeNull());
  fireEvent.click(within(choose).getByRole("radio", { name: "Off" }));
  await waitFor(() => expect(line(choose)).toBe("Nobody can choose a folder. Each new project gets one in the Projects folder."));
  fireEvent.click(within(use).getByRole("radio", { name: "Off" }));
  await waitFor(() => expect(line(use)).toBe("Nobody can open or start projects. Their files stay where they are."));
  await waitFor(() => expect(line(choose)).toBe("Nobody uses Projects now."));
  expect(within(choose).getAllByRole("radio").every((radio) => (radio as HTMLButtonElement).disabled)).toBe(true);
  expect(writes).toEqual([{ use: "admin" }, { chooseFolder: "off" }, { use: "off" }]);
});

const folderSection = async () => (await page()).findByRole("region", { name: "Projects folder" });
const folderButton = async () => within(await folderSection()).findByRole("button", { name: /Choose a folder|Change the Projects folder/ });

it.each([
  ["anyone", "anyone", undefined],
  ["admin", "anyone", undefined],
  ["off", "off", undefined],
  ["admin", "superadmin", "Admins"],
  ["anyone", "admin", "Team members"],
  ["anyone", "superadmin", "Admins and team members"],
  ["anyone", "off", "Everyone"],
  ["superadmin", "off", "Everyone"],
])("without a folder, with use %s and folder choosing %s, names who is blocked", async (use, chooseFolder, who) => {
  open(undefined, { setting: { use, chooseFolder } });
  const section = await folderSection();
  expect(section.textContent).toContain("People who can’t choose a folder get a new one in here for each project. They can’t reach anything outside it.");
  const button = await folderButton();
  expect(button.textContent).toBe("Choose a folder");
  const note = document.getElementById(button.getAttribute("aria-describedby")!)!;
  expect(note.textContent).toBe(who ? `${who} can’t start projects until you choose one.` : "Not needed yet. Everyone who uses Projects can choose a folder.");
  expect(!!note.querySelector(".lucide-triangle-alert")).toBe(!!who);
});

it("chooses the Projects folder with the picker, which stays with the refusal of the gateway", async () => {
  const { writes, calls } = open(undefined, { put: (body) => body.projectsFolder === "~/notes"
    ? Response.json({ error: "Mage cannot use that folder." }, { status: 400 }) : undefined });
  fireEvent.click(await folderButton());
  const dialog = () => within(scope().getByRole("dialog", { name: "Choose the Projects folder" }));
  const option = (name: string) => waitFor(() => dialog().getByRole("option", { name }));
  // Without a current folder it opens at Home, with `projects` highlighted.
  expect((await option("projects")).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(await option("notes"));
  fireEvent.click(await waitFor(() => dialog().getByRole("button", { name: "Use “notes”" })));
  const error = await waitFor(() => dialog().getByRole("alert"));
  expect(error.textContent).toBe("Mage cannot use that folder.");
  fireEvent.click(dialog().getByRole("button", { name: "Home" }));
  fireEvent.click(await option("projects"));
  fireEvent.click(await waitFor(() => dialog().getByRole("button", { name: "Use “projects”" })));
  await waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull());
  const section = await folderSection();
  expect(within(section).getByRole("button", { name: "Change the Projects folder, now ~/projects" })).toBeTruthy();
  expect(writes).toEqual([{ projectsFolder: "~/notes" }, { projectsFolder: "~/projects" }]);
  expect(calls).toContain("GET /api/admin/projects/folders");
  expect(location.pathname).toBe("/settings/admin/projects");
});

it("shows only the check of the computer when the gateway of the settings does not answer", async () => {
  open("/settings/admin/projects?gateway=Harbor", { multiUser: false, folders: () => Response.json({ error: "gateway_offline" }, { status: 502 }) });
  fireEvent.click(await folderButton());
  const dialog = within(await scope().findByRole("dialog", { name: "Choose the Projects folder" }));
  expect((await dialog.findByText("Harbor isn’t answering.")).nextElementSibling!.textContent).toBe("Check that it’s awake and online.");
});

const drive = (input: URL) => {
  const path = input.searchParams.get("path");
  if (path === null) return Response.json({ recent: [], places: [{ path: "~" }, { path: "/Volumes/Archive" }] });
  if (path === "~/notes") return Response.json({ path, found: true, folders: [], problem: "permission" });
  return Response.json({ path, found: true, folders: path === "~" ? [{ path: "~/notes" }] : [{ path: "/Volumes/Archive/projects" }] });
};
const picker = async () => {
  fireEvent.click(await folderButton());
  return within(await scope().findByRole("dialog", { name: "Choose the Projects folder" }));
};

it("offers no choice of a drive, also when the picker opens below the start", async () => {
  open(undefined, { setting: { projectsFolder: "/Volumes/Archive/projects", projectsFolderShort: "/Volumes/Archive/projects" }, folders: drive });
  const dialog = await picker();
  await dialog.findByRole("option", { name: "projects" });
  expect(await dialog.findByText("Pick a folder inside")).toBeTruthy();
  expect(dialog.queryByRole("button", { name: /^Use/ })).toBeNull();
});

it("offers no choice of a folder with a known problem, also for its typed path", async () => {
  open(undefined, { folders: drive });
  const dialog = await picker();
  const field = dialog.getByRole("combobox");
  fireEvent.input(field, { target: { value: "~/notes/" } });
  await dialog.findByText("Mage has no permission to look in notes.");
  fireEvent.input(field, { target: { value: "~/notes" } });
  await dialog.findByRole("option", { name: "notes" });
  expect(dialog.queryByRole("button", { name: "Use “notes”" })).toBeNull();
});

it("keeps the Enter of the New folder field from the page behind the picker", async () => {
  const { writes } = open();
  const dialog = await picker();
  await dialog.findByRole("option", { name: "projects" });
  fireEvent.click(dialog.getByRole("button", { name: "New folder" }));
  const name = dialog.getByRole("textbox", { name: "New folder name" });
  fireEvent.input(name, { target: { value: "fresh" } });
  // The picker closes on this key. The default action would then press the control that gets the focus.
  expect(fireEvent.keyDown(name, { key: "Enter" })).toBe(false);
  await waitFor(() => expect(writes).toEqual([{ projectsFolder: "~/fresh" }]));
});

it("does not give Home a new name in New folder, also from the folder above it", async () => {
  const { writes } = open(undefined, { folders: (url) => {
    const path = url.searchParams.get("path");
    if (path === null) return Response.json({ recent: [], places: [{ path: "~" }] });
    if (path === "/Users/mira") return Response.json({ path: "~", found: true, folders: [] });
    return Response.json({ path, found: true, folders: path === "/Users" ? [{ path: "~" }] : [] });
  } });
  const dialog = await picker();
  fireEvent.input(dialog.getByRole("combobox"), { target: { value: "/Users/" } });
  fireEvent.click(await dialog.findByRole("button", { name: "New folder" }));
  fireEvent.input(dialog.getByRole("textbox", { name: "New folder name" }), { target: { value: "mira" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));
  expect((await dialog.findByRole("alert")).textContent).toBe("Users already has a folder called “mira”.");
  expect(writes).toEqual([]);
});

/** `/Users`, where Home is after the 1,000 folders that show. The answer for Home waits for `home()`. */
function cutUsers() {
  let home!: () => void;
  const answered = new Promise<void>((resolve) => { home = resolve; });
  const folders = async (url: URL) => {
    const path = url.searchParams.get("path");
    if (path === null) return Response.json({ recent: [], places: [{ path: "~" }] });
    if (path === "/Users/mira") {
      await answered;
      return Response.json({ path: "~", found: true, folders: [] });
    }
    if (path === "/Users/new") {
      await answered;
      return Response.json({ path, found: false, folders: [] });
    }
    return Response.json({ path, found: true, folders: [], cut: true });
  };
  return { home, folders };
}
const nameIn = async (dialog: Awaited<ReturnType<typeof picker>>, name: string) => {
  fireEvent.input(dialog.getByRole("combobox"), { target: { value: "/Users/" } });
  fireEvent.click(await dialog.findByRole("button", { name: "New folder" }));
  fireEvent.input(dialog.getByRole("textbox", { name: "New folder name" }), { target: { value: name } });
  fireEvent.click(dialog.getByRole("button", { name: "Create" }));
};

it("does not give Home a new name when the list above it is cut", async () => {
  const users = cutUsers();
  const { writes } = open(undefined, { folders: users.folders });
  const dialog = await picker();
  await nameIn(dialog, "mira");
  users.home();
  expect((await dialog.findByRole("alert")).textContent).toBe("Users already has a folder called “mira”.");
  expect(writes).toEqual([]);
});

it("saves nothing when the person cancels the new folder before the check ends", async () => {
  const users = cutUsers();
  const { writes } = open(undefined, { folders: users.folders });
  const dialog = await picker();
  await nameIn(dialog, "new");
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  users.home();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(writes).toEqual([]);
  expect(dialog.getByRole("button", { name: "Back" })).toBeTruthy();
});

it("saves nothing when the person types the same name again after a cancel", async () => {
  const users = cutUsers();
  const { writes } = open(undefined, { folders: users.folders });
  const dialog = await picker();
  await nameIn(dialog, "new");
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  fireEvent.click(await dialog.findByRole("button", { name: "New folder" }));
  fireEvent.input(await dialog.findByRole("textbox", { name: "New folder name" }), { target: { value: "new" } });
  users.home();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(writes).toEqual([]);
});

it("reads and saves on the linked gateway of the page", async () => {
  const { calls } = open("/settings/admin/projects?gateway=Harbor", { multiUser: false });
  const use = await row("Who can use Projects");
  fireEvent.click(within(use).getByRole("radio", { name: "Admins" }));
  await waitFor(() => expect(calls.filter((call) => call.endsWith("/admin/projects"))).toEqual([
    "GET /api/relay/gateways/Harbor/api/admin/projects",
    "PUT /api/relay/gateways/Harbor/api/admin/projects",
  ]));
});

it("sends a superadmin to Features while the projects extension is off", async () => {
  const { calls } = open(undefined, { projects: false });
  await waitFor(() => expect(location.pathname).toBe("/settings/admin/features"));
  expect(await adminLinks()).not.toContain("Projects");
  expect(calls).not.toContain("GET /api/admin/projects");
});

it.each([
  ["an admin", { role: "admin" }],
  ["a member", { role: "user" }],
  ["a single-user gateway", { multiUser: false }],
])("does not show Projects to %s", async (_, options) => {
  const { calls } = open("/settings/general", options);
  await sidebar();
  await waitFor(() => expect(calls).toContain("GET /api/capabilities"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  // A linked gateway has its own item, so look for the one of this gateway.
  expect(document.querySelector('a[href="/settings/projects"], a[href="/settings/admin/projects"]')).toBeNull();
});
