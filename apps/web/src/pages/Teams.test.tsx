// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary, Suspense } from "solid-js";
import { render } from "solid-js/web";
import { within } from "@testing-library/dom";
import type { Team } from "../api/teams";
import { defaultAvatarSources, defaultAvatarUrl } from "../lib/default-avatar.fixture";

const mocks = vi.hoisted(() => ({
  fetchTeams: vi.fn(),
  fetchTeamlessUsers: vi.fn(),
  addTeamMember: vi.fn(),
  createTeam: vi.fn(),
  updateTeam: vi.fn(),
  fetchTeamMembers: vi.fn(),
  fetchTeamAgents: vi.fn(),
  fetchUsers: vi.fn(),
  fetchAgents: vi.fn(),
  useSession: vi.fn(),
}));

vi.mock("../api/teams", () => ({
  ...mocks,
  deleteTeam: vi.fn(),
  fetchDeleteTeamPreview: vi.fn(),
  removeForkFromTeam: vi.fn(),
  setTeamMembers: vi.fn(),
}));
vi.mock("../api/admin", () => ({ fetchUsers: mocks.fetchUsers }));
vi.mock("../api/agents", () => ({ fetchAgents: mocks.fetchAgents }));
vi.mock("../auth/client", () => ({ useSession: mocks.useSession }));
vi.mock("@solidjs/router", () => ({
  A: (props: { href?: string; children?: unknown }) => {
    const anchor = document.createElement("a");
    if (props.href) anchor.setAttribute("href", props.href);
    if (typeof props.children === "string") anchor.textContent = props.children;
    return anchor;
  },
}));

import { clearCached } from "../api/cache";
import { Teams } from "./Teams";

const team: Team = {
  id: "team-1", name: "Research", description: null, color: "#6b7280",
  icon: "fa-solid fa-users", allUsers: false, private: true, memberCount: 1, canManage: true,
  createdBy: "admin", createdAt: "2026-10-07",
};

describe("team organization", () => {
  let container: HTMLDivElement;
  let dispose: () => void;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.fetchTeams.mockResolvedValue([team, { ...team, id: "foreign", name: "HR", canManage: false }]);
    mocks.fetchTeamlessUsers.mockResolvedValue([{ id: "newcomer", name: "Newcomer", email: "new@example.test", approved: false, role: "user" }]);
    mocks.addTeamMember.mockResolvedValue({ teamId: team.id, allUsers: false, members: [] });
    mocks.fetchTeamMembers.mockResolvedValue({ teamId: team.id, allUsers: false, members: [{ id: "user-1", name: "Member", email: null }] });
    mocks.fetchTeamAgents.mockResolvedValue([]);
    mocks.fetchUsers.mockResolvedValue([]);
    mocks.fetchAgents.mockResolvedValue([]);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "superadmin" } } }));
    container = document.createElement("div");
    document.body.append(container);
    dispose = render(() => <Teams />, container);
  });

  afterEach(() => {
    dispose();
    container.remove();
  });

  const rowFor = (name: string) => within(container).getAllByRole("listitem")
    .find((row) => within(row).queryByText(name, { exact: true }) !== null);
  const button = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>("button")]
    .find((item) => item.textContent?.trim() === label);
  async function click(label: string) {
    await vi.waitFor(() => {
      const found = button(container, label);
      expect(found).toBeDefined();
      found!.click();
    });
  }
  async function openMembers(name: string) {
    await vi.waitFor(() => expect(rowFor(name)).toBeDefined());
    within(rowFor(name)!).getByRole("button", { name: "Members" }).click();
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).not.toBeNull());
  }
  async function openRowMenu(name: string) {
    await vi.waitFor(() => expect(rowFor(name)).toBeDefined());
    within(rowFor(name)!).getByRole("button", { name: `More for ${name}` }).click();
    await vi.waitFor(() => expect(within(rowFor(name)!).getByRole("menu")).toBeTruthy());
    return within(rowFor(name)!);
  }
  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]')!;
  const noTeamSection = () => within(container).queryByRole("region", { name: "No team" });

  it("draws legacy and current team icons and falls back for unknown values", async () => {
    dispose();
    clearCached();
    mocks.fetchTeams.mockResolvedValue([
      { ...team, icon: "fa-solid fa-rocket" },
      { ...team, id: "current", name: "Current", icon: "star" },
      { ...team, id: "unknown", name: "Unknown", icon: "removed-icon" },
    ]);
    dispose = render(() => <Teams />, container);

    const expected = [
      ["Research", "rocket"],
      ["Current", "star"],
      ["Unknown", "users"],
    ] as const;
    for (const [name, glyph] of expected) {
      const row = await vi.waitFor(() => {
        const match = rowFor(name);
        expect(match?.querySelector(`svg.lucide-${glyph}`)).toBeTruthy();
        return match!;
      });
      within(row).getByRole("button", { name: "Members" }).click();
      await vi.waitFor(() => expect(container.querySelector(`[role="dialog"] svg.lucide-${glyph}`)).toBeTruthy());
      await click("Close");
    }
  });

  it("keeps a legacy icon on unrelated edits and saves a chosen Lucide name", async () => {
    mocks.updateTeam.mockImplementation(async (_id, draft) => {
      mocks.fetchTeams.mockResolvedValue([{ ...team, ...draft }]);
    });
    await openRowMenu("Research");
    (await vi.waitFor(() => within(rowFor("Research")!).queryByRole("menuitem", { name: "Edit name and look" })))!.click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    await click("Save");
    await vi.waitFor(() => expect(mocks.updateTeam).toHaveBeenLastCalledWith(
      team.id, expect.objectContaining({ icon: "fa-solid fa-users" }), undefined,
    ));
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeNull());

    await openRowMenu("Research");
    within(rowFor("Research")!).getByRole("menuitem", { name: "Edit name and look" }).click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    const rocket = dialog().querySelector<HTMLButtonElement>('button[aria-label="rocket"]')!;
    rocket.click();
    await click("Save");
    await vi.waitFor(() => expect(mocks.updateTeam).toHaveBeenLastCalledWith(
      team.id, expect.objectContaining({ icon: "rocket" }), undefined,
    ));
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeNull());
    await openRowMenu("Research");
    within(rowFor("Research")!).getByRole("menuitem", { name: "Edit name and look" }).click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog().querySelector('button[aria-label="rocket"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("places a pending team-less newcomer using only manageable teams", async () => {
    await vi.waitFor(() => expect(noTeamSection()).toBeTruthy());
    const section = noTeamSection()!;
    expect(within(section).getByRole("heading", { level: 2 }).textContent).toBe("No team1");
    expect(section.textContent).toContain("Newcomer");
    expect(section.textContent).toContain("new@example.test");
    expect(section.textContent).toContain("Pending");
    expect(section.textContent).toContain("They chat only with public agents until they join a team.");
    const picker = within(section).getByRole("button", { name: "Team for Newcomer" });
    expect(picker.textContent).toContain("Choose a team");
    picker.click();
    await vi.waitFor(() => expect(within(section).getByRole("listbox")).toBeTruthy());
    const options = within(section).getAllByRole("option");
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual(["Research"]);
    options[0]!.click();
    const add = button(section, "Add to team")!;
    expect(add.disabled).toBe(false);
    add.click();
    await vi.waitFor(() => expect(mocks.addTeamMember).toHaveBeenCalledWith(team.id, "newcomer", undefined));
    await vi.waitFor(() => expect(container.textContent).toContain("Everyone is in a team."));
    expect(container.textContent).not.toContain("Newcomer");
  });

  it("shows photos and initials in the No team directory", async () => {
    dispose();
    clearCached();
    mocks.fetchTeams.mockResolvedValue([]);
    mocks.fetchTeamlessUsers.mockResolvedValue([
      { id: "ada", name: "Ada Lovelace", email: "ada@example.test", image: "https://lh3.googleusercontent.com/ada", approved: true, role: "user" },
      { id: "bob", name: "Bob Ross", email: "bob@example.test", image: null, approved: true, role: "user" },
    ]);
    dispose = render(() => <Teams />, container);
    await vi.waitFor(() => expect(container.textContent).toContain("No team2"));
    const rows = within(container).getAllByRole("listitem");
    const ada = [...rows].find((row) => row.textContent?.includes("Ada Lovelace"))!;
    const bob = [...rows].find((row) => row.textContent?.includes("Bob Ross"))!;
    const photo = ada.querySelector("img");
    expect(photo?.getAttribute("src")).toBe("https://lh3.googleusercontent.com/ada");
    expect(within(bob).getByText("BR")).toBeTruthy();
    photo!.dispatchEvent(new Event("error"));
    expect(within(ada).getByText("AL")).toBeTruthy();
  });

  it("keeps placement retryable after failure and the rest of the page usable during a hung add", async () => {
    mocks.addTeamMember.mockRejectedValueOnce(new Error("Placement failed"));
    await vi.waitFor(() => expect(noTeamSection()).toBeTruthy());
    const section = noTeamSection()!;
    within(section).getByRole("button", { name: "Team for Newcomer" }).click();
    await vi.waitFor(() => expect(within(section).getByRole("option", { name: "Research" })).toBeTruthy());
    within(section).getByRole("option", { name: "Research" }).click();
    await click("Add to team");
    await vi.waitFor(() => expect(within(section).getByRole("alert").textContent).toContain("Placement failed"));
    expect(container.textContent).toContain("Newcomer");
    mocks.addTeamMember.mockImplementation(() => new Promise(() => {}));
    await click("Add to team");
    const adding = [...section.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === "Adding…")!;
    expect(adding.disabled).toBe(true);
    adding.click();
    expect(mocks.addTeamMember).toHaveBeenCalledTimes(2);
    await openMembers("Research");
    await click("Close");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("disables placement with a hint for staff who manage no teams", async () => {
    dispose();
    clearCached();
    mocks.fetchTeams.mockResolvedValue([{ ...team, canManage: false }]);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "admin" } } }));
    dispose = render(() => <Teams />, container);
    await vi.waitFor(() => expect(noTeamSection()).toBeTruthy());
    const section = noTeamSection()!;
    expect(within(section).getByRole("button", { name: "Team for Newcomer" }).hasAttribute("disabled")).toBe(true);
    expect(section.textContent).toContain("You do not manage any teams.");
    expect(section.textContent).toContain("They chat only with public agents until they join a team. You can add people to the teams you’re in.");
  });

  it("keeps teams usable when the No team directory fails to load", async () => {
    dispose();
    clearCached();
    mocks.fetchTeamlessUsers.mockRejectedValue(new Error("Directory offline"));
    dispose = render(() => <ErrorBoundary fallback={<p>Page failed</p>}><Teams /></ErrorBoundary>, container);
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("Directory offline"));
    expect(container.textContent).toContain("Research");
    expect(container.textContent).not.toContain("Everyone is in a team");
    await openMembers("Research");
    await click("Close");
  });

  it("shows Public and Private badges on the team's owned agents", async () => {
    mocks.fetchTeamAgents.mockResolvedValue([
      { sourcePoolId: "old-sales-id", forkAgentId: "sales", public: true, assignment: { mode: "list", teamIds: [team.id] } },
      { sourcePoolId: "support", forkAgentId: "support", public: false, assignment: { mode: "list", teamIds: [team.id] } },
    ]);
    mocks.fetchAgents.mockResolvedValue([
      { id: "sales", name: "Sales Assistant", avatar: "/api/agents/sales/avatar" },
      { id: "support", name: "Support Assistant" },
    ]);
    await openMembers("Research");
    await vi.waitFor(() => expect(dialog().textContent).toContain("Sales Assistant"));
    expect(dialog().querySelector('img[src="/api/agents/sales/avatar"]')).not.toBeNull();
    const rows = within(dialog()).getAllByRole("listitem");
    expect(rows.find((row) => row.textContent?.includes("Sales"))?.textContent).toContain("Public");
    expect(rows.find((row) => row.textContent?.includes("Support"))?.textContent).toContain("Private");
  });

  it("falls back to the fork id for agents the viewer cannot resolve", async () => {
    mocks.fetchTeamAgents.mockResolvedValue([
      { sourcePoolId: "sales", forkAgentId: "sales", public: false, assignment: { mode: "list", teamIds: [team.id] } },
      { sourcePoolId: "local-dev", forkAgentId: "local-dev", public: true, assignment: { mode: "list", teamIds: [team.id] } },
    ]);
    mocks.fetchAgents.mockResolvedValue([{ id: "sales", name: "Sales Assistant" }]);
    await openMembers("Research");
    await vi.waitFor(() => expect(dialog().textContent).toContain("Sales Assistant"));
    const rows = within(dialog()).getAllByRole("listitem");
    expect(rows.find((row) => row.textContent?.includes("local-dev"))).toBeTruthy();
  });

  it("shows the default avatar for a team agent with no avatar", async () => {
    mocks.fetchTeamAgents.mockResolvedValue([
      { sourcePoolId: "support", forkAgentId: "support", public: false, assignment: { mode: "list", teamIds: [team.id] } },
    ]);
    mocks.fetchAgents.mockResolvedValue([{ id: "support", name: "Support" }]);
    await openMembers("Research");
    await vi.waitFor(() => expect(defaultAvatarSources(dialog())).toContain(defaultAvatarUrl("support")));
  });

  it("shows member photos with initials for absent or failed photos", async () => {
    mocks.fetchTeamMembers.mockResolvedValue({ teamId: team.id, allUsers: false, members: [
      { id: "ada", name: "Ada Lovelace", email: "ada@example.test", image: "https://lh3.googleusercontent.com/ada" },
      { id: "bob", name: "Bob Ross", email: "bob@example.test", image: null },
    ] });
    await openMembers("Research");
    const photo = await vi.waitFor(() => {
      const image = dialog().querySelector<HTMLImageElement>('img[src="https://lh3.googleusercontent.com/ada"]');
      expect(image).not.toBeNull();
      return image!;
    });
    const bob = within(dialog()).getAllByRole("listitem").find((row) => row.textContent?.includes("Bob Ross"))!;
    const ada = within(dialog()).getAllByRole("listitem").find((row) => row.textContent?.includes("Ada Lovelace"))!;
    expect(within(bob).getByText("BR")).toBeTruthy();
    photo.dispatchEvent(new Event("error"));
    expect(within(ada).getByText("AL")).toBeTruthy();
  });

  it("asks before removing an agent from the team", async () => {
    const { removeForkFromTeam } = await import("../api/teams");
    vi.mocked(removeForkFromTeam).mockResolvedValue(undefined as never);
    mocks.fetchTeamAgents.mockResolvedValue([{ sourcePoolId: "sales", forkAgentId: "sales", public: false, assignment: { mode: "list", teamIds: [team.id] } }]);
    mocks.fetchAgents.mockResolvedValue([{ id: "sales", name: "Sales" }]);
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await openMembers("Research");
    const remove = await vi.waitFor(() => {
      const found = dialog().querySelector<HTMLButtonElement>('[aria-label="Remove Sales from team"]');
      expect(found).not.toBeNull();
      return found!;
    });
    remove.click();
    const confirm = () => container.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(confirm()?.textContent).toContain("If you remove Sales from this team, Sales has no team. Only a superadmin can assign Sales to a team again.");
    expect(within(container).queryByRole("dialog")).toBeNull();
    expect(removeForkFromTeam).not.toHaveBeenCalled();
    button(confirm()!, "Remove")!.click();
    await vi.waitFor(() => expect(removeForkFromTeam).toHaveBeenCalledWith("sales", team.id, undefined));
    await vi.waitFor(() => expect(confirm()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog().querySelector('[aria-label="Close"]')));
  });

  it("keeps the staged picker choice and focus when cancelling a removal", async () => {
    mocks.fetchTeamAgents.mockResolvedValue([{ sourcePoolId: "sales", forkAgentId: "sales", public: false, assignment: { mode: "list", teamIds: [team.id] } }]);
    mocks.fetchAgents.mockResolvedValue([{ id: "sales", name: "Sales" }]);
    mocks.fetchUsers.mockResolvedValue([{ id: "user-2", name: "Dana", email: "dana@example.test", role: "user", approved: true }]);
    await openMembers("Research");
    const search = await vi.waitFor(() => {
      const input = dialog().querySelector<HTMLInputElement>('[role="combobox"]');
      expect(input?.disabled).toBe(false);
      return input!;
    });
    search.value = "dana";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    const option = await vi.waitFor(() => {
      const found = dialog().querySelector<HTMLElement>('[role="option"]');
      expect(found).not.toBeNull();
      return found!;
    });
    option.click();
    expect(search.value).toContain("Dana");
    expect(button(dialog(), "Add")!.disabled).toBe(false);
    const remove = await vi.waitFor(() => {
      const found = dialog().querySelector<HTMLButtonElement>('[aria-label="Remove Sales from team"]');
      expect(found).not.toBeNull();
      return found!;
    });
    remove.focus();
    remove.click();
    const confirm = await vi.waitFor(() => {
      const found = container.querySelector<HTMLElement>('[role="alertdialog"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(within(container).queryByRole("dialog")).toBeNull();
    button(confirm, "Cancel")!.click();
    await vi.waitFor(() => expect(container.querySelector('[role="alertdialog"]')).toBeNull());
    expect(dialog().querySelector<HTMLInputElement>('[role="combobox"]')!.value).toContain("Dana");
    expect(button(dialog(), "Add")!.disabled).toBe(false);
    expect(document.activeElement).toBe(remove);
  });

  it("adds a searched member with Enter, stages All users, and saves from the footer", async () => {
    const { setTeamMembers } = await import("../api/teams");
    vi.mocked(setTeamMembers).mockResolvedValue({ teamId: team.id, allUsers: false, members: [] });
    mocks.fetchUsers.mockResolvedValue([{ id: "user-2", name: "Dana", email: "dana@example.test", role: "user", approved: true }]);
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await openMembers("Research");
    const search = await vi.waitFor(() => {
      const input = dialog().querySelector<HTMLInputElement>('[role="combobox"]');
      expect(input?.disabled).toBe(false);
      return input!;
    });
    const save = () => button(dialog(), "Save")!;
    expect(save().disabled).toBe(true);
    search.value = "dana@";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(dialog().querySelector('[role="option"]')).not.toBeNull());
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(search.value).toBe("");
    expect(dialog().textContent).toContain("dana@example.test");
    const allUsers = dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(allUsers.closest("label")?.textContent).toContain("All users");
    allUsers.click();
    expect(dialog().querySelector('[role="combobox"]')).toBeNull();
    allUsers.click();
    expect(dialog().textContent).toContain("Cancel");
    save().click();
    await vi.waitFor(() => expect(setTeamMembers).toHaveBeenCalledWith(team.id, { mode: "list", userIds: ["user-1", "user-2"] }, undefined));
    await vi.waitFor(() => expect(container.querySelector('[role="dialog"]')).toBeNull());
  });

  it("says why member search is disabled when every user is in the team", async () => {
    mocks.fetchUsers.mockResolvedValue([{ id: "user-1", name: "Member", email: null, role: "user", approved: true }]);
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await openMembers("Research");
    await vi.waitFor(() => {
      const search = dialog().querySelector<HTMLInputElement>('[role="combobox"]')!;
      expect(search.disabled).toBe(true);
      expect(search.placeholder).toBe("All users are already in this team");
    });
  });

  it("asks before closing with unsaved member changes", async () => {
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await openMembers("Research");
    await vi.waitFor(() => expect(dialog().textContent).toContain("Member"));
    dialog().querySelector<HTMLButtonElement>('[aria-label="Remove Member"]')!.click();
    button(dialog(), "Cancel")!.click();
    const confirm = () => container.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(confirm()?.textContent).toContain("unsaved changes");
    expect(within(container).queryByRole("dialog")).toBeNull();
    button(confirm()!, "Cancel")!.click();
    expect(confirm()).toBeNull();
    expect(dialog()).not.toBeNull();
    expect(dialog().textContent).toContain("Member removed. Changes apply when you save.");
    await vi.waitFor(() => expect(document.activeElement).toBe(button(dialog(), "Cancel")));
    button(dialog(), "Cancel")!.click();
    button(confirm()!, "Discard")!.click();
    await vi.waitFor(() => expect(dialog()).toBeNull());
  });

  it("asks before closing with the header close button when there are unsaved changes", async () => {
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await openMembers("Research");
    await vi.waitFor(() => expect(dialog().textContent).toContain("Member"));
    dialog().querySelector<HTMLButtonElement>('[aria-label="Remove Member"]')!.click();
    [...within(dialog()).getAllByRole("button", { name: "Close" })].find((item) => item.textContent?.trim() === "")!.click();
    const confirm = await vi.waitFor(() => {
      const found = container.querySelector<HTMLElement>('[role="alertdialog"]');
      expect(found?.textContent).toContain("Discard unsaved changes?");
      return found!;
    });
    button(confirm, "Cancel")!.click();
    expect(dialog()).not.toBeNull();
  });

  it("keeps the page while the members dialog loads, and blocks edits until the roster is there", async () => {
    dispose();
    dispose = render(() => <Suspense fallback="page gone"><Teams /></Suspense>, container);
    const members = Promise.withResolvers<unknown>();
    mocks.fetchTeamMembers.mockReturnValue(members.promise);
    await openMembers("Research");
    expect(container.textContent).not.toContain("page gone");
    expect(dialog().textContent).toContain("Loading members…");
    expect(dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true);
    members.reject(new Error("offline"));
    await vi.waitFor(() => expect(dialog().textContent).toContain("Couldn’t load the members."));
    expect(button(dialog(), "Save")!.disabled).toBe(true);
  });

  it("shows the read-only note and locks the controls for a viewer outside the team", async () => {
    dispose();
    clearCached();
    mocks.fetchTeams.mockResolvedValue([{ ...team, canManage: false }]);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "admin" } } }));
    dispose = render(() => <Teams />, container);
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await openMembers("Research");
    expect(dialog().textContent).toContain("You can change only the teams you’re in.");
    expect(dialog().querySelector('[role="combobox"]')).toBeNull();
    const allUsers = dialog().querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(allUsers.disabled).toBe(true);
    expect(dialog().querySelector('[aria-label="Remove Member"]')).toBeNull();
    expect(button(dialog(), "Save")).toBeUndefined();
    expect(button(dialog(), "Close")).toBeDefined();
  });

  it("marks staged additions and removed members before saving", async () => {
    mocks.fetchTeamMembers.mockResolvedValue({ teamId: team.id, allUsers: false, members: [
      { id: "u1", name: "Marc B.", email: "marc@example.test" },
      { id: "u2", name: "Léo R.", email: "leo@example.test" },
    ] });
    mocks.fetchUsers.mockResolvedValue([
      { id: "u1", name: "Marc B.", email: "marc@example.test", role: "user", approved: true },
      { id: "u2", name: "Léo R.", email: "leo@example.test", role: "user", approved: true },
      { id: "u3", name: "Camille Petit", email: "camille@example.test", role: "user", approved: true },
    ]);
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await openMembers("Research");
    await vi.waitFor(() => expect(dialog().textContent).toContain("Marc B."));
    dialog().querySelector<HTMLButtonElement>('[aria-label="Remove Marc B."]')!.click();
    expect(dialog().textContent).toContain("Marc B. removed. Changes apply when you save.");
    dialog().querySelector<HTMLButtonElement>('[aria-label="Remove Léo R."]')!.click();
    expect(dialog().textContent).toContain("Marc B. and Léo R. removed. Changes apply when you save.");
    const search = dialog().querySelector<HTMLInputElement>('[role="combobox"]')!;
    search.value = "camille";
    search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(dialog().querySelector('[role="option"]')).not.toBeNull());
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const added = within(dialog()).getAllByRole("listitem").find((row) => row.textContent?.includes("Camille Petit"))!;
    expect(added.textContent).toContain("Not saved");
    expect(within(dialog()).getByText(/Marc B\. and Léo R\. removed\. Changes apply when you save\./)).toBeTruthy();
  });

  it("hides the No team directory from regular users", async () => {
    dispose();
    clearCached();
    mocks.fetchTeamlessUsers.mockClear();
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "user" } } }));
    dispose = render(() => <Teams />, container);
    await vi.waitFor(() => expect(container.textContent).toContain("Research"));
    expect(noTeamSection()).toBeNull();
    expect(mocks.fetchTeamlessUsers).not.toHaveBeenCalled();
  });

  it("omits obsolete team privacy controls while preserving member management", async () => {
    await vi.waitFor(() => expect(rowFor("Research")).toBeDefined());
    await click("New team");
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    await click("Cancel");
    await openMembers("Research");
    expect(container.querySelector('[aria-label="Private team"]')).toBeNull();
    expect(container.textContent).not.toContain("auto-join");
    expect(container.querySelector('input[type="checkbox"]')).not.toBeNull();
    expect(container.textContent).toContain("Member");
  });
});

describe("teams page states and show rules", () => {
  let container: HTMLDivElement;
  let dispose: () => void;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.fetchTeams.mockResolvedValue([]);
    mocks.fetchTeamlessUsers.mockResolvedValue([]);
    mocks.fetchTeamMembers.mockResolvedValue({ teamId: team.id, allUsers: false, members: [] });
    mocks.fetchTeamAgents.mockResolvedValue([]);
    mocks.fetchUsers.mockResolvedValue([]);
    mocks.fetchAgents.mockResolvedValue([]);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "superadmin" } } }));
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    dispose?.();
    container.remove();
  });

  const renderTeams = (role: string) => {
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role } } }));
    dispose = render(() => <Teams />, container);
  };
  const button = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>("button")]
    .find((item) => item.textContent?.trim() === label);

  it("shows the new lead and one New team button for a superadmin", async () => {
    mocks.fetchTeams.mockResolvedValue([team]);
    renderTeams("superadmin");
    await vi.waitFor(() => expect(within(container).getByRole("heading", { name: "Teams", level: 1 })).toBeTruthy());
    expect(container.textContent).toContain("Organize agents and people into teams. People chat with the agents of their teams, plus public agents.");
    expect(within(container).getByRole("button", { name: "New team" })).toBeTruthy();
    expect(within(container).queryByText("Your team")).toBeNull();
  });

  it("keeps New team superadmin-only and marks an admin's own teams", async () => {
    mocks.fetchTeams.mockResolvedValue([
      { ...team, id: "own", name: "Own", canManage: true },
      { ...team, id: "other", name: "Other", canManage: false },
    ]);
    mocks.fetchTeamlessUsers.mockResolvedValue([{ id: "newcomer", name: "Newcomer", email: "new@example.test", approved: true, role: "user" }]);
    renderTeams("admin");
    await vi.waitFor(() => expect(container.textContent).toContain("Own"));
    expect(within(container).queryByRole("button", { name: "New team" })).toBeNull();
    const ownRow = [...within(container).getAllByRole("listitem")].find((row) => row.textContent?.includes("Own"))!;
    const otherRow = [...within(container).getAllByRole("listitem")].find((row) => row.textContent?.includes("Other"))!;
    expect(within(ownRow).getByText("Your team")).toBeTruthy();
    expect(within(otherRow).queryByText("Your team")).toBeNull();
    expect(within(ownRow).getByRole("button", { name: "Members" })).toBeTruthy();
    expect(within(otherRow).getByRole("button", { name: "Members" })).toBeTruthy();
    expect(within(ownRow).getByRole("button", { name: "More for Own" })).toBeTruthy();
    expect(within(otherRow).queryByRole("button", { name: "More for Other" })).toBeNull();
    within(ownRow).getByRole("button", { name: "More for Own" }).click();
    expect(within(ownRow).getByRole("menuitem", { name: "Edit name and look" })).toBeTruthy();
    expect(within(ownRow).queryByRole("menuitem", { name: "Delete team" })).toBeNull();
    const noTeam = within(container).getByRole("region", { name: "No team" });
    expect(noTeam.textContent).toContain("You can add people to the teams you’re in.");
  });

  it("offers Edit and Delete in a superadmin row menu and sorts all-users teams by name", async () => {
    mocks.fetchTeams.mockResolvedValue([
      { ...team, id: "sales", name: "Sales", memberCount: 2 },
      { ...team, id: "everyone", name: "Everyone", allUsers: true, memberCount: 7, description: "Agents every person can use" },
      { ...team, id: "engineering", name: "Engineering", description: "Platform, gateway and desktop app", memberCount: 4 },
    ]);
    renderTeams("superadmin");
    await vi.waitFor(() => expect(container.textContent).toContain("Engineering"));
    const rows = [...within(container).getAllByRole("listitem")];
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("Engineering")).toBeTruthy();
    expect(within(rows[1]!).getByText("Everyone")).toBeTruthy();
    expect(within(rows[2]!).getByText("Sales")).toBeTruthy();
    const everyone = rows[1]!;
    expect(everyone.textContent).toContain("Agents every person can use");
    expect(everyone.textContent).toContain("All users · 7 people");
    expect(everyone.textContent!.indexOf("Agents every person can use")).toBeLessThan(everyone.textContent!.indexOf("All users · 7 people"));
    const engineering = rows[0]!;
    expect(engineering.textContent).toContain("Platform, gateway and desktop app");
    expect(engineering.textContent).toContain("4 members");
    within(engineering).getByRole("button", { name: "More for Engineering" }).click();
    expect(within(engineering).getByRole("menuitem", { name: "Edit name and look" })).toBeTruthy();
    expect(within(engineering).getByRole("menuitem", { name: "Delete team" })).toBeTruthy();
  });

  it("renders the shared loading skeleton while teams load inside the route Suspense boundary", async () => {
    const pending = Promise.withResolvers<Team[]>();
    mocks.fetchTeams.mockReturnValue(pending.promise);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "superadmin" } } }));
    dispose = render(() => <Suspense fallback={<p>Route loading</p>}><Teams /></Suspense>, container);
    expect(within(container).getByRole("status", { name: "Loading" })).toBeTruthy();
    expect(container.textContent).not.toContain("Route loading");
    expect(container.textContent).not.toContain("Loading teams…");
    pending.resolve([]);
    await vi.waitFor(() => expect(container.textContent).toContain("No teams yet"));
  });

  it("shows a notice with Retry when the team read fails, and hides No team until it loads", async () => {
    mocks.fetchTeams.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([team]);
    renderTeams("superadmin");
    await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t load the teams."));
    expect(within(container).queryByRole("region", { name: "No team" })).toBeNull();
    expect(container.textContent).not.toContain("No team yet");
    within(container).getByRole("button", { name: "Retry" }).click();
    await vi.waitFor(() => expect(mocks.fetchTeams).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(container.textContent).toContain("Research"));
  });

  it("shows both empty states and the New team action for a superadmin only", async () => {
    renderTeams("superadmin");
    await vi.waitFor(() => expect(container.textContent).toContain("No teams yet"));
    expect(container.textContent).toContain("Create a team, add people, then assign agents to it from the Agents page.");
    expect(within(container).getAllByRole("button", { name: "New team" })).toHaveLength(2);
    expect(within(container).getByRole("region", { name: "No team" }).textContent).toContain("Everyone is in a team.");
    dispose?.();
    container.replaceChildren();
    renderTeams("admin");
    await vi.waitFor(() => expect(container.textContent).toContain("No teams yet"));
    expect(container.textContent).toContain("Only a superadmin can create teams.");
    expect(within(container).queryByRole("button", { name: "New team" })).toBeNull();
  });

  it("explains a pending teamless user and shows the admin help suffix", async () => {
    mocks.fetchTeams.mockResolvedValue([team]);
    mocks.fetchTeamlessUsers.mockResolvedValue([{ id: "newcomer", name: "Newcomer", email: "new@example.test", approved: false, role: "user" }]);
    renderTeams("admin");
    const section = await vi.waitFor(() => within(container).getByRole("region", { name: "No team" }));
    expect(section.textContent).toContain("They chat only with public agents until they join a team. You can add people to the teams you’re in.");
    expect(within(section).getByRole("heading", { level: 2 }).textContent).toBe("No team1");
    expect(within(section).getByText("Pending")).toBeTruthy();
    expect(within(section).getByRole("button", { name: "Team for Newcomer" })).toBeTruthy();
  });

  it("asks for confirmation before deleting a team", async () => {
    const { fetchDeleteTeamPreview, deleteTeam } = await import("../api/teams");
    vi.mocked(fetchDeleteTeamPreview).mockResolvedValue({ teamlessUsers: ["u1", "u2"] });
    vi.mocked(deleteTeam).mockResolvedValue({ deleted: true, teamlessUsers: [], teamlessAgents: [] });
    mocks.fetchTeams.mockResolvedValue([{ ...team, memberCount: 4 }]);
    mocks.fetchTeamMembers.mockResolvedValue({ teamId: team.id, allUsers: false, members: [
      { id: "a", name: "A", email: null }, { id: "b", name: "B", email: null },
      { id: "c", name: "C", email: null }, { id: "d", name: "D", email: null },
    ] });
    mocks.fetchUsers.mockResolvedValue([
      { id: "u1", name: "Marc B.", email: "marc@example.test", role: "user", approved: true },
      { id: "u2", name: "Léo R.", email: "leo@example.test", role: "user", approved: true },
    ]);
    renderTeams("superadmin");
    await vi.waitFor(() => expect(container.textContent).toContain("Research"));
    const row = [...within(container).getAllByRole("listitem")].find((item) => item.textContent?.includes("Research"))!;
    within(row).getByRole("button", { name: "More for Research" }).click();
    within(row).getByRole("menuitem", { name: "Delete team" }).click();
    const confirm = await vi.waitFor(() => {
      const found = within(container).getByRole("alertdialog", { name: "Delete “Research”?" });
      expect(found.textContent).toContain("Its 4 members will be removed from it; anyone with no other team will be left teamless. This cannot be undone.");
      expect(within(found).getByText("These users will have no team: Marc B., Léo R.")).toBeTruthy();
      return found;
    });
    expect(within(confirm).queryByRole("button", { name: "Close" })).toBeNull();
    button(confirm, "Cancel")!.click();
    expect(within(container).queryByRole("alertdialog")).toBeNull();
  });
});

describe("team dialog forms", () => {
  let container: HTMLDivElement;
  let dispose: () => void;

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.fetchTeams.mockResolvedValue([team]);
    mocks.fetchTeamlessUsers.mockResolvedValue([]);
    mocks.fetchTeamMembers.mockResolvedValue({ teamId: team.id, allUsers: false, members: [] });
    mocks.fetchTeamAgents.mockResolvedValue([]);
    mocks.fetchUsers.mockResolvedValue([]);
    mocks.fetchAgents.mockResolvedValue([]);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "superadmin" } } }));
    container = document.createElement("div");
    document.body.append(container);
    dispose = render(() => <Teams />, container);
  });

  afterEach(() => {
    dispose?.();
    container.remove();
  });

  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]')!;
  const button = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>("button")]
    .find((item) => item.textContent?.trim() === label);

  async function openCreate() {
    await vi.waitFor(() => expect(button(container, "New team")).toBeDefined());
    button(container, "New team")!.click();
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
  }

  it("shows a live preview and the named swatches and icons", async () => {
    await openCreate();
    expect(within(dialog()).getByRole("heading", { name: "Create team" })).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(dialog().textContent).toContain("Description shows here");
    const name = dialog().querySelector<HTMLInputElement>("input")!;
    name.value = "Research";
    name.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(within(dialog()).getByText("Research")).toBeTruthy());
    const description = dialog().querySelector<HTMLTextAreaElement>("textarea")!;
    description.value = "A team for research";
    description.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(dialog().textContent).toContain("A team for research"));
    expect(dialog().querySelector("textarea")?.getAttribute("rows")).toBe("2");

    const swatches = within(dialog()).getByRole("group", { name: "Color. Click the chosen one again to clear it." });
    expect([...swatches.querySelectorAll("button")].map((item) => item.getAttribute("aria-label"))).toEqual([
      "Gray", "Red", "Orange", "Yellow", "Green", "Teal", "Blue", "Indigo", "Purple", "Pink",
    ]);
    const blue = within(swatches).getByRole("button", { name: "Blue" });
    blue.click();
    expect(blue.getAttribute("aria-pressed")).toBe("true");
    blue.click();
    expect(blue.getAttribute("aria-pressed")).toBe("false");

    const icons = within(dialog()).getByRole("group", { name: "Icon. Click the chosen one again to clear it." });
    expect(icons.querySelectorAll("button")).toHaveLength(18);
    expect(within(icons).queryByRole("button", { name: "fa-solid fa-rocket" })).toBeNull();
    expect(within(icons).getByRole("button", { name: "rocket" })).toBeTruthy();
    expect(within(icons).getByRole("button", { name: "shield halved" })).toBeTruthy();
  });

  it("flags a duplicate team name under Name and keeps other errors at the bottom", async () => {
    mocks.createTeam.mockRejectedValueOnce(new Error('A team named "Research" already exists'));
    await openCreate();
    const name = dialog().querySelector<HTMLInputElement>("input")!;
    name.value = "Research";
    name.dispatchEvent(new InputEvent("input", { bubbles: true }));
    button(dialog(), "Create")!.click();
    await vi.waitFor(() => expect(dialog().textContent).toContain("A team named “Research” already exists."));
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(name.getAttribute("aria-describedby")).toBeTruthy();
    expect(dialog().textContent).not.toContain('A team named "Research" already exists');

    mocks.createTeam.mockRejectedValueOnce(new Error("Failed to save team."));
    button(dialog(), "Create")!.click();
    await vi.waitFor(() => expect(dialog().textContent).toContain("Failed to save team."));
    expect(name.getAttribute("aria-invalid")).toBeNull();
    expect(within(dialog()).getByRole("button", { name: "Create" }).hasAttribute("disabled")).toBe(false);
  });

  it("keeps Name required at the bottom and clears errors on the next Save", async () => {
    mocks.createTeam.mockResolvedValue({ ...team, name: "New" });
    await openCreate();
    button(dialog(), "Create")!.click();
    await vi.waitFor(() => expect(dialog().textContent).toContain("Name is required."));
    expect(dialog().querySelector('input[aria-invalid="true"]')).toBeNull();
    const name = dialog().querySelector<HTMLInputElement>("input")!;
    name.value = "New";
    name.dispatchEvent(new InputEvent("input", { bubbles: true }));
    button(dialog(), "Create")!.click();
    await vi.waitFor(() => expect(mocks.createTeam).toHaveBeenCalled());
    expect(mocks.createTeam).toHaveBeenCalledWith({ name: "New", description: "", color: null, icon: null }, undefined);
  });

  it("shows the read-only members dialog without search or save", async () => {
    dispose?.();
    clearCached();
    container.replaceChildren();
    mocks.fetchTeams.mockResolvedValue([{ ...team, canManage: false }]);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "admin" } } }));
    dispose = render(() => <Teams />, container);
    await vi.waitFor(() => expect(container.textContent).toContain("Research"));
    const row = [...within(container).getAllByRole("listitem")].find((item) => item.textContent?.includes("Research"))!;
    within(row).getByRole("button", { name: "Members" }).click();
    const view = await vi.waitFor(() => {
      const found = container.querySelector<HTMLElement>('[role="dialog"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(view.textContent).toContain("You can change only the teams you’re in.");
    expect(view.querySelector('[role="combobox"]')).toBeNull();
    expect(view.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);
    expect(within(view).queryByRole("button", { name: "Save" })).toBeNull();
    expect(within(view).getAllByRole("button", { name: "Close" })).toHaveLength(2);
  });
});

describe("admin team scoping", () => {
  it("hides create/delete from admins and edit on teams they don't belong to", async () => {
    vi.resetAllMocks();
    mocks.fetchTeams.mockResolvedValue([
      { ...team, id: "own", name: "Own", canManage: true },
      { ...team, id: "other", name: "Other", canManage: false },
    ]);
    mocks.fetchTeamlessUsers.mockResolvedValue([]);
    mocks.fetchTeamMembers.mockResolvedValue({ teamId: team.id, allUsers: false, members: [] });
    mocks.fetchTeamAgents.mockResolvedValue([]);
    mocks.fetchUsers.mockResolvedValue([]);
    mocks.fetchAgents.mockResolvedValue([]);
    mocks.useSession.mockReturnValue(() => ({ data: { user: { role: "admin" } } }));
    const container = document.createElement("div");
    document.body.append(container);
    const dispose = render(() => <Teams />, container);
    await vi.waitFor(() => expect(container.textContent).toContain("Other"));
    const labels = [...container.querySelectorAll("button")].map((item) => item.textContent?.trim());
    expect(labels).not.toContain("New team");
    expect(labels).not.toContain("Delete");
    expect(labels.filter((label) => label === "Edit")).toHaveLength(0);
    const own = [...within(container).getAllByRole("listitem")].find((row) => row.textContent?.includes("Own"))!;
    const other = [...within(container).getAllByRole("listitem")].find((row) => row.textContent?.includes("Other"))!;
    expect(within(own).getByRole("button", { name: "More for Own" })).toBeTruthy();
    expect(within(other).queryByRole("button", { name: "More for Other" })).toBeNull();
    dispose();
    container.remove();
  });
});
