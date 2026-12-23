// @vitest-environment jsdom
import { clearCached } from "../api/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, getByRole, getByText, queryByRole, queryByText } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { Skills } from "./Skills";
import { encodeSkillId as wire } from "@mage/shared/skill-id-wire";
import { AgentSettingsPanel } from "../components/agent-management/AgentSettingsPanel";

let root: HTMLDivElement;
let dispose: (() => void) | undefined;
const requests: Array<{ path: string; method: string; body?: unknown }> = [];
let respond: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined;

const skill = (extra: Record<string, unknown> = {}) => ({
  id: "s1", name: "meeting-notes", description: "Summarize meeting notes.", kind: "user",
  ownerName: "Ada", locked: false, shares: [], mode: "write", updatedAt: new Date(2026, 11, 2, 16, 12).getTime(),
  canRead: true, canWrite: true, canManage: true,
  skillMd: "---\nname: meeting-notes\ndescription: Summarize meeting notes.\n---\n## Minutes\nRecord decisions and owners.",
  files: [{ path: "SKILL.md", size: 122 }, { path: "references/example.md", size: 44 }],
  ...extra,
});

beforeEach(() => {
  requests.length = 0;
  respond = () => undefined;
  setCapabilitiesForTests({ multiUser: true, user: { id: "u1", name: "Ada", role: "user" } });
  history.replaceState({}, "", "/skills/s1");
  root = document.createElement("div"); document.body.appendChild(root);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input); const method = init?.method ?? "GET";
    requests.push({ path, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
    const custom = await respond(path, init); if (custom) return custom;
    if (path === "/api/skills/s1" && method === "GET") return Response.json(skill());
    if (path === "/api/agents" && method === "GET") return Response.json([]);
    if (path === "/api/skills/s1/versions" && method === "GET") return Response.json({ versions: [] });
    if (path === "/api/skills/s1/agents" && method === "GET") return Response.json({ agents: [] });
    if (path === "/api/skills/recipients" && method === "GET") return Response.json({ users: [] });
    return Response.json({ error: "not_found" }, { status: 404 });
  }));
});
afterEach(() => { dispose?.(); root.remove(); resetCapabilitiesForTests(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount(title = "meeting-notes") {
  dispose = render(() => <Router><Route path="/skills" component={Skills} /><Route path="/skills/:id" component={Skills} /></Router>, root);
  await vi.waitFor(() => expect(root.querySelector("h1")?.textContent).toBe(title));
}

describe("Skill page", () => {
  it("shows the title, lead, back link, tabs and rendered instructions without front matter", async () => {
    await mount();
    expect(getByText(root, "Summarize meeting notes.")).toBeTruthy();
    expect(getByRole(root, "link", { name: "Your skills" }).getAttribute("href")).toBe("/skills");
    expect(getByRole(root, "tablist")).toBeTruthy();
    expect(getByRole(root, "tab", { name: "Instructions" }).getAttribute("aria-selected")).toBe("true");
    expect(getByRole(root, "tab", { name: /Files 2/ })).toBeTruthy();
    expect(root.textContent).toContain("Record decisions and owners.");
    expect(root.textContent).not.toContain("name: meeting-notes");
  });

  it("lists agents with switches, updates the count at once, disables the switch while saving and PUTs the new value", async () => {
    const pending = Promise.withResolvers<Response>();
    respond = (path, init) => {
      if (path === "/api/agents") return Response.json([{ id: "jony", name: "Jony", avatar: "🦊" }, { id: "iris", name: "Iris", avatar: "🦋" }]);
      if (path === "/api/skills/s1/agents" && (init?.method ?? "GET") === "GET") return Response.json({ agents: [
        { agentId: "jony", agentName: "Jony", avatar: "🦊", enabled: false, canToggle: true },
        { agentId: "iris", agentName: "Iris", avatar: "🦋", enabled: true, canToggle: true },
      ] });
      if (path === "/api/skills/s1/agents/jony" && init?.method === "PUT") return pending.promise;
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("1 of 2 on"));
    expect(root.textContent).toContain("Your agents that use this skill. Each agent’s settings panel in chat has the same switches.");
    const jony = getByRole(root, "switch", { name: "On for Jony" }) as HTMLButtonElement;
    expect(jony.getAttribute("aria-checked")).toBe("false");
    expect((getByRole(root, "switch", { name: "On for Iris" }) as HTMLButtonElement).getAttribute("aria-checked")).toBe("true");
    jony.click();
    await vi.waitFor(() => expect(root.textContent).toContain("2 of 2 on"));
    expect(jony.getAttribute("aria-checked")).toBe("true");
    expect(jony.disabled).toBe(true);
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1/agents/jony", method: "PUT", body: { enabled: true } }));
    pending.resolve(Response.json({ agentId: "jony", agentName: "Jony", avatar: "🦊", enabled: true, canToggle: true }));
    await vi.waitFor(() => expect(jony.disabled).toBe(false));
    fireEvent.click(getByText(root, "Jony"));
    await vi.waitFor(() => expect(requests.filter((request) => request.path === "/api/skills/s1/agents/jony" && request.method === "PUT")).toHaveLength(2));
    expect(requests[requests.length - 1].body).toEqual({ enabled: false });
  });

  it("flips a failed toggle back, restores the count and shows the error inline", async () => {
    respond = (path, init) => {
      if (path === "/api/user/x") return undefined;
      if (path === "/api/skills/s1/agents" && (init?.method ?? "GET") === "GET") return Response.json({ agents: [
        { agentId: "jony", agentName: "Jony", enabled: false, canToggle: true },
        { agentId: "iris", agentName: "Iris", enabled: true, canToggle: true },
      ] });
      if (path === "/api/skills/s1/agents/jony" && init?.method === "PUT") return Response.json({ error: "gateway_offline" }, { status: 502 });
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("1 of 2 on"));
    const jony = getByRole(root, "switch", { name: "On for Jony" }) as HTMLButtonElement;
    jony.click();
    await vi.waitFor(() => expect(root.textContent).toContain("2 of 2 on"));
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain("The remote gateway is offline."));
    expect(root.textContent).toContain("1 of 2 on");
    expect(jony.getAttribute("aria-checked")).toBe("false");
    expect(jony.disabled).toBe(false);
  });

  it("renders a dimmed row with the reason and no switch when an agent can’t load skills", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1/agents" && (init?.method ?? "GET") === "GET") return Response.json({ agents: [
        { agentId: "jony", agentName: "Jony", enabled: false, canToggle: true },
        { agentId: "iris", agentName: "Iris", enabled: false, canToggle: false },
      ] });
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("0 of 2 on"));
    expect(getByRole(root, "switch", { name: "On for Jony" })).toBeTruthy();
    expect(queryByRole(root, "switch", { name: "On for Iris" })).toBeNull();
    const iris = getByText(root, "Iris").closest(".skill-agent-row")!;
    expect(iris.getAttribute("aria-disabled")).toBe("true");
    expect(iris.textContent).toContain("Can’t load skills");
  });

  it("shows no Agents block and makes no agents request for a builtin skill", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ kind: "builtin", locked: true, ownerName: null, canWrite: false, canManage: false, skillMd: "Builtin instructions" }));
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("Builtin instructions"));
    expect(queryByText(root, "Agents")).toBeNull();
    expect(requests.some((request) => request.path === "/api/skills/s1/agents")).toBe(false);
  });

  it("shows a read failure with Retry and recovers", async () => {
    let attempts = 0;
    respond = (path, init) => {
      if (path === "/api/skills/s1/agents" && (init?.method ?? "GET") === "GET") {
        attempts++;
        if (attempts === 1) return Response.json({ error: "forbidden" }, { status: 403 });
        return Response.json({ agents: [{ agentId: "jony", agentName: "Jony", enabled: true, canToggle: true }] });
      }
    };
    await mount();
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain("You don't have permission to do this."));
    fireEvent.click(getByText(root, "Retry"));
    await vi.waitFor(() => expect(root.textContent).toContain("1 of 1 on"));
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows Details with size, updated date, version count and opens versions from the count", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({
        files: [{ path: "SKILL.md", size: 5000 }, { path: "references/notes.md", size: 1248 }],
      }));
      if (path === "/api/skills/s1/versions" && (init?.method ?? "GET") === "GET") return Response.json({ versions: [
        { id: "v-2", createdAt: new Date(2026, 11, 1, 10, 5).getTime() },
        { id: "v-1", createdAt: new Date(2026, 10, 30, 9, 0).getTime() },
      ] });
    };
    await mount();
    const detail = root.querySelector(".skill-props")!;
    await vi.waitFor(() => expect(detail.textContent).toContain("3 versions"));
    expect(detail.textContent).toContain("6.1 KB");
    expect(detail.textContent).toContain("Dec 2, 4:12 PM");
    expect(detail.textContent).toContain("Only you");
    expect(detail.textContent).not.toContain("Gateway");
    const versionsButton = getByRole(root, "button", { name: "3 versions" });
    versionsButton.click();
    await vi.waitFor(() => expect(getByRole(document.body, "dialog")).toBeTruthy());
    expect(requests.filter((request) => request.path === "/api/skills/s1/versions" && request.method === "GET").length).toBeGreaterThanOrEqual(2);
  });

  it("shows named access with avatars and shares for an owner", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({
        shares: [{ kind: "user", id: "audrey", mode: "write" }, { kind: "user", id: "bob", mode: "read" }, { kind: "user", id: "cleo", mode: "read" }],
      }));
      if (path === "/api/skills/recipients" && (init?.method ?? "GET") === "GET") return Response.json({ users: [
        { id: "audrey", name: "Audrey", email: "audrey@example.test" },
        { id: "bob", name: "Bob", email: "bob@example.test" },
        { id: "cleo", name: "Cleo", email: "cleo@example.test" },
      ] });
    };
    await mount();
    await vi.waitFor(() => expect(root.querySelector(".skill-props")?.textContent).toContain("Audrey and 2 others"));
    expect(requests.filter((request) => request.path === "/api/skills/recipients")).toHaveLength(1);
  });

  it("shows everyone access and a single named editor", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ shares: [{ kind: "all", mode: "read" }] }));
    };
    await mount();
    await vi.waitFor(() => expect(root.querySelector(".skill-props")?.textContent).toContain("Everyone can view"));
    dispose?.(); root.replaceChildren(); clearCached();
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ shares: [{ kind: "user", id: "audrey", mode: "write" }] }));
      if (path === "/api/skills/recipients" && (init?.method ?? "GET") === "GET") return Response.json({ users: [{ id: "audrey", name: "Audrey", email: "audrey@example.test" }] });
    };
    await mount();
    await vi.waitFor(() => expect(root.querySelector(".skill-props")?.textContent).toContain("Audrey can edit"));
  });

  it("hides the versions line and versions request for a reader, and shows who owns it", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ canWrite: false, canManage: false, ownerName: "Audrey", mode: "read" }));
    };
    await mount();
    expect(root.querySelector(".skill-props")?.textContent).toContain("Audrey · You can view");
    expect(queryByRole(root, "button", { name: /version/i })).toBeNull();
    expect(requests.some((request) => request.path.includes("/versions"))).toBe(false);
  });

  it("hides Access and Gateway lines on a single-user gateway without linked gateways", async () => {
    setCapabilitiesForTests({ multiUser: false });
    await mount();
    expect(root.querySelector(".skill-props")?.textContent).not.toContain("Only you");
    expect(root.querySelector(".skill-props")?.textContent).not.toContain("Gateway");
  });

  it("shows Use Always on for a builtin skill and the admin-disabled status", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ kind: "builtin", locked: true, ownerName: null, canWrite: false, canManage: false, disabledByAdmin: true }));
    };
    await mount();
    const detail = root.querySelector(".skill-props")!;
    await vi.waitFor(() => expect(detail.textContent).toContain("UseAlways on"));
    expect(detail.textContent).toContain("StatusDisabled by admin");
  });

  it("shows Share and the owner menu with upload, history and delete on a multi-user gateway", async () => {
    await mount();
    expect(getByRole(root, "button", { name: "Share" })).toBeTruthy();
    const trigger = getByRole(root, "button", { name: "More for meeting-notes" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const menu = getByRole(document.body, "menu", { name: "More for meeting-notes" });
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) => item.getAttribute("aria-label") ?? item.textContent);
    expect(items).toEqual(["Upload new version", "Version history", "Delete"]);
    expect(menu.querySelector('[role="separator"]')).toBeTruthy();
    const upload = getByRole(menu, "menuitem", { name: "Upload new version" });
    expect(upload.getAttribute("aria-description")).toBe("Zip or folder with the same name");
    fireEvent.keyDown(upload, { key: "Escape" });
    expect(queryByRole(document.body, "menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    getByRole(document.body, "menuitem", { name: "Upload new version" }).click();
    await vi.waitFor(() => expect(getByText(document.body, "Update meeting-notes")).toBeTruthy());
    expect(getByRole(document.body, "button", { name: "Update from zip" })).toBeTruthy();
    expect(getByRole(document.body, "button", { name: "Update from folder" })).toBeTruthy();
  });

  it("hides Share on a single-user gateway", async () => {
    setCapabilitiesForTests({ multiUser: false });
    await mount();
    expect(queryByRole(root, "button", { name: "Share" })).toBeNull();
    expect(getByRole(root, "button", { name: "More for meeting-notes" })).toBeTruthy();
  });

  it("shows no menu or Share for a read-only viewer, and no owner actions for a named writer", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ canWrite: false, canManage: false, mode: "read", ownerName: "Audrey" }));
    };
    await mount();
    expect(queryByRole(root, "button", { name: "More for meeting-notes" })).toBeNull();
    expect(queryByRole(root, "button", { name: "Share" })).toBeNull();
    dispose?.(); root.replaceChildren(); clearCached();
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ canManage: false, ownerName: "Audrey", mode: "write" }));
    };
    await mount();
    expect(queryByRole(root, "button", { name: "Share" })).toBeNull();
    getByRole(root, "button", { name: "More for meeting-notes" }).click();
    const menu = getByRole(document.body, "menu", { name: "More for meeting-notes" });
    expect(Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent)).toEqual(["Upload new versionZip or folder with the same name", "Version history"]);
  });

  it("links back to the list a skill belongs to", async () => {
    await mount();
    expect(getByRole(root, "link", { name: "Your skills" }).getAttribute("href")).toBe("/skills");
    dispose?.(); root.replaceChildren(); clearCached();
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ canManage: false, canWrite: false }));
    };
    await mount();
    expect(getByRole(root, "link", { name: "Shared with me" }).getAttribute("href")).toBe("/skills?view=shared");
    dispose?.(); root.replaceChildren(); clearCached();
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ kind: "agent", agentId: "jony", agentName: "Jony", name: "workspace-notes", canWrite: false, canManage: false }));
    };
    await mount("workspace-notes");
    expect(getByRole(root, "link", { name: "Jony" }).getAttribute("href")).toBe("/skills?view=agents&agent=jony");
    dispose?.(); root.replaceChildren(); clearCached();
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ kind: "builtin", locked: true, canWrite: false, canManage: false }));
    };
    await mount();
    expect(getByRole(root, "link", { name: "Your skills" }).getAttribute("href")).toBe("/skills");
    expect(queryByRole(root, "button", { name: "More for meeting-notes" })).toBeNull();
  });

  it("opens the Versions dialog from the Details count with the current row first and working Restore", async () => {
    let versionReads = 0;
    let updatedAt = new Date(2026, 11, 2, 16, 12).getTime();
    let saved = [
      { id: "v-2", createdAt: new Date(2026, 11, 1, 10, 5).getTime() },
      { id: "v-1", createdAt: new Date(2026, 10, 30, 18, 47).getTime() },
    ];
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ updatedAt }));
      if (path === "/api/skills/s1/versions" && (init?.method ?? "GET") === "GET") {
        versionReads++;
        return Response.json({ versions: saved });
      }
      if (path === "/api/skills/s1/versions/v-2/restore" && init?.method === "POST") {
        saved = [{ id: "v-3", createdAt: new Date(2026, 11, 1, 10, 5).getTime() }, ...saved];
        updatedAt = new Date(2026, 11, 3, 9, 30).getTime();
        return Response.json({ id: "s1", name: "meeting-notes" });
      }
    };
    await mount();
    await vi.waitFor(() => expect(getByRole(root, "button", { name: "3 versions" })).toBeTruthy());
    getByRole(root, "button", { name: "3 versions" }).click();
    const dialog = await vi.waitFor(() => getByRole(document.body, "dialog", { name: "Versions of meeting-notes" }));
    expect(dialog.textContent).toContain("Restoring a version makes it the current one. The current content is kept as a version too.");
    await vi.waitFor(() => expect(dialog.querySelectorAll(".skill-version")).toHaveLength(3));
    const rows = Array.from(dialog.querySelectorAll(".skill-version")).map((row) => row.textContent);
    expect(rows[0]).toContain("Version 3");
    expect(rows[0]).toContain("Current");
    expect(rows[0]).toContain("Dec 2, 4:12 PM");
    expect(rows[1]).toContain("Version 2");
    expect(rows[1]).toContain("Dec 1, 10:05 AM");
    expect(rows[2]).toContain("Version 1");
    expect(rows[2]).toContain("Nov 30, 6:47 PM");
    expect(rows[0]).not.toContain("Restore");
    const restore = getByRole(dialog, "button", { name: "Restore version 2" });
    expect(restore.textContent).toBe("Restore");
    expect(restore.getAttribute("aria-label")).toBe("Restore version 2");
    restore.click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1/versions/v-2/restore", method: "POST", body: undefined }));
    await vi.waitFor(() => expect(dialog.querySelectorAll(".skill-version")).toHaveLength(4));
    expect(dialog.querySelector(".skill-version")?.textContent).toContain("Version 4");
    await vi.waitFor(() => expect(dialog.querySelector(".skill-version")?.textContent).toContain("Dec 3, 9:30 AM"));
    expect(dialog.querySelector(".skill-version")?.textContent).not.toContain("Dec 2, 4:12 PM");
    expect(getByRole(dialog, "button", { name: "Restore version 2" })).toBeTruthy();
    expect(getByRole(dialog, "button", { name: "Close" })).toBeTruthy();
    expect(getByRole(dialog, "button", { name: "Close versions" }).textContent).toBe("Close");
    expect(versionReads).toBeGreaterThanOrEqual(2);
    getByRole(dialog, "button", { name: "Close versions" }).click();
  });

  it("shows only the current row in the Versions dialog when there are no saved versions and no date when updatedAt is null", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ updatedAt: null }));
    };
    await mount();
    await vi.waitFor(() => expect(getByRole(root, "button", { name: "1 version" })).toBeTruthy());
    getByRole(root, "button", { name: "1 version" }).click();
    const dialog = await vi.waitFor(() => getByRole(document.body, "dialog", { name: "Versions of meeting-notes" }));
    await vi.waitFor(() => expect(dialog.querySelectorAll(".skill-version")).toHaveLength(1));
    const row = dialog.querySelector(".skill-version")!;
    expect(row.textContent).toContain("Version 1");
    expect(row.textContent).toContain("Current");
    expect(row.querySelector(".skill-version__date")).toBeNull();
    expect(dialog.textContent).not.toContain("No saved versions yet");
  });

  it("shows the Share dialog with the skill note, platform access read only and Save available before edits", async () => {
    await mount();
    respond = (path, init) => {
      if (path === "/api/skills/recipients") return Response.json({ users: [] });
      if (path === "/api/skills/s1/shares" && init?.method === "PUT") return Response.json({ ok: true });
    };
    getByRole(root, "button", { name: "Share" }).click();
    let dialog = await vi.waitFor(() => getByRole(document.body, "dialog", { name: "Share “meeting-notes”" }));
    expect(dialog.textContent).toContain("People with access can turn this skill on for their own agents. Editors can also change its content. Only you can share or delete it.");
    expect(dialog.textContent).toContain("Or everyone on the platform.");
    const save = getByRole(dialog, "button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    save.click();
    await vi.waitFor(() => expect(queryByRole(document.body, "dialog", { name: "Share “meeting-notes”" })).toBeNull());
    expect(requests.filter((request) => request.path === "/api/skills/s1/shares" && request.method === "PUT")).toHaveLength(0);

    getByRole(root, "button", { name: "Share" }).click();
    dialog = await vi.waitFor(() => getByRole(document.body, "dialog", { name: "Share “meeting-notes”" }));
    getByRole(dialog, "button", { name: "General access" }).click();
    getByRole(document.body, "menuitemradio", { name: "Everyone on the platform" }).click();
    const editedSave = getByRole(dialog, "button", { name: "Save" }) as HTMLButtonElement;
    await vi.waitFor(() => expect(editedSave.disabled).toBe(false));
    editedSave.click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1/shares", method: "PUT", body: { shares: [{ kind: "all", mode: "read" }] } }));
  });

  it("builds the Delete dialog from versions, shares and enabled agents and calls today’s delete route", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1/versions") return Response.json({ versions: [{ id: "v-2", createdAt: 1 }, { id: "v-1", createdAt: 0 }] });
      if (path === "/api/skills/s1/agents") return Response.json({ agents: [{ agentId: "jony", agentName: "Jony", enabled: true, canToggle: true }, { agentId: "iris", agentName: "Iris", enabled: false, canToggle: true }] });
      if (path === "/api/skills/recipients") return Response.json({ users: [{ id: "audrey", name: "Audrey", email: "audrey@example.test" }] });
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ shares: [{ kind: "user", id: "audrey", mode: "write" }] }));
      if (path === "/api/skills/s1" && init?.method === "DELETE") return Response.json({ ok: true });
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("3 versions"));
    await vi.waitFor(() => expect(root.querySelector(".skill-props")?.textContent).toContain("Audrey can edit"));
    getByRole(root, "button", { name: "More for meeting-notes" }).click();
    getByRole(document.body, "menuitem", { name: "Delete" }).click();
    const dialog = await vi.waitFor(() => getByRole(document.body, "alertdialog"));
    await vi.waitFor(() => expect(dialog.querySelector("p")?.textContent).toBe("Its 3 versions and its share with Audrey go too. Jony stops using it. This can’t be undone."));
    expect(dialog.querySelector("h3")?.textContent).toBe("Delete meeting-notes?");
    expect(getByRole(dialog, "button", { name: "Cancel" })).toBeTruthy();
    getByRole(dialog, "button", { name: "Delete" }).click();
    await vi.waitFor(() => expect(requests).toContainEqual({ path: "/api/skills/s1", method: "DELETE", body: undefined }));
  });

  it("drops delete text parts that do not apply", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ shares: [] }));
    };
    await mount();
    await vi.waitFor(() => expect(getByRole(root, "button", { name: "1 version" })).toBeTruthy());
    getByRole(root, "button", { name: "More for meeting-notes" }).click();
    getByRole(document.body, "menuitem", { name: "Delete" }).click();
    const dialog = await vi.waitFor(() => getByRole(document.body, "alertdialog"));
    await vi.waitFor(() => expect(dialog.querySelector("p")?.textContent).toBe("This can’t be undone."));
    getByRole(dialog, "button", { name: "Cancel" }).click();
    await vi.waitFor(() => expect(queryByRole(document.body, "alertdialog")).toBeNull());
  });

  it("names many shares and enabled agents in the Delete dialog", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ shares: [
        { kind: "user", id: "audrey", mode: "write" }, { kind: "user", id: "bob", mode: "read" }, { kind: "user", id: "cleo", mode: "read" },
      ] }));
      if (path === "/api/skills/recipients") return Response.json({ users: [
        { id: "audrey", name: "Audrey", email: "a@example.test" }, { id: "bob", name: "Bob", email: "b@example.test" }, { id: "cleo", name: "Cleo", email: "c@example.test" },
      ] });
      if (path === "/api/skills/s1/agents") return Response.json({ agents: ["Jony", "Iris", "Pif", "Lode"].map((name) => ({ agentId: name.toLowerCase(), agentName: name, enabled: true, canToggle: true })) });
    };
    await mount();
    await vi.waitFor(() => expect(root.querySelector(".skill-props")?.textContent).toContain("Audrey and 2 others"));
    await vi.waitFor(() => expect(root.textContent).toContain("4 of 4 on"));
    getByRole(root, "button", { name: "More for meeting-notes" }).click();
    getByRole(document.body, "menuitem", { name: "Delete" }).click();
    const dialog = await vi.waitFor(() => getByRole(document.body, "alertdialog"));
    await vi.waitFor(() => expect(dialog.querySelector("p")?.textContent).toBe("Its shares with Audrey and 2 others go too. Jony, Iris and 2 others stop using it. This can’t be undone."));
  });

  it("uses everyone wording for a public share in the Delete dialog", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({ shares: [{ kind: "all", mode: "read" }] }));
    };
    await mount();
    await vi.waitFor(() => expect(root.querySelector(".skill-props")?.textContent).toContain("Everyone can view"));
    getByRole(root, "button", { name: "More for meeting-notes" }).click();
    getByRole(document.body, "menuitem", { name: "Delete" }).click();
    const dialog = await vi.waitFor(() => getByRole(document.body, "alertdialog"));
    await vi.waitFor(() => expect(dialog.querySelector("p")?.textContent).toBe("Its share with everyone goes too. This can’t be undone."));
  });

  it("switches tabs with click and arrow keys and lists each file with its size", async () => {
    respond = (path, init) => {
      if (path === "/api/skills/s1" && (init?.method ?? "GET") === "GET") return Response.json(skill({
        files: [
          { path: "SKILL.md", size: 122 },
          { path: "scripts/run.py", size: 2048 },
          { path: "data/blob.bin", size: 10 },
        ],
      }));
    };
    await mount();
    const instructions = getByRole(root, "tab", { name: "Instructions" });
    const files = getByRole(root, "tab", { name: "Files 3" });
    const panel = (label: string) => root.querySelector(`[aria-label="${label}"]`)?.closest('[role="tabpanel"]');
    expect(instructions.getAttribute("aria-selected")).toBe("true");
    expect(panel("Skill instructions")?.hasAttribute("hidden")).toBe(false);
    expect(panel("Skill files")?.hasAttribute("hidden")).toBe(true);
    fireEvent.click(files);
    expect(files.getAttribute("aria-selected")).toBe("true");
    expect(instructions.getAttribute("aria-selected")).toBe("false");
    expect(panel("Skill files")?.hasAttribute("hidden")).toBe(false);
    expect(panel("Skill instructions")?.hasAttribute("hidden")).toBe(true);
    expect(getByText(root, "SKILL.md").closest("li")?.textContent).toContain("122 bytes");
    expect(getByText(root, "scripts/run.py").closest("li")?.textContent).toContain("2.0 KB");
    expect(getByText(root, "data/blob.bin").closest("li")?.textContent).toContain("10 bytes");
    instructions.focus();
    fireEvent.keyDown(instructions, { key: "ArrowRight" });
    expect(files.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(files);
    fireEvent.keyDown(files, { key: "ArrowLeft" });
    expect(instructions.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(instructions);
  });

  it("normalizes linked gateway agent IDs across two toggles and lists other-gateway agents dimmed", async () => {
    const east = "/api/relay/gateways/east/api";
    const skillPath = `${east}/skill-ids/${wire("s1")}`;
    let putCount = 0;
    respond = (path, init) => {
      const method = init?.method ?? "GET";
      if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }] });
      if (path === `${east}/capabilities`) return Response.json({ version: 2, extensions: {}, agents: [], multiUser: true, enableCronMonitoring: false, user: { id: "remote-root", name: "Root", role: "superadmin" } });
      if (path === skillPath && method === "GET") return Response.json(skill({ shared: undefined }));
      if (path === `${skillPath}/agents` && method === "GET") return Response.json({ agents: [
        { agentId: "jony", agentName: "Jony", avatar: "/api/agents/jony/avatar", enabled: false, canToggle: true },
      ] });
      if (path === `${skillPath}/agents/jony` && method === "PUT") {
        putCount++;
        const body = JSON.parse(String(init?.body));
        return Response.json({ agentId: "jony@east", agentName: "Jony", avatar: "/api/agents/jony%40east/avatar", enabled: body.enabled, canToggle: true });
      }
      if (path === `${skillPath}/versions` && method === "GET") return Response.json({ versions: [] });
      if (path === "/api/agents") return Response.json([
        { id: "pif", name: "Pif", avatar: "🦊" },
        { id: "jony@east", name: "Jony", gateway: "east" },
      ]);
    };
    history.replaceState({}, "", `/skills/s1?gateway=east`);
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("0 of 1 on"));
    const jony = getByRole(root, "switch", { name: "On for Jony" }) as HTMLButtonElement;
    expect(root.querySelector(".skill-props")?.textContent).toContain("Gatewayeast");
    const pifRow = getByText(root, "Pif").closest(".skill-agent-row")!;
    expect(pifRow.getAttribute("aria-disabled")).toBe("true");
    expect(pifRow.textContent).toContain("@This computer");
    expect(pifRow.textContent).toContain("Other gateway");
    expect(pifRow.hasAttribute("tabindex")).toBe(false);
    expect(pifRow.querySelector('[role="switch"]')).toBeNull();
    expect(root.querySelectorAll(".skill-agent-row")).toHaveLength(2);
    jony.click();
    await vi.waitFor(() => expect(root.textContent).toContain("1 of 1 on"));
    await vi.waitFor(() => expect(putCount).toBe(1));
    expect(requests).toContainEqual({ path: `${skillPath}/agents/jony`, method: "PUT", body: { enabled: true } });
    await vi.waitFor(() => expect(jony.disabled).toBe(false));
    expect(root.querySelectorAll(".skill-agent-row")).toHaveLength(2);
    expect(root.querySelectorAll('[role="switch"]')).toHaveLength(1);
    jony.click();
    await vi.waitFor(() => expect(putCount).toBe(2));
    await vi.waitFor(() => expect(root.textContent).toContain("0 of 1 on"));
    expect(requests.filter((request) => request.path === `${skillPath}/agents/jony` && request.method === "PUT")).toEqual([
      { path: `${skillPath}/agents/jony`, method: "PUT", body: { enabled: true } },
      { path: `${skillPath}/agents/jony`, method: "PUT", body: { enabled: false } },
    ]);
    expect(root.querySelectorAll('[role="switch"]')).toHaveLength(1);
  });

  it("shows a linked agent as an other-gateway row on a local skill", async () => {
    const east = "/api/relay/gateways/east/api";
    respond = (path, init) => {
      const method = init?.method ?? "GET";
      if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }] });
      if (path === `${east}/capabilities`) return Response.json({ version: 2, extensions: {}, agents: [], multiUser: true, enableCronMonitoring: false, user: { id: "remote-root", name: "Root", role: "superadmin" } });
      if (path === "/api/skills/s1/agents" && method === "GET") return Response.json({ agents: [] });
      if (path === "/api/agents") return Response.json([
        { id: "pif", name: "Pif", avatar: "🦊" },
        { id: "jony@east", name: "Jony", gateway: "east" },
      ]);
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("No agents on this gateway."));
    const jonyRow = getByText(root, "Jony").closest(".skill-agent-row")! as HTMLElement;
    expect(jonyRow.textContent).toContain("@east");
    expect(jonyRow.textContent).toContain("Other gateway");
    expect(queryByText(root, "Pif")).toBeNull();
    expect(root.querySelector(".skill-props")?.textContent).toContain("GatewayThis computer");
  });

  it("shows the upgrade error with Retry when an old peer has no agents route", async () => {
    const east = "/api/relay/gateways/east/api";
    const skillPath = `${east}/skill-ids/${wire("s1")}`;
    respond = (path, init) => {
      const method = init?.method ?? "GET";
      if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }] });
      if (path === `${east}/capabilities`) return Response.json({ version: 2, extensions: {}, agents: [], multiUser: true, enableCronMonitoring: false, user: { id: "remote-root", name: "Root", role: "superadmin" } });
      if (path === skillPath && method === "GET") return Response.json(skill());
      if (path === `${skillPath}/agents` && method === "GET") return new Response("404 Not Found", { status: 404, headers: { "content-type": "text/plain" } });
      if (path === `${skillPath}/versions` && method === "GET") return Response.json({ versions: [] });
      if (path === "/api/agents") return Response.json([]);
    };
    history.replaceState({}, "", `/skills/s1?gateway=east`);
    await mount();
    await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain("too old for this skill action"));
    expect(getByText(root, "Retry")).toBeTruthy();
  });

  it("keeps the skill page and the agent chat settings panel in agreement both ways", async () => {
    setCapabilitiesForTests({ multiUser: false });
    const enabled = new Map<string, Set<string>>([["jony", new Set<string>()]]);
    const putBody = (init?: RequestInit) => JSON.parse(String(init?.body));
    respond = (path, init) => {
      const method = init?.method ?? "GET";
      if (path === "/api/skills/s1/agents" && method === "GET") return Response.json({ agents: [
        { agentId: "jony", agentName: "Jony", enabled: enabled.get("jony")!.has("s1"), canToggle: true },
      ] });
      if (path === "/api/skills/s1/agents/jony" && method === "PUT") {
        const body = putBody(init);
        if (body.enabled) enabled.get("jony")!.add("s1"); else enabled.get("jony")!.delete("s1");
        return Response.json({ agentId: "jony", agentName: "Jony", enabled: body.enabled, canToggle: true });
      }
      if (path === "/api/agents/jony/settings" && method === "GET") return Response.json({
        canEditAgent: true, name: "Jony",
        skills: { global: [], agent: [], user: [{ id: "s1", name: "meeting-notes", description: "Summarize meeting notes.", enabled: enabled.get("jony")!.has("s1") }] },
      });
      if (path === "/api/agents/jony/settings/user-skills" && method === "PUT") {
        const ids: string[] = putBody(init).ids;
        enabled.get("jony")!.clear();
        for (const id of ids) enabled.get("jony")!.add(id);
        return Response.json({ ok: true });
      }
      if (path === "/api/agent-management/models") return Response.json({ models: [] });
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("0 of 1 on"));
    const onSkillPage = getByRole(root, "switch", { name: "On for Jony" }) as HTMLButtonElement;
    onSkillPage.click();
    await vi.waitFor(() => expect(root.textContent).toContain("1 of 1 on"));
    await vi.waitFor(() => expect(enabled.get("jony")!.has("s1")).toBe(true));
    dispose?.(); dispose = undefined; root.replaceChildren();

    const panelRoot = document.body.appendChild(document.createElement("div"));
    try {
      let disposePanel = render(() => <AgentSettingsPanel agent={{ id: "jony", name: "Jony" }}
        onDirty={() => {}} onSaving={() => {}} onAgentChanged={() => {}} />, panelRoot);
      const panelSwitch = await vi.waitFor(() => getByRole(panelRoot, "switch", { name: "meeting-notes" }) as HTMLButtonElement);
      expect(panelSwitch.getAttribute("aria-checked")).toBe("true");
      panelSwitch.click();
      await vi.waitFor(() => expect(panelSwitch.getAttribute("aria-checked")).toBe("false"));
      fireEvent.click(await vi.waitFor(() => getByRole(panelRoot, "button", { name: "Save" })));
      await vi.waitFor(() => expect(enabled.get("jony")!.has("s1")).toBe(false));
      disposePanel(); disposePanel = () => {};
    } finally {
      panelRoot.remove();
    }

    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("0 of 1 on"));
    expect((getByRole(root, "switch", { name: "On for Jony" }) as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");
  });

  it("re-reads agents on window focus and ignores a read answer that arrives while a toggle runs", async () => {
    const rows = [{ agentId: "jony", agentName: "Jony", enabled: true, canToggle: true }];
    let reads = 0;
    const put = Promise.withResolvers<Response>();
    respond = (path, init) => {
      if (path === "/api/skills/s1/agents" && (init?.method ?? "GET") === "GET") { reads++; return Response.json({ agents: rows }); }
      if (path === "/api/skills/s1/agents/jony" && init?.method === "PUT") return put.promise;
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("1 of 1 on"));
    expect(reads).toBe(1);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(reads).toBe(2));
    const sw = getByRole(root, "switch", { name: "On for Jony" }) as HTMLButtonElement;
    sw.click();
    await vi.waitFor(() => expect(root.textContent).toContain("0 of 1 on"));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(reads).toBe(3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(root.textContent).toContain("0 of 1 on");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    put.resolve(Response.json({ agentId: "jony", agentName: "Jony", enabled: false, canToggle: true }));
    await vi.waitFor(() => expect(sw.disabled).toBe(false));
    expect(root.textContent).toContain("0 of 1 on");
  });

  it("ignores a stale focus read that answers after a toggle succeeds", async () => {
    const stale = Promise.withResolvers<Response>();
    let reads = 0;
    respond = (path, init) => {
      if (path === "/api/skills/s1/agents" && (init?.method ?? "GET") === "GET") {
        reads++;
        if (reads === 1) return Response.json({ agents: [{ agentId: "jony", agentName: "Jony", enabled: false, canToggle: true }] });
        return stale.promise;
      }
      if (path === "/api/skills/s1/agents/jony" && init?.method === "PUT") return Response.json({ agentId: "jony", agentName: "Jony", enabled: true, canToggle: true });
    };
    await mount();
    await vi.waitFor(() => expect(root.textContent).toContain("0 of 1 on"));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(reads).toBe(2));
    const sw = getByRole(root, "switch", { name: "On for Jony" }) as HTMLButtonElement;
    sw.click();
    await vi.waitFor(() => expect(root.textContent).toContain("1 of 1 on"));
    await vi.waitFor(() => expect(sw.disabled).toBe(false));
    stale.resolve(Response.json({ agents: [{ agentId: "jony", agentName: "Jony", enabled: false, canToggle: true }] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(root.textContent).toContain("1 of 1 on");
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });
});
