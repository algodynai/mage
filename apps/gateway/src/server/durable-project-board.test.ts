import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { call, fakeWorker, interrupt, lead, newProject, startGateway, startWorker, task, touch, type Gateway, type User } from "../test-utils/projects-gateway.js";
import { waitForFileLoop } from "../test-utils/durable-gateway.js";

// ALG-1291: the main seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").

/** The board page of one project, with the data that it has inside. */
async function board(gateway: Gateway, id: string, user: User = "local", init?: RequestInit) {
  const response = await gateway.request(user, "/x/projects/board/" + id, init);
  const html = await response.text();
  const inside = /<script type="application\/json" id="board">(.*?)<\/script>/s.exec(html)?.[1];
  const { data, token } = (inside ? JSON.parse(inside) : {}) as { data?: Board; token?: string };
  return { status: response.status, html, data: data!, token };
}
type Board = { now: string; groups: { id: string; count: number; tasks: Record<string, unknown>[] }[]; [key: string]: unknown };

it("gives the board page with the tasks in groups, the question first", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    expect((await board(gateway, project.id)).data.groups).toEqual([]);
    const removed = await task(gateway, project, { action: "add", title: "Check the setup" });
    await task(gateway, project, { action: "remove", task: removed.id });
    expect((await board(gateway, project.id)).data).toMatchObject({ groups: [], hadTasks: true });
    await task(gateway, project, { action: "add", title: "Payments", status: "done", note: "148 lines", prUrl: "https://example.test/o/r/pull/212" });
    await task(gateway, project, { action: "add", title: "Invoices", note: "Starts when a worker is free" });
    await task(gateway, project, { action: "add", title: "Refunds", status: "needs_you", question: "Round up?", note: "PR #215 waits for this." });
    await task(gateway, project, { action: "add", title: "Coupons", status: "done", prUrl: "https://example.test/changes/abc" });
    const page = await board(gateway, project.id);
    expect(page.status).toBe(200);
    expect(page.data.now).toEqual(expect.any(String));
    expect(page.data.groups).toEqual([
      { id: "needs_you", count: 1, tasks: [{ title: "Refunds", text: "Round up? PR #215 waits for this." }] },
      { id: "todo", count: 1, tasks: [{ title: "Invoices", text: "Starts when a worker is free" }] },
      { id: "done", count: 2, tasks: [
        { title: "Payments", text: "148 lines", pr: { label: "PR #212", url: "https://example.test/o/r/pull/212" } },
        { title: "Coupons", pr: { label: "PR", url: "https://example.test/changes/abc" } },
      ] },
    ]);
  } finally {
    await gateway.close();
  }
}, 60_000);

async function setRole(gateway: Gateway, user: User, role: "superadmin" | "admin" | "user") {
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run(role, gateway.accountId(user));
}

const rows = async (gateway: Gateway, id: string) =>
  (await board(gateway, id)).data.groups.flatMap((group) => group.tasks.map((row) => ({ group: group.id, ...row } as Record<string, unknown>)));
const groupsOf = async (gateway: Gateway, id: string) => (await rows(gateway, id)).map(({ group, title }) => [group, title]);

it("shows what each worker does, and a failed or stopped one with reason and next step, also after a restart", async () => {
  const gateway = await startGateway({ dropReports: true });
  try {
    await fakeWorker(gateway);
    const project = await newProject(gateway);
    const ids: Record<string, string> = {};
    const runs: Record<string, string> = {};
    for (const name of ["invoices", "refunds", "plans"]) {
      runs[name] = await startWorker(gateway, project, "worker-" + name);
      ids[name] = (await task(gateway, project, { action: "add", title: name, status: "in_progress", runId: runs[name], note: "Old note." })).id;
    }
    await vi.waitFor(async () => expect(await rows(gateway, project.id)).toEqual(["invoices", "refunds", "plans"].map((name) =>
      ({ group: "working", title: name, text: "Counting in /srv/orchard.", runId: runs[name], since: expect.any(String) }))),
    { timeout: 15_000, interval: 500 });

    await touch(gateway, "fail-worker-refunds");
    await interrupt(gateway, runs.plans!);
    const ended = (how: string, title: string, text: string) =>
      ({ group: "not_running", title, text, runId: runs[title], ended: { how, at: expect.any(String) } });
    // The note is older than the end of the worker, so it says nothing about what comes next.
    const notRunning = [
      ended("failed", "refunds", "process exited (code 3)"),
      ended("stopped", "plans", "The worker was stopped."),
    ];
    await vi.waitFor(async () => expect((await rows(gateway, project.id)).slice(0, 2)).toEqual(notRunning), { timeout: 15_000, interval: 500 });
    // A restart kills the worker that still runs. It leaves no end of its own.
    await gateway.restart(undefined, async () => {
      process.kill(Number(await fs.readFile(path.join(gateway.home, "pid-worker-invoices"), "utf8")), "SIGKILL");
    });
    await vi.waitFor(async () => expect(await groupsOf(gateway, project.id)).toEqual(
      [["not_running", "invoices"], ["not_running", "refunds"], ["not_running", "plans"]]), { timeout: 15_000, interval: 500 });

    await task(gateway, project, { action: "update", task: ids.refunds, note: "The Lead will try again." });
    await task(gateway, project, { action: "update", task: ids.plans, note: "Tell the Lead when to go on." });
    expect((await rows(gateway, project.id)).map(({ text }) => text).slice(1)).toEqual(
      ["process exited (code 3) The Lead will try again.", "Tell the Lead when to go on."]);

    await fs.rm(path.join(gateway.home, "fail-worker-refunds"));
    const resumed = await lead(gateway, project, { action: "resume", runId: runs.refunds, prompt: "worker-refunds", mode: "async" }, { tool: "subagent" });
    expect(resumed.isError, resumed.text).toBe(false);
    await vi.waitFor(async () => expect(await groupsOf(gateway, project.id)).toEqual(
      [["not_running", "invoices"], ["not_running", "plans"], ["working", "refunds"]]), { timeout: 15_000, interval: 500 });
    const restarted = await lead(gateway, project, { action: "resume", runId: runs.plans, prompt: "worker-plans", mode: "async" }, { tool: "subagent" });
    expect(restarted.isError, restarted.text).toBe(false);
    await vi.waitFor(async () => expect(await groupsOf(gateway, project.id)).toEqual(
      [["not_running", "invoices"], ["working", "refunds"], ["working", "plans"]]), { timeout: 15_000, interval: 500 });
    await touch(gateway, "release-worker-refunds");
    await vi.waitFor(async () => expect((await rows(gateway, project.id)).find(({ title }) => title === "refunds")!.text).not.toBe("Counting in /srv/orchard."),
      { timeout: 15_000, interval: 500 });
  } finally {
    await gateway.close();
  }
}, 90_000);

/** Writes the error that a run ended with, as a runtime records it. */
async function setError(gateway: Gateway, runId: string, lastError: string | undefined) {
  const file = path.join(gateway.home, "sessions", "subagents", "runs", runId, "state.json");
  const state = JSON.parse(await fs.readFile(file, "utf8")) as object;
  await fs.writeFile(file, JSON.stringify({ ...state, lastError }));
}

it("gives the first sentence of the error of a failed worker, at most 200 characters, and a text without one", async () => {
  const gateway = await startGateway({ dropReports: true });
  try {
    await fakeWorker(gateway);
    const project = await newProject(gateway);
    const runId = await startWorker(gateway, project, "worker-refunds");
    await task(gateway, project, { action: "add", title: "Refunds", status: "in_progress", runId });
    await touch(gateway, "fail-worker-refunds");
    await vi.waitFor(async () => expect((await rows(gateway, project.id))[0]).toMatchObject({ group: "not_running" }), { timeout: 15_000, interval: 500 });
    for (const [error, shown] of [
      ["The database v1.2 did not start. Port 5432 is busy.", "The database v1.2 did not start."],
      ["No space left\n  at write", "No space left"],
      ["z".repeat(300), "z".repeat(200)],
      [undefined, "The worker ended without an error text."],
    ] as const) {
      await setError(gateway, runId, error);
      expect((await rows(gateway, project.id))[0]!.text).toBe(shown);
    }
  } finally {
    await gateway.close();
  }
}, 60_000);

/** What the page does at each read: a POST without cookies. */
async function read(gateway: Gateway, id: string, token: unknown) {
  const response = await fetch(gateway.url("/x/projects/board/" + id + "/data"), {
    method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ token }),
  });
  return { status: response.status, cors: response.headers.get("Access-Control-Allow-Origin"), body: await response.json() as Board };
}

it("reads the data with the token of its page only, also after a restart, for 8 hours", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    await setRole(gateway, "alice", "admin");
    const project = await newProject(gateway, "Orchard", "alice");
    const other = await newProject(gateway, "Kiln", "alice");
    const page = await board(gateway, project.id, "alice");
    const otherToken = (await board(gateway, other.id, "alice")).token!;
    await task(gateway, project, { action: "add", title: "Gate" }, "alice");
    const now = await read(gateway, project.id, page.token);
    expect(now).toMatchObject({ status: 200, cors: "*", body: { groups: [{ id: "todo", tasks: [{ title: "Gate" }] }] } });
    for (const token of [undefined, "", "x.y", page.token + "x", otherToken]) {
      expect(await read(gateway, project.id, token), String(token)).toMatchObject({ status: 401, cors: "*" });
    }
    const key = await fs.stat(path.join(gateway.home, "extensions", "projects", "board.key"));
    expect(key.mode & 0o777).toBe(0o600);
    await gateway.restart();
    expect((await read(gateway, project.id, page.token)).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 8 * 60 * 60 * 1000 - 60_000 });
    expect((await read(gateway, project.id, page.token)).status).toBe(200);
    vi.setSystemTime(Date.now() + 120_000);
    expect(await read(gateway, project.id, page.token)).toMatchObject({ status: 401, cors: "*" });
    expect(await save(gateway, project.id, page.token, "notes", "", "No")).toMatchObject({ status: 401, cors: "*" });
  } finally {
    vi.useRealTimers();
    await gateway.close();
  }
}, 60_000);

async function save(gateway: Gateway, id: string, token: unknown, file: string, start: string, text: string) {
  const response = await fetch(gateway.url(`/x/projects/board/${id}/save`), {
    method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ token, file, start, text }),
  });
  return { status: response.status, cors: response.headers.get("Access-Control-Allow-Origin"), body: await response.json() as object };
}

it("saves project files with the page token and keeps concurrent writes apart", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const { id } = project;
    const { token, data } = await board(gateway, id);
    expect(data).toMatchObject({ editable: { rules: true, notes: true } });
    expect(data).not.toHaveProperty("folder");
    expect(await save(gateway, id, null, "rules", "", "No")).toMatchObject({ status: 401, cors: "*" });
    expect((await save(gateway, id, token, "rules", "", "x".repeat(501))).status).toBe(400);
    expect((await save(gateway, id, token, "notes", "", "x".repeat(8001))).status).toBe(400);
    expect(await save(gateway, id, token, "rules", "", " First \r\n\r\nSecond\n First ")).toMatchObject({
      status: 200, cors: "*", body: { text: "First\nSecond" },
    });
    const results = await Promise.all([" First draft \n", "Second draft"].map((draft) => save(gateway, id, token, "notes", "", draft)));
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    const current = (results.find(({ status }) => status === 200)!.body as { text: string }).text;
    expect(results.find(({ status }) => status === 409)?.body).toMatchObject({ text: current });
    expect([" First draft \n", "Second draft"]).toContain(current);
    let next = (await read(gateway, id, token)).body;
    expect(next).toMatchObject({ rules: ["First", "Second"], notes: current });
    expect(next).not.toHaveProperty("newRule");
    const spaced = "  Keep this space  \n";
    expect((await save(gateway, id, token, "notes", current, spaced)).body).toMatchObject({ text: spaced });
    expect((await read(gateway, id, token)).body.notes).toBe(spaced);
    expect((await save(gateway, id, token, "notes", spaced, "  \n")).body).toMatchObject({ text: "" });

    const configFile = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(configFile, "utf8"));
    const { reloadConfig } = await import("../config/index.js");
    config.extensions.projects.enabled = false;
    await fs.writeFile(configFile, JSON.stringify(config));
    reloadConfig();
    expect((await save(gateway, id, token, "rules", "First\nSecond", "No")).status).toBe(404);
    expect((await board(gateway, id)).status).toBe(404);
    config.extensions.projects.enabled = true;
    await fs.writeFile(configFile, JSON.stringify(config));
    reloadConfig();

    expect((await call(gateway, "project_archive", { project: id })).isError).toBe(false);
    const feed = await gateway.request("local", `/api/agents/pilot/feed?thread=${project.threadId}`);
    expect(await feed.json()).toMatchObject({ project: { title: "Orchard", archived: true } });
    expect((await save(gateway, id, token, "notes", "", "No")).status).toBe(403);
    next = (await read(gateway, id, token)).body;
    expect(next).toMatchObject({ notes: "", rules: ["First", "Second"], editable: { rules: false, notes: false } });
  } finally {
    await gateway.close();
  }
}, 60_000);

const asJson = (body: unknown, method = "POST"): RequestInit =>
  ({ method, headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body) });

it("gives no other person the board, and no token to an admin who views the app as the owner", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    await setRole(gateway, "alice", "superadmin");
    await setRole(gateway, "bob", "admin");
    const project = await newProject(gateway, "Orchard", "bob");
    await task(gateway, project, { action: "add", title: "Secret gate" }, "bob");
    const own = await board(gateway, project.id, "bob");
    expect(own.status).toBe(200);
    // Another superadmin, a member, no account and an unknown project.
    for (const [user, id] of [["alice", project.id], ["carol", project.id], ["bob", "orchard-000000"]] as const) {
      const refused = await board(gateway, id, user);
      expect(refused.status, user).toBe(404);
      expect(refused.html).not.toContain("Secret gate");
    }
    expect((await fetch(gateway.url("/x/projects/board/" + project.id), { redirect: "manual" })).status).toBe(302);

    expect((await gateway.request("alice", "/api/admin/impersonate/start", asJson({ targetUserId: gateway.accountId("bob") }))).status).toBe(204);
    const viewed = await board(gateway, project.id, "alice");
    expect(viewed).toMatchObject({ status: 200, data: { groups: [{ id: "todo", tasks: [{ title: "Secret gate" }] }] } });
    expect(viewed.token).toBeUndefined();
    expect(viewed.data).toMatchObject({ editable: { rules: false, notes: false } });
    expect((await save(gateway, project.id, viewed.token, "notes", "", "No")).status).toBe(401);
    expect((await gateway.request("alice", "/api/admin/impersonate/end", asJson({}))).status).toBe(204);

    // An open board gives nothing after the owner loses the lead or Projects.
    const refusedNow = async () => {
      expect((await board(gateway, project.id, "bob")).status).toBe(404);
      expect(await read(gateway, project.id, own.token)).toEqual({ status: 404, cors: "*", body: { error: "not_found" } });
      expect(await save(gateway, project.id, own.token, "notes", "", "No")).toEqual({ status: 404, cors: "*", body: { error: "not_found" } });
    };
    const visibility = (value: boolean) => gateway.request("alice", "/api/admin/forks/pilot/visibility", asJson({ public: value }, "PATCH"));
    expect((await visibility(false)).status).toBeLessThan(300);
    await refusedNow();
    expect((await visibility(true)).status).toBeLessThan(300);
    expect((await read(gateway, project.id, own.token)).status).toBe(200);
    await setRole(gateway, "bob", "user");
    await refusedNow();
  } finally {
    await gateway.close();
  }
}, 60_000);

async function sidebarItems(gateway: Gateway, user: User = "local") {
  const body = await (await gateway.request(user, "/api/me/sidebar-extensions")).json() as
    { extensions: { id: string; items: { id: string; thread: { panel?: object }; question?: string }[] }[] };
  // Without the Projects entry, which has no thread.
  return body.extensions.find((extension) => extension.id === "projects")!.items.filter(({ id }) => id !== "all");
}

it("gives each project its board button and the question that waits, and a broken task list affects one project only", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const other = await newProject(gateway, "Kiln");
    const item = async (id: string) => (await sidebarItems(gateway)).find((found) => found.id === id)!;
    expect((await item(project.id)).thread.panel).toEqual({ name: "Board", icon: "square-kanban", path: "/x/projects/board/" + project.id });
    expect(await item(project.id)).not.toHaveProperty("question");
    const first = await task(gateway, project, { action: "add", title: "Paint", status: "needs_you", question: "Green or blue?" });
    await task(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" });
    await task(gateway, other, { action: "add", title: "Clay", status: "needs_you", question: "Which clay?" });
    expect((await item(project.id)).question).toBe("Green or blue?");
    await task(gateway, project, { action: "update", task: first.id, status: "done" });
    expect((await item(project.id)).question).toBe("Which gate?");
    // The person marks the question as handled in Open loops.
    const [loop] = ((await (await gateway.request("local", "/api/me/open-loops")).json()) as { items: { id: string; at: number; text: string }[] })
      .items.filter(({ text }) => text === "Which gate?");
    expect((await gateway.request("local", "/api/me/open-loops/handled",
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: loop!.id, at: loop!.at, handled: true }) })).status).toBe(200);
    expect(await item(project.id)).not.toHaveProperty("question");
    expect((await board(gateway, project.id)).data.groups.map(({ id }) => id)).toEqual(["todo", "done"]);
    await task(gateway, project, { action: "add", title: "Door", status: "needs_you", question: "Which door?" });

    const page = await board(gateway, project.id);
    await fs.writeFile(path.join(gateway.home, "extensions", "projects", project.id, "tasks.json"), "not json");
    expect(await item(project.id)).not.toHaveProperty("question");
    expect((await item(other.id)).question).toBe("Which clay?");
    const broken = await read(gateway, project.id, page.token);
    expect(broken).toMatchObject({ status: 200, body: { tasksFailed: true, groups: [] } });
    expect((await board(gateway, project.id)).data).toMatchObject({ tasksFailed: true });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the rules, the notes and their times, and marks the newest rule", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const { token, data } = await board(gateway, project.id);
    expect(data).toMatchObject({ rules: [], notes: "", changed: { rules: expect.any(String), notes: expect.any(String) } });
    expect(data).not.toHaveProperty("newRule");
    const before = new Date().toISOString();
    for (const args of [{ action: "add_rule", text: "Keep every PR under 200 lines." }, { action: "set_notes", text: "Goal: tests.\n\nState: started." }]) {
      expect((await lead(gateway, project, args, { tool: "project_memory" })).isError).toBe(false);
    }
    const next = (await read(gateway, project.id, token)).body as Board & { newRule: { addedAt: string }; changed: { rules: string; notes: string } };
    expect(next).toMatchObject({
      rules: ["Keep every PR under 200 lines."], notes: "Goal: tests.\n\nState: started.",
      newRule: { text: "Keep every PR under 200 lines." },
    });
    expect(next.newRule.addedAt >= before).toBe(true);
    expect(Date.parse(next.changed.notes)).toBeGreaterThanOrEqual(Date.parse(before) - 1000);
    // The text of a task, a rule or a note cannot leave the data of the page.
    const html = "</script><img src=x onerror=alert(1)>";
    await task(gateway, project, { action: "add", title: html, status: "needs_you", question: html, note: html });
    await lead(gateway, project, { action: "add_rule", text: html }, { tool: "project_memory" });
    const page = await board(gateway, project.id);
    expect(page.html).not.toContain("<img");
    expect(page.data).toMatchObject({ rules: ["Keep every PR under 200 lines.", html], groups: [{ tasks: [{ title: html, text: html + " " + html }] }] });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the page the theme of the cookie, and the theme of the system without one", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const html = async (cookie: string) =>
      (await fetch(gateway.url("/x/projects/board/" + project.id), { headers: { Cookie: cookie } })).text();
    expect(await html("mage-theme=dark")).toContain('<html lang="en" data-theme="dark">');
    expect(await html("mage-theme=light")).toContain('<html lang="en" data-theme="light">');
    expect(await html("")).toContain('<html lang="en">');
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives an owner who cannot choose a folder no server path, on the board, in Files and in the sidebar", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    await setRole(gateway, "alice", "admin");
    const project = await newProject(gateway, "Orchard", "alice");
    const tell = async (tool: string, args: object) =>
      expect((await lead(gateway, project, args, { user: "alice", tool })).isError).toBe(false);
    await tell("project_memory", { action: "set_notes", text: "Goal: tests." });
    const notesStart = "Goal: tests.";
    const realNotes = notesStart + "\nThe code is in /srv/orchard.\nSee https://example.test/a.";
    const folder = path.join(gateway.home, "orchard");
    await fs.mkdir(folder);
    const withFolder = (await call(gateway, "project_create", { title: "Folder", lead: "pilot", folder }, { user: "alice" })).json();
    const folderPage = await board(gateway, withFolder.id, "alice");
    expect(folderPage.data.folder).toMatchObject({ name: "orchard", path: expect.stringMatching(/\/orchard$/) });
    await tell("project_memory", { action: "add_rule", text: "One PR per area." });
    await tell("project_memory", { action: "add_rule", text: "Build in /srv/orchard." });
    await tell("project_task", { action: "add", title: "Clean /srv/orchard", status: "needs_you", question: "Delete /srv/orchard?" });
    const own = await board(gateway, project.id, "alice");
    expect(own.html).toContain("/srv/orchard");

    // Only superadmins can choose a folder now.
    const file = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(file, "utf8")) as { extensions: { projects: object } };
    Object.assign(config.extensions.projects, { chooseFolder: "superadmin" });
    await fs.writeFile(file, JSON.stringify(config));
    (await import("../config/index.js")).reloadConfig();

    expect((await board(gateway, withFolder.id, "alice")).data).not.toHaveProperty("folder");
    expect((await read(gateway, withFolder.id, folderPage.token)).body).not.toHaveProperty("folder");
    expect((await read(gateway, project.id, own.token)).body).toMatchObject({ editable: { rules: false, notes: true } });
    for (const key of ["rules", "notes"]) {
      const blocked = await save(gateway, withFolder.id, folderPage.token, key, "", "  Test the /login page  ");
      expect(blocked.status).toBe(422);
      expect(JSON.stringify(blocked.body)).not.toContain("/login");
    }
    expect((await read(gateway, withFolder.id, folderPage.token)).body).toMatchObject({
      rules: [], notes: "", editable: { rules: true, notes: true },
    });
    expect((await save(gateway, withFolder.id, folderPage.token, "rules", "", "Test the sign-in page")).status).toBe(200);
    // A write by the Lead can already be in progress when folder access changes.
    const { createProjectStore } = await import("../../../../packages/extensions/projects/src/store.js");
    await createProjectStore(path.join(gateway.home, "extensions", "projects")).setNotes(gateway.accountId("alice"), project.id, realNotes);
    const hidden = "Hidden, because it names a folder of the server.";
    const conflict = await save(gateway, project.id, own.token, "notes", notesStart, "My draft");
    expect(conflict).toMatchObject({ status: 409, body: { text: notesStart + "\n" + hidden + "\nSee https://example.test/a.", editable: false } });
    expect(JSON.stringify(conflict)).not.toContain("/srv/orchard");
    expect((await save(gateway, project.id, own.token, "notes", realNotes, "My draft")).status).toBe(403);
    const page = await board(gateway, project.id, "alice");
    const next = await read(gateway, project.id, own.token);
    for (const data of [page.data, next.body]) {
      expect(data).toMatchObject({
        editable: { rules: false, notes: false }, rules: ["One PR per area.", hidden], notes: "Goal: tests.\n" + hidden + "\nSee https://example.test/a.",
        groups: [{ tasks: [{ title: hidden, text: hidden }] }],
      });
      expect(data).not.toHaveProperty("newRule");
      expect(JSON.stringify(data)).not.toContain("/srv/orchard");
    }
    expect((await sidebarItems(gateway, "alice"))[0]!.question).toBe(hidden);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("shows the progress line of a worker without the source of a block", async () => {
  const gateway = await startGateway({ dropReports: true });
  try {
    await fakeWorker(gateway);
    const said = '```openui-lang\nroot = Compare([{name: "Raised bed"}], [{point: "Drainage", values: ["good: fast"]}])\n```';
    await fs.writeFile(path.join(gateway.home, "said.json"), JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: said } }) + "\n");
    await fs.writeFile(path.join(gateway.home, "codex"), `#!/bin/sh
cat "${gateway.home}/said.json"
${waitForFileLoop(`${gateway.home}/release`, gateway.home)}
`, { mode: 0o755 });
    const project = await newProject(gateway);
    const runId = await startWorker(gateway, project, "worker-refunds");
    await task(gateway, project, { action: "add", title: "Refunds", status: "in_progress", runId });
    await vi.waitFor(async () => expect((await rows(gateway, project.id))[0]!.text).toContain("Raised bed"), { timeout: 15_000, interval: 500 });
    expect((await rows(gateway, project.id))[0]!.text).toBe("**Raised bed**\n- Drainage: ✓ fast");
    await touch(gateway, "release");
  } finally {
    await gateway.close();
  }
}, 60_000);
