// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole, within } from "@testing-library/dom";
import { afterEach, expect, it, vi } from "vitest";
import { Suspense } from "solid-js";
import { render } from "solid-js/web";

const route = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  sessionUser: { id: "owner", name: "Thinh D.", email: "thinh@tobal.fr", role: "superadmin" } as
    | { id: string; name?: string; email?: string; role?: string }
    | undefined,
}));
const { fetchUsers, updateUser, startImpersonation } = vi.hoisted(() => ({
  fetchUsers: vi.fn(),
  updateUser: vi.fn(),
  startImpersonation: vi.fn(),
}));
vi.mock("../../api/admin", () => ({ fetchUsers, updateUser, startImpersonation }));
vi.mock("../../auth/client", () => ({ useSession: () => () => ({ data: route.sessionUser ? { user: route.sessionUser } : null }) }));
vi.mock("@solidjs/router", () => ({
  A: (props: Record<string, unknown>) => <a {...props} />,
  useSearchParams: () => [route.params, vi.fn()],
  useLocation: () => ({ pathname: "/settings/admin/users" }),
}));

import AdminUsersPage from "./Users";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  resetCapabilitiesForTests();
  route.params = {};
  route.sessionUser = { id: "owner", name: "Thinh D.", email: "thinh@tobal.fr", role: "superadmin" };
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

const people = [
  { id: "jm", name: "", email: "j.martin@outlook.fr", role: "user", approved: false, createdAt: "2026-12-19T10:00:00Z" },
  { id: "camille", name: "Camille Petit", email: "camille.petit@gmail.com", role: "user", approved: false, createdAt: "2026-12-18T10:00:00Z" },
  { id: "noe", name: "Noé G.", email: "noe@algodyn.ai", role: "user", approved: true, createdAt: "2026-11-20T10:00:00Z" },
  { id: "leo", name: "Léo R.", email: "leo@algodyn.ai", role: "user", approved: true, createdAt: "2025-09-02T10:00:00Z" },
  { id: "marc", name: "Marc B.", email: "marc@algodyn.ai", role: "user", approved: true, createdAt: "2025-06-12T10:00:00Z" },
  { id: "audrey", name: "Audrey U.", email: "audrey@algodyn.ai", role: "admin", approved: true, createdAt: "2025-03-06T10:00:00Z" },
  { id: "owner", name: "Thinh D.", email: "thinh@tobal.fr", role: "superadmin", approved: true, createdAt: "2025-03-04T10:00:00Z" },
];

async function mount() {
  setCapabilitiesForTests({ multiUser: true });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <AdminUsersPage />, root);
  await vi.waitFor(() => expect(root.textContent).toContain("Waiting for approval"));
  return root;
}

it("splits staff into waiting and approved sections, newest first", async () => {
  fetchUsers.mockResolvedValue(people);
  const root = await mount();
  expect(getByRole(root, "heading", { level: 1, name: "Users" })).toBeTruthy();
  expect(root.textContent).toContain("Approve people who sign in to this gateway and set who is an admin.");

  const waiting = getByRole(root, "region", { name: "Waiting for approval" });
  expect(within(waiting).getByRole("heading", { level: 2 }).textContent).toBe("Waiting for approval2");
  expect(within(waiting).getByText("They signed in but can’t use Mage until someone approves them.")).toBeTruthy();
  const waitingRows = within(waiting).getAllByRole("listitem");
  expect(within(waitingRows[0]!).getByText("Unnamed user")).toBeTruthy();
  expect(within(waitingRows[1]!).getByText("Camille Petit")).toBeTruthy();

  const approved = getByRole(root, "region", { name: "Approved" });
  expect(within(approved).getByRole("heading", { level: 2 }).textContent).toBe("Approved5");
  const approvedRows = within(approved).getAllByRole("listitem");
  for (const [index, name] of ["Noé G.", "Léo R.", "Marc B.", "Audrey U.", "Thinh D."].entries()) {
    expect(within(approvedRows[index]!).getByText(name)).toBeTruthy();
  }
});

it("shows each person's identity, join date and role controls", async () => {
  fetchUsers.mockResolvedValue(people);
  const root = await mount();
  const waiting = getByRole(root, "region", { name: "Waiting for approval" });
  const [unnamed, camille] = within(waiting).getAllByRole("listitem");
  expect(unnamed!.textContent).toContain("j.martin@outlook.fr");
  expect(unnamed!.textContent).toContain("Joined Dec 19, 2026");
  expect(within(unnamed!).getByText("JM")).toBeTruthy();
  expect(within(unnamed!).getByRole("button", { name: "Approve" })).toBeTruthy();
  expect(within(unnamed!).getByRole("button", { name: "Role of Unnamed user" })).toBeTruthy();
  expect(within(camille!).getByText("Camille Petit")).toBeTruthy();
  expect(within(camille!).getByRole("button", { name: "Role of Camille Petit" }).textContent).toBe("User");

  const approved = getByRole(root, "region", { name: "Approved" });
  const [noe, , marc, , own] = within(approved).getAllByRole("listitem");
  expect(within(noe!).queryByRole("button", { name: "Approve" })).toBeNull();
  expect(within(marc!).getByRole("button", { name: "Role of Marc B." })).toBeTruthy();
  expect(within(marc!).getByRole("button", { name: "Actions for Marc B." })).toBeTruthy();
  expect(within(own!).getByText("You")).toBeTruthy();
  expect(within(own!).getByText("Superadmin")).toBeTruthy();
  expect(within(own!).queryByRole("button", { name: "Role of Thinh D." })).toBeNull();
  expect(within(own!).queryByRole("button", { name: "Actions for Thinh D." })).toBeNull();
});

it("sends a role change at once and keeps the row busy until it settles", async () => {
  const deferred = Promise.withResolvers<void>();
  const updated = people.map((user) => user.id === "marc" ? { ...user, role: "admin" } : user);
  fetchUsers.mockResolvedValueOnce(people).mockResolvedValueOnce(updated);
  updateUser.mockReturnValue(deferred.promise);
  const root = await mount();
  const row = () => within(getByRole(root, "region", { name: "Approved" })).getAllByRole("listitem")[2]!;
  fireEvent.click(within(row()).getByRole("button", { name: "Role of Marc B." }));
  fireEvent.click(getByRole(root, "option", { name: "Admin" }));
  expect(updateUser).toHaveBeenCalledWith("marc", { role: "admin" }, undefined);
  expect(within(row()).getByRole("button", { name: "Role of Marc B." }).hasAttribute("disabled")).toBe(true);
  expect(within(row()).getByRole("button", { name: "Actions for Marc B." }).hasAttribute("disabled")).toBe(true);
  deferred.resolve();
  await vi.waitFor(() => expect(within(row()).getByRole("button", { name: "Role of Marc B." }).textContent).toBe("Admin"));
  expect(within(row()).getByRole("button", { name: "Role of Marc B." }).hasAttribute("disabled")).toBe(false);
});

it("reports a failed role change without the server message and clears it with Dismiss", async () => {
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
  fetchUsers.mockResolvedValue(people);
  updateUser.mockRejectedValue(new Error("Only a superadmin can change roles."));
  const root = await mount();
  const marc = () => within(getByRole(root, "region", { name: "Approved" })).getAllByRole("listitem")[2]!;
  fireEvent.click(within(marc()).getByRole("button", { name: "Role of Marc B." }));
  fireEvent.click(getByRole(root, "option", { name: "Superadmin" }));
  const alert = await vi.waitFor(() => getByRole(root, "alert"));
  expect(within(alert).getByText("Couldn’t change Marc B.’s role.")).toBeTruthy();
  expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  expect((scroll.mock.instances[0] as HTMLElement).contains(alert)).toBe(true);
  expect(root.textContent).not.toContain("Only a superadmin");
  expect(within(marc()).getByRole("button", { name: "Role of Marc B." }).hasAttribute("disabled")).toBe(false);
  const dismiss = within(alert).getByRole("button", { name: "Dismiss" });
  fireEvent.click(dismiss);
  expect(queryByRole(root, "alert")).toBeNull();
});

it("approves waiting people and revokes approval from the row menu", async () => {
  fetchUsers.mockResolvedValue(people);
  updateUser.mockResolvedValue(undefined);
  const root = await mount();
  const camille = within(getByRole(root, "region", { name: "Waiting for approval" })).getAllByRole("listitem")[1]!;
  fireEvent.click(within(camille).getByRole("button", { name: "Approve" }));
  expect(updateUser).toHaveBeenCalledWith("camille", { approved: true }, undefined);
  await vi.waitFor(() => expect(fetchUsers).toHaveBeenCalledTimes(2));
  const marc = within(getByRole(root, "region", { name: "Approved" })).getAllByRole("listitem")[2]!;
  fireEvent.click(within(marc).getByRole("button", { name: "Actions for Marc B." }));
  fireEvent.click(getByRole(root, "menuitem", { name: "Revoke approval" }));
  expect(updateUser).toHaveBeenCalledWith("marc", { approved: false }, undefined);
});

it("shows other action failures in the same notice, with the message or the fallback", async () => {
  fetchUsers.mockResolvedValue(people);
  updateUser.mockRejectedValueOnce(new Error("Cannot approve this person."));
  const root = await mount();
  const camille = () => within(getByRole(root, "region", { name: "Waiting for approval" })).getAllByRole("listitem")[1]!;
  fireEvent.click(within(camille()).getByRole("button", { name: "Approve" }));
  const alert = await vi.waitFor(() => getByRole(root, "alert"));
  expect(within(alert).getByText("Cannot approve this person.")).toBeTruthy();
  fireEvent.click(within(alert).getByRole("button", { name: "Dismiss" }));
  updateUser.mockRejectedValueOnce(new Error(""));
  fireEvent.click(within(camille()).getByRole("button", { name: "Approve" }));
  await vi.waitFor(() => expect(within(getByRole(root, "alert")).getByText("Update failed.")).toBeTruthy());
});

it("says to use the computer when the gateway refuses an approval on a signed-in device", async () => {
  fetchUsers.mockResolvedValue(people);
  updateUser.mockRejectedValue(new Error("computer_only"));
  const root = await mount();
  const camille = within(getByRole(root, "region", { name: "Waiting for approval" })).getAllByRole("listitem")[1]!;
  fireEvent.click(within(camille).getByRole("button", { name: "Approve" }));
  await vi.waitFor(() => expect(within(getByRole(root, "alert")).getByText("Open Mage on your computer to do this.")).toBeTruthy());
  fireEvent.click(within(getByRole(root, "alert")).getByRole("button", { name: "Dismiss" }));
  const marc = within(getByRole(root, "region", { name: "Approved" })).getAllByRole("listitem")[2]!;
  fireEvent.click(within(marc).getByRole("button", { name: "Role of Marc B." }));
  fireEvent.click(getByRole(root, "option", { name: "Admin" }));
  await vi.waitFor(() => expect(within(getByRole(root, "alert")).getByText("Open Mage on your computer to do this.")).toBeTruthy());
});

it("offers View as and Revoke approval in the row menu, and reports a failed View as", async () => {
  fetchUsers.mockResolvedValue(people);
  startImpersonation.mockRejectedValueOnce(new Error("Impersonation is off."));
  const root = await mount();
  const marc = () => within(getByRole(root, "region", { name: "Approved" })).getAllByRole("listitem")[2]!;
  fireEvent.click(within(marc()).getByRole("button", { name: "Actions for Marc B." }));
  expect(getByRole(root, "menu", { name: "Actions for Marc B." })).toBeTruthy();
  expect(getByRole(root, "separator")).toBeTruthy();
  const viewAs = getByRole(root, "menuitem", { name: "View as Marc" });
  expect(viewAs.textContent).toContain("See Mage as they do. Exit from the banner.");
  fireEvent.click(viewAs);
  expect(startImpersonation).toHaveBeenCalledWith("marc");
  const alert = await vi.waitFor(() => getByRole(root, "alert"));
  expect(within(alert).getByText("Impersonation is off.")).toBeTruthy();
  expect(within(marc()).getByRole("button", { name: "Actions for Marc B." }).hasAttribute("disabled")).toBe(false);
  fireEvent.click(within(alert).getByRole("button", { name: "Dismiss" }));
  startImpersonation.mockRejectedValueOnce(new Error(""));
  fireEvent.click(within(marc()).getByRole("button", { name: "Actions for Marc B." }));
  fireEvent.click(getByRole(root, "menuitem", { name: "View as Marc" }));
  await vi.waitFor(() => expect(within(getByRole(root, "alert")).getByText("Impersonation failed.")).toBeTruthy());
});

it("offers View as on waiting rows and names an unnamed person as this user", async () => {
  fetchUsers.mockResolvedValue(people);
  const root = await mount();
  const unnamed = within(getByRole(root, "region", { name: "Waiting for approval" })).getAllByRole("listitem")[0]!;
  fireEvent.click(within(unnamed).getByRole("button", { name: "Actions for j.martin@outlook.fr" }));
  expect(getByRole(root, "menuitem", { name: "View as this user" })).toBeTruthy();
  expect(queryByRole(root, "menuitem", { name: "Revoke approval" })).toBeNull();
  expect(queryByRole(root, "separator")).toBeNull();
});


it("shows plain roles and only Revoke approval to an admin, without menus on empty rows", async () => {
  route.sessionUser = { id: "audrey", name: "Audrey U.", email: "audrey@algodyn.ai", role: "admin" };
  fetchUsers.mockResolvedValue(people);
  const root = await mount();
  expect(queryByRole(root, "button", { name: /^Role of / })).toBeNull();

  const waiting = getByRole(root, "region", { name: "Waiting for approval" });
  const camille = within(waiting).getAllByRole("listitem")[1]!;
  expect(within(camille).getByRole("button", { name: "Approve" })).toBeTruthy();
  expect(within(camille).getByText("User")).toBeTruthy();
  expect(within(camille).queryByRole("button", { name: /^Actions for / })).toBeNull();

  const approved = getByRole(root, "region", { name: "Approved" });
  const rows = within(approved).getAllByRole("listitem");
  const leo = rows[1]!;
  expect(within(leo).getByText("User")).toBeTruthy();
  fireEvent.click(within(leo).getByRole("button", { name: "Actions for Léo R." }));
  expect(getByRole(root, "menuitem", { name: "Revoke approval" })).toBeTruthy();
  expect(queryByRole(root, "menuitem", { name: /^View as/ })).toBeNull();
  expect(queryByRole(root, "separator")).toBeNull();
  fireEvent.keyDown(document, { key: "Escape" });

  const own = rows[3]!;
  expect(within(own).getByText("You")).toBeTruthy();
  expect(within(own).getByText("Admin")).toBeTruthy();
  expect(within(own).queryByRole("button", { name: "Actions for Audrey U." })).toBeNull();

  const thinh = rows[4]!;
  expect(within(thinh).getByText("Superadmin")).toBeTruthy();
  fireEvent.click(within(thinh).getByRole("button", { name: "Actions for Thinh D." }));
  expect(getByRole(root, "menuitem", { name: "Revoke approval" })).toBeTruthy();
});

function stubLinkedCapabilities(user: { id: string; role: string }) {
  route.params = { gateway: "Harbor" };
  route.sessionUser = undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/api/relay/gateways/Harbor/api/capabilities")) {
      return new Response(JSON.stringify({
        version: 2, multiUser: true, extensions: {}, agents: [], apps: { available: false }, user,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`Unexpected fetch ${url}`);
  }));
}

it("keeps the linked lead and hides View as on a linked gateway, keeping Revoke approval in the menu", async () => {
  stubLinkedCapabilities({ id: "operator", role: "superadmin" });
  fetchUsers.mockResolvedValue(people);
  const root = await mount();
  expect(root.textContent).toContain("Approve people who sign in to Harbor and set who is an admin.");
  expect(fetchUsers).toHaveBeenCalledWith("Harbor");

  const waiting = getByRole(root, "region", { name: "Waiting for approval" });
  const unnamed = within(waiting).getAllByRole("listitem")[0]!;
  expect(within(unnamed).getByRole("button", { name: "Role of Unnamed user" })).toBeTruthy();
  expect(within(unnamed).queryByRole("button", { name: "Actions for j.martin@outlook.fr" })).toBeNull();

  const approved = getByRole(root, "region", { name: "Approved" });
  const marc = within(approved).getAllByRole("listitem")[2]!;
  fireEvent.click(within(marc).getByRole("button", { name: "Actions for Marc B." }));
  expect(getByRole(root, "menuitem", { name: "Revoke approval" })).toBeTruthy();
  expect(queryByRole(root, "menuitem", { name: /^View as/ })).toBeNull();
  expect(queryByRole(root, "separator")).toBeNull();
});

it("keeps the Admin view and the linked lead on a linked gateway", async () => {
  stubLinkedCapabilities({ id: "audrey", role: "admin" });
  fetchUsers.mockResolvedValue(people);
  const root = await mount();
  expect(root.textContent).toContain("Approve people who sign in to Harbor and set who is an admin.");
  expect(queryByRole(root, "button", { name: /^Role of / })).toBeNull();
  const approved = getByRole(root, "region", { name: "Approved" });
  const rows = within(approved).getAllByRole("listitem");
  expect(within(rows[3]!).getByText("You")).toBeTruthy();
  expect(within(rows[3]!).getByText("Admin")).toBeTruthy();
  expect(within(rows[3]!).queryByRole("button", { name: "Actions for Audrey U." })).toBeNull();
  fireEvent.click(within(rows[1]!).getByRole("button", { name: "Actions for Léo R." }));
  expect(getByRole(root, "menuitem", { name: "Revoke approval" })).toBeTruthy();
  expect(queryByRole(root, "menuitem", { name: /^View as/ })).toBeNull();
});



it("shows its own skeleton inside the app's Suspense while the users load", async () => {
  fetchUsers.mockReturnValue(new Promise(() => {}));
  setCapabilitiesForTests({ multiUser: true });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <Suspense fallback={<p>App loading…</p>}><AdminUsersPage /></Suspense>, root);
  await vi.waitFor(() => expect(getByRole(root, "status", { name: "Loading" })).toBeTruthy());
  expect(root.textContent).not.toContain("App loading");
});

it("shows an approval at once with the row locked, and follows the directory after it", async () => {
  const deferred = Promise.withResolvers<void>();
  fetchUsers.mockResolvedValue(people);
  updateUser.mockReturnValue(deferred.promise);
  const root = await mount();
  const row = () => within(root).getAllByRole("listitem").find((item) => item.textContent?.includes("Camille Petit"))!;
  fireEvent.click(within(row()).getByRole("button", { name: "Approve" }));
  expect(getByRole(root, "region", { name: "Approved" }).contains(row())).toBe(true);
  expect(within(row()).queryByRole("button", { name: "Approve" })).toBeNull();
  expect(within(row()).getByRole("button", { name: "Role of Camille Petit" }).hasAttribute("disabled")).toBe(true);
  expect(within(row()).getByRole("button", { name: "Actions for Camille Petit" }).hasAttribute("disabled")).toBe(true);
  deferred.resolve();
  await vi.waitFor(() => expect(within(row()).getByRole("button", { name: "Approve" }).hasAttribute("disabled")).toBe(false));
  expect(within(row()).getByRole("button", { name: "Role of Camille Petit" }).hasAttribute("disabled")).toBe(false);
  expect(within(row()).getByRole("button", { name: "Actions for Camille Petit" }).hasAttribute("disabled")).toBe(false);
});

it("shows a skeleton while the users load", async () => {
  fetchUsers.mockReturnValue(new Promise(() => {}));
  setCapabilitiesForTests({ multiUser: true });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <AdminUsersPage />, root);
  await vi.waitFor(() => expect(getByRole(root, "status", { name: "Loading" })).toBeTruthy());
});

it("shows a load error notice whose Retry reloads the users", async () => {
  fetchUsers.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(people);
  setCapabilitiesForTests({ multiUser: true });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <AdminUsersPage />, root);
  const alert = await vi.waitFor(() => getByRole(root, "alert"));
  expect(alert.textContent).toContain("Couldn’t load the users.");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await vi.waitFor(() => expect(getByRole(root, "region", { name: "Waiting for approval" })).toBeTruthy());
  expect(fetchUsers).toHaveBeenCalledTimes(2);
  expect(queryByRole(root, "alert")).toBeNull();
});

it("shows an explicit empty message when nobody has signed in", async () => {
  fetchUsers.mockResolvedValue([]);
  setCapabilitiesForTests({ multiUser: true });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <AdminUsersPage />, root);
  await vi.waitFor(() => expect(root.textContent).toContain("No users found."));
  expect(queryByRole(root, "region")).toBeNull();
});

it("shows Everyone when nobody is waiting", async () => {
  fetchUsers.mockResolvedValue(people.filter((user) => user.approved));
  const root = await (async () => {
    setCapabilitiesForTests({ multiUser: true });
    const element = document.createElement("div");
    document.body.append(element);
    dispose = render(() => <AdminUsersPage />, element);
    await vi.waitFor(() => expect(element.textContent).toContain("Everyone"));
    return element;
  })();
  expect(queryByRole(root, "region", { name: "Waiting for approval" })).toBeNull();
  const everyone = getByRole(root, "region", { name: "Everyone" });
  expect(within(everyone).getByRole("heading", { level: 2 }).textContent).toBe("Everyone5");
});

it("falls back to No email and Joined Unknown for missing or invalid person data", async () => {
  route.sessionUser = { id: "owner", name: "Thinh D.", email: "thinh@tobal.fr", role: "superadmin" };
  fetchUsers.mockResolvedValue([
    { id: "one", name: null, email: null, role: "user", approved: true },
    { id: "two", name: "", email: "", role: "unknown", approved: true, createdAt: "not-a-date" },
    { id: "owner", name: "Thinh D.", email: "thinh@tobal.fr", role: ["superadmin"], approved: true, createdAt: "2025-03-04T10:00:00Z" },
  ]);
  setCapabilitiesForTests({ multiUser: true });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <AdminUsersPage />, root);
  await vi.waitFor(() => expect(root.textContent).toContain("Joined Unknown"));
  const approved = getByRole(root, "region", { name: "Everyone" });
  for (const row of within(approved).getAllByRole("listitem").slice(0, 2)) {
    expect(within(row).getByText("No email")).toBeTruthy();
    expect(within(row).getByText("Joined Unknown")).toBeTruthy();
    expect(within(row).getByText("Unnamed user")).toBeTruthy();
  }
  expect(within(within(approved).getAllByRole("listitem")[2]!).getByText("Superadmin")).toBeTruthy();
});

it("shows user photos with initials when photos are missing or fail", async () => {
  fetchUsers.mockResolvedValue([
    { id: "ada", name: "Ada Lovelace", email: "ada@example.test", image: "https://lh3.googleusercontent.com/ada", role: "user", approved: true },
    { id: "bob", name: "Bob Ross", email: "bob@example.test", image: null, role: "user", approved: true },
  ]);
  const root = document.createElement("div");
  document.body.append(root);
  setCapabilitiesForTests({ multiUser: true });
  dispose = render(() => <AdminUsersPage />, root);
  await vi.waitFor(() => expect(root.textContent).toContain("Ada Lovelace"));
  const rows = within(root).getAllByRole("listitem");
  expect(within(rows[0]!).getByText("Ada Lovelace")).toBeTruthy();
  expect(within(rows[1]!).getByText("Bob Ross")).toBeTruthy();
  const photo = root.querySelector("img");
  expect(photo?.getAttribute("src")).toBe("https://lh3.googleusercontent.com/ada");
  expect(within(rows[1]!).getByText("BR")).toBeTruthy();
  photo!.dispatchEvent(new Event("error"));
  await vi.waitFor(() => expect(within(rows[0]!).getByText("AL")).toBeTruthy());
  expect(root.querySelector("img")).toBeNull();
});

it("rolls a role back when the save fails, and keeps the rows and the focus during the refresh", async () => {
  const save = Promise.withResolvers<void>();
  fetchUsers.mockImplementation(async () => structuredClone(people));
  updateUser.mockReturnValueOnce(save.promise);
  const root = await mount();
  const role = () => getByRole(root, "button", { name: "Role of Léo R." });
  const other = getByRole(root, "button", { name: "Role of Marc B." });
  other.focus();
  fireEvent.click(role());
  fireEvent.click(getByRole(document.body, "option", { name: /^Admin/ }));
  expect(role().textContent).toContain("Admin");
  save.reject(new Error("offline"));
  await vi.waitFor(() => expect(getByRole(root, "alert").textContent).toContain("Couldn’t change Léo R.’s role."));
  expect(role().textContent).toContain("User");
  updateUser.mockResolvedValueOnce(undefined);
  fireEvent.click(within(root).getAllByRole("button", { name: "Approve" })[0]!);
  await vi.waitFor(() => expect(fetchUsers).toHaveBeenCalledTimes(2));
  expect(getByRole(root, "button", { name: "Role of Marc B." })).toBe(other);
});
