// @vitest-environment jsdom
import { MemoryRouter } from "@solidjs/router";
import { findByRole, findByText, getAllByRole, getByRole, getByText, fireEvent, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import LocalSkills from "./LocalSkills";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function open(read: () => Response | Promise<Response>, request?: (path: string, method: string) => Response | Promise<Response>) {
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const path = new URL(input, location.origin).pathname;
    if (path === "/api/admin/skills") return read();
    if (path === "/api/agents") return Response.json([]);
    return request?.(path, init?.method ?? "GET") ?? new Response(null, { status: 404 });
  });
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <MemoryRouter root={LocalSkills} />, root);
  return root;
}

const skills = [
  { id: "voice", name: "brand-voice", description: "Write in our voice.", updatedAt: "2026-12-14T12:00:00", shares: [{ kind: "all", mode: "read" }], collisions: ["default:dash"] },
  { id: "old", name: "old-deck", shares: [{ kind: "all", mode: "read" }], collisions: [], disabledByAdmin: true },
  { id: "notes", name: "notes", shares: [], collisions: [] },
];
const system = [
  { id: "default:dash", name: "dashboard", kind: "default", agents: ["Jony", "Pif"] },
  { id: "builtin:search", name: "search", kind: "builtin" },
];
const agent = [{ id: "agent:jony:baseline", name: "baseline-ui", agentId: "jony", agentName: "Jony" }];

it("organizes local skills and offers actions only where allowed", async () => {
  const root = open(() => Response.json({ skills, system, agent }));
  await findByRole(root, "region", { name: "Your skills" });
  expect(getAllByRole(root, "heading", { level: 2 }).map((node) => node.textContent)).toEqual(["Your skills3", "Always on2", "From agent workspaces"]);
  expect(getByRole(root, "link", { name: "Skills" }).getAttribute("href")).toBe("/skills");
  expect(getByText(root, "Updated Dec 14")).toBeTruthy();
  expect(getByText(root, "Same name as dashboard")).toBeTruthy();
  expect(getByText(root, "Default · Agents: Jony, Pif")).toBeTruthy();
  expect(getByText(root, "Comes with Mage · All agents")).toBeTruthy();
  expect(getByRole(root, "button", { name: "Restore old-deck" })).toBeTruthy();
  expect(getAllByRole(root, "button", { name: /^Actions for/ })).toHaveLength(2);
  fireEvent.click(getByRole(root, "button", { name: "Actions for brand-voice" }));
  expect(getAllByRole(root, "menuitem").map((node) => node.textContent)).toEqual(["Disable", "Delete"]);
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent.click(getByRole(root, "button", { name: "Actions for old-deck" }));
  expect(within(getByRole(root, "menu")).getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  expect(getAllByRole(root, "menuitem")).toHaveLength(1);
});

it("shows workspace chips in gateway order and moves to the next agent with an arrow key", async () => {
  const root = open(() => Response.json({
    skills, system,
    agent: [...agent, { id: "agent:iris:report", name: "usage-report", agentId: "iris", agentName: "Iris" }],
  }));
  const tabs = within(await findByRole(root, "tablist", { name: "Agents" }));
  const jony = tabs.getByRole("tab", { name: /^Jony/, selected: true });
  fireEvent.keyDown(jony, { key: "ArrowRight" });
  expect(tabs.getByRole("tab", { name: /^Iris/, selected: true })).toBe(document.activeElement);
  expect(within(getByRole(root, "tabpanel", { name: "Iris" })).getByRole("link", { name: "usage-report" })).toBeTruthy();
});

it("waits for the path check and asks before moving a workspace skill", async () => {
  const check = Promise.withResolvers<Response>();
  const writes: string[] = [];
  const root = open(() => Response.json({ skills, system, agent }), (path, method) => {
    if (method === "GET") {
      expect(path).toBe("/api/skills/agent%3Ajony%3Abaseline/default");
      return check.promise;
    }
    writes.push(`${method} ${path}`);
    return Response.json({ id: "default:baseline", name: "baseline-ui" });
  });
  fireEvent.click(await findByRole(root, "button", { name: "Make baseline-ui a default skill" }));
  const dialog = within(getByRole(root, "alertdialog", { name: "Make baseline-ui a default skill?" }));
  expect(dialog.getByRole("status").textContent).toBe("Checking file paths…");
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Make default" }).disabled).toBe(true);
  check.resolve(Response.json({ outsidePaths: ["~/reference/DESIGN.md"] }));
  expect(await dialog.findByText("~/reference/DESIGN.md")).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(dialog.getByRole("button", { name: "Make default anyway" }));
  await waitFor(() => expect(writes).toEqual(["POST /api/skills/agent%3Ajony%3Abaseline/default"]));
});

it("confirms deletion before sending the request", async () => {
  const writes: string[] = [];
  const root = open(() => Response.json({ skills, system, agent }), (path, method) => {
    writes.push(`${method} ${path}`);
    return Response.json({ ok: true });
  });
  fireEvent.click(await findByRole(root, "button", { name: "Actions for brand-voice" }));
  fireEvent.click(getByRole(root, "menuitem", { name: "Delete" }));
  const dialog = within(getByRole(root, "alertdialog", { name: "Delete this skill?" }));
  expect(dialog.getByText("brand-voice is deleted for good. Agents stop using it.")).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(dialog.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(writes).toEqual(["DELETE /api/skills/voice"]));
});

it("holds write controls until the list can be read after a failed write", async () => {
  const reread = Promise.withResolvers<Response>();
  const retry = Promise.withResolvers<Response>();
  let reads = 0;
  let writes = 0;
  const root = open(() => {
    if (++reads === 2) return reread.promise;
    if (reads === 3) return retry.promise;
    return Response.json({ skills, system, agent });
  }, () => {
    writes += 1;
    return Response.json({ error: "fixture_write_failed" }, { status: 500 });
  });
  fireEvent.click(await findByRole(root, "button", { name: "Actions for brand-voice" }));
  fireEvent.click(getByRole(root, "menuitem", { name: "Disable" }));
  await waitFor(() => expect(reads).toBe(2));
  expect(getByRole<HTMLButtonElement>(root, "button", { name: "Restore old-deck" }).disabled).toBe(true);
  reread.resolve(Response.json({ error: "offline" }, { status: 503 }));
  const retryButton = await findByRole<HTMLButtonElement>(root, "button", { name: "Retry" });
  await waitFor(() => expect(retryButton.disabled).toBe(false));
  expect(getByRole(root, "alert").textContent).toContain("fixture write failed");
  expect(queryByRole(root, "button", { name: "Restore old-deck" })).toBeNull();
  fireEvent.click(retryButton);
  expect(queryByRole(root, "button", { name: "Restore old-deck" })).toBeNull();
  retry.resolve(Response.json({ skills, system, agent }));
  await waitFor(() => expect(getByRole<HTMLButtonElement>(root, "button", { name: "Restore old-deck" }).disabled).toBe(false));
  expect(writes).toBe(1);
});

it("lets users retry a failed list and shows the empty copy after recovery", async () => {
  let reads = 0;
  const root = open(() => ++reads === 1 ? Response.json({}, { status: 503 }) : Response.json({ skills: [], system, agent: [] }));
  expect((await findByRole(root, "alert")).textContent).toContain("Couldn’t load the skills on this computer.");
  fireEvent.click(getByRole(root, "button", { name: "Retry" }));
  expect(await findByText(root, "No skills yet. They show here after you upload, create or import a skill.")).toBeTruthy();
  expect(getByText(root, "None of your agents has skills in its workspace.")).toBeTruthy();
});
