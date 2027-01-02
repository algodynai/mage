import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { call, fakeWorker, interrupt, lead, newProject, request, sendId, startGateway, startWorker, task, touch, type Gateway, type Lead, type Task, type User } from "../test-utils/projects-gateway.js";
import { loopGuard } from "../test-utils/durable-gateway.js";

// ALG-1270: the main seam of the issue's "Testing Decisions" (Pom: "the spec and the split in three are accepted").
type Loop = {
  id: string; type: string; status: string; text: string; at: number; key?: string; href: string;
  agent: { id: string; name: string };
  place: { kind: string; thread?: { id: string; title: string; hidden?: boolean } };
};

const json = (body: unknown, method = "POST"): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** What `project_get` from Main says about the tasks. */
async function tasksOf(gateway: Gateway, project: Lead, user: User = "local") {
  const result = await call(gateway, "project_get", { project: project.id }, { user });
  expect(result.isError, result.text).toBe(false);
  return JSON.parse(result.text) as { tasks: Task[]; doneCount: number; tasksError?: string };
}

/** The questions of Open loops. A reply of an agent in Main is also an item there, and no question. */
const loops = async (gateway: Gateway, user: User = "local") =>
  ((await (await gateway.request(user, "/api/me/open-loops")).json()) as { items: Loop[] }).items
    .filter(({ type }) => type === "question");
const dot = async (gateway: Gateway, user: User = "local") =>
  ((await (await gateway.request(user, "/api/me/agent-activity")).json()) as { waiting: boolean }).waiting;

it("keeps the task list of the Lead and gives it to project_get from Main, also after a restart", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    expect(await tasksOf(gateway, project)).toMatchObject({ tasks: [], doneCount: 0 });
    const first = await task(gateway, project, { action: "add", title: "Count the beds", note: "Then paint.", prUrl: "https://example.test/pr/1" });
    expect(first).toMatchObject({ title: "Count the beds", status: "todo", note: "Then paint.", prUrl: "https://example.test/pr/1" });
    const second = await task(gateway, project, { action: "add", title: "Paint the fence" });
    expect(second.id).not.toBe(first.id);
    expect(await task(gateway, project, { action: "update", task: first.id, status: "in_progress", note: "", prUrl: "" }))
      .toEqual(expect.not.objectContaining({ note: expect.anything() }));
    expect((await tasksOf(gateway, project)).tasks[0]).not.toHaveProperty("prUrl");

    for (const [args, error] of [
      [{ action: "add" }, "needs a title"],
      [{ action: "add", title: "x".repeat(121) }, "120"],
      [{ action: "add", title: "A", note: "x".repeat(501) }, "500"],
      [{ action: "add", title: "A", prUrl: "ftp://example.test/a" }, "http"],
      [{ action: "update", status: "done" }, "needs the ID"],
      [{ action: "update", task: "t99", status: "done" }, "no task"],
      [{ action: "add", title: "A", status: "needs_you" }, "needs a question"],
      [{ action: "add", title: "A", question: "Which?" }, "only with the status needs_you"],
    ] as const) {
      const result = await lead(gateway, project, args);
      expect(result, JSON.stringify(args)).toMatchObject({ isError: true, text: expect.stringContaining(error) });
    }

    await gateway.restart();
    expect((await tasksOf(gateway, project)).tasks.map(({ title, status }) => [title, status]))
      .toEqual([["Count the beds", "working"], ["Paint the fence", "todo"]]);
    await task(gateway, project, { action: "update", task: first.id, status: "done" });
    await lead(gateway, project, { action: "remove", task: second.id });
    expect((await lead(gateway, project, { action: "list" })).value()).toMatchObject({ tasks: [{ id: first.id, status: "done" }], doneCount: 1 });
    await request(gateway, project.sessionId);
    const prompt = gateway.prompt(-1);
    expect(prompt).toContain("Put each piece of work on the task list before you start it.");
    expect(prompt).toContain("needs_you");
    expect(prompt).not.toContain("Count the beds");
    // Only the thread of the project gets the tool.
    await request(gateway);
    expect(gateway.offeredTools(-1)).toContain("project_get");
    expect(gateway.offeredTools(-1)).not.toContain("project_task");
  } finally {
    await gateway.close();
  }
}, 60_000);

const states = async (gateway: Gateway, project: Lead) =>
  (await tasksOf(gateway, project)).tasks.map(({ status, reason, worker }) => [status, reason, worker?.status]);
const waitForStates = (gateway: Gateway, project: Lead, expected: unknown[]) =>
  vi.waitFor(async () => expect(await states(gateway, project)).toEqual(expected), { timeout: 15_000, interval: 500 });

it("shows the state of each linked worker while it runs, after it ends and after a restart", async () => {
  const gateway = await startGateway({ dropReports: true });
  try {
    await fakeWorker(gateway);
    const project = await newProject(gateway);
    const ids: string[] = [];
    for (const name of ["worker-done", "worker-failed", "worker-stopped"]) {
      const runId = await startWorker(gateway, project, name);
      const added = await task(gateway, project, { action: "add", title: name, status: "in_progress", runId });
      expect(added).toMatchObject({ status: "working", runId, worker: { runId, label: name, startedAt: expect.any(String) } });
      ids.push(added.id);
    }
    await task(gateway, project, { action: "add", title: "Paint" });
    const running = ["working", undefined, "running"];
    const todo = ["todo", undefined, undefined];
    await waitForStates(gateway, project, [running, running, running, todo]);
    await vi.waitFor(async () => expect((await tasksOf(gateway, project)).tasks[0]!.worker!.progress).toContain("Counting in"), { timeout: 10_000, interval: 500 });
    expect((await tasksOf(gateway, project)).tasks[0]!.worker).not.toHaveProperty("finishedAt");

    await touch(gateway, "release-worker-done");
    await touch(gateway, "fail-worker-failed");
    await interrupt(gateway, (await tasksOf(gateway, project)).tasks[2]!.runId!);
    const ended = [["working", undefined, "done"], ["not_running", "failed", "error"], ["not_running", "stopped", "interrupted"], todo];
    await waitForStates(gateway, project, ended);
    for (const restarted of [false, true]) {
      if (restarted) await gateway.restart();
      expect(await states(gateway, project)).toEqual(ended);
      const [done, failed, stopped] = (await tasksOf(gateway, project)).tasks;
      expect(failed!.worker).toMatchObject({ error: expect.any(String), finishedAt: expect.any(String) });
      expect(done!.worker!.finishedAt).toEqual(expect.any(String));
      expect(stopped!.worker!.finishedAt).toEqual(expect.any(String));
    }

    // A new run takes the task back to working, and so does a resume of the run.
    await fs.rm(path.join(gateway.home, "fail-worker-failed"));
    const next = await startWorker(gateway, project, "worker-next");
    await task(gateway, project, { action: "update", task: ids[1], runId: next });
    const resumed = await lead(gateway, project, { action: "resume", runId: (await tasksOf(gateway, project)).tasks[2]!.runId, prompt: "worker-stopped", mode: "async" }, { tool: "subagent" });
    expect(resumed.isError, resumed.text).toBe(false);
    await waitForStates(gateway, project, [["working", undefined, "done"], running, running, todo]);
    await touch(gateway, "release-worker-next");
    await touch(gateway, "release-worker-stopped");
    const finished = ["working", undefined, "done"];
    await waitForStates(gateway, project, [finished, finished, finished, todo]);

    // A run that is gone gives no worker.
    await fs.rm(path.join(gateway.home, "sessions", "subagents"), { recursive: true, force: true });
    expect((await tasksOf(gateway, project)).tasks.map(({ worker }) => worker)).toEqual([undefined, undefined, undefined, undefined]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("refuses a link to a run of another thread, another lead or an unknown run", async () => {
  const gateway = await startGateway({ dropReports: true, additionalAgents: [{ id: "grug", model: { provider: "faux", model: "fixture" }, extraYaml: "toolDeferral: { enabled: false }" }] });
  try {
    await fakeWorker(gateway);
    const project = await newProject(gateway);
    const other = await newProject(gateway, "Kiln");
    const own = await startWorker(gateway, project, "worker-own");
    const otherThread = await startWorker(gateway, other, "worker-other");
    const added = await task(gateway, project, { action: "add", title: "Count" });
    const started = await call(gateway, "subagent", { action: "start", profile: "Counter", label: "main", prompt: "worker-main", mode: "async" });
    const fromMain = (started.json() as unknown as { runId: string }).runId;
    for (const runId of [otherThread, fromMain, "sar_unknown", "../x"]) {
      const result = await lead(gateway, project, { action: "update", task: added.id, runId });
      expect(result, runId).toMatchObject({ isError: true, text: expect.stringContaining("Link only a worker that you started in this thread") });
      expect(await lead(gateway, project, { action: "add", title: "A", runId })).toMatchObject({ isError: true });
    }
    // A run of another lead.
    const theirs = (await call(gateway, "project_create", { title: "Shed", lead: "grug" })).json();
    const id = sendId("grug");
    gateway.script({ tool: "subagent", id, args: { action: "start", profile: "Counter", label: "grug", prompt: "worker-grug", mode: "async" } }, "Started.");
    expect((await gateway.request("local", "/api/agents/grug/messages",
      json({ message: "Go.", sessionId: "thread:" + theirs.threadId, clientSendId: id }))).status).toBe(202);
    const result = await vi.waitFor(() => {
      const found = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === id);
      if (found?.role !== "toolResult" || found.content[0]?.type !== "text") throw new Error("Missing worker result");
      return found.content[0].text;
    }, { timeout: 10_000 });
    const ofGrug = (JSON.parse(result) as { runId: string }).runId;
    expect(await lead(gateway, project, { action: "update", task: added.id, runId: ofGrug })).toMatchObject({ isError: true });
    expect((await tasksOf(gateway, project)).tasks.map(({ title, runId }) => [title, runId])).toEqual([["Count", undefined]]);
    expect((await task(gateway, project, { action: "update", task: added.id, runId: own })).runId).toBe(own);
    for (const name of ["own", "other", "main", "grug"]) await touch(gateway, "release-worker-" + name);
  } finally {
    await gateway.close();
  }
}, 90_000);

const handle = async (gateway: Gateway, loop: Loop, handled: boolean, user: User = "local") =>
  gateway.request(user, "/api/me/open-loops/handled", json({ id: loop.id, at: loop.at, handled }, "PUT"));
const statesOfTasks = async (gateway: Gateway, project: Lead, user: User = "local") =>
  (await tasksOf(gateway, project, user)).tasks.map(({ status, questionClosed }) => [status, questionClosed]);

it("puts one question of a task in Open loops, and clears it from Open loops, the chat and Mark handled", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const added = await task(gateway, project, {
      action: "add", title: "Choose the paint", status: "needs_you", question: "Green or blue?",
      note: "Then paint.", prUrl: "https://example.test/pr/1",
    });
    expect(added).toMatchObject({ status: "needs_you", question: "Green or blue?" });
    const [item, ...rest] = await loops(gateway);
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      type: "question", status: "waiting", text: "Green or blue?", agent: { id: "pilot" },
      place: { kind: "thread", thread: { id: project.threadId, title: "Orchard", hidden: true } },
      href: "/chat/pilot?thread=" + project.threadId,
    });
    expect(item!.key).toContain(project.id);
    expect(item!.key).toContain(added.id);
    const exchange = await (await gateway.request("local", "/api/me/open-loops/exchange?id=" + item!.id)).text();
    for (const part of ["Choose the paint", "Then paint.", "https://example.test/pr/1"]) expect(exchange).toContain(part);
    expect(await dot(gateway)).toBe(true);

    await task(gateway, project, { action: "update", task: added.id, status: "needs_you", question: "Green or red?" });
    expect((await loops(gateway)).map(({ id, text }) => [id, text])).toEqual([[item!.id, "Green or red?"]]);

    // Mark handled, and Undo. The thread stays open.
    expect((await handle(gateway, item!, true)).status).toBe(200);
    expect(await loops(gateway)).toEqual([]);
    expect(await dot(gateway)).toBe(false);
    expect(await statesOfTasks(gateway, project)).toEqual([["todo", true]]);
    // A change of another field does not ask again.
    await task(gateway, project, { action: "update", task: added.id, note: "Still waiting." });
    expect(await loops(gateway)).toEqual([]);
    expect((await handle(gateway, item!, false)).status).toBe(200);
    expect((await loops(gateway)).map(({ text }) => text)).toEqual(["Green or red?"]);
    expect(await statesOfTasks(gateway, project)).toEqual([["needs_you", undefined]]);

    // The page sends the reply to the thread of the item, then marks the item handled.
    gateway.script("Red it is.");
    expect((await gateway.send("local", "Red.\n\n> **Question:** Green or red?", { sessionId: project.sessionId, clientSendId: "reply" })).status).toBe(202);
    await gateway.waitForIdle("local", project.sessionId);
    expect((await handle(gateway, item!, true)).status).toBe(200);
    expect(JSON.stringify(gateway.requests.at(-1))).toContain("Red.");
    expect(await loops(gateway)).toEqual([]);
    expect(await statesOfTasks(gateway, project)).toEqual([["todo", true]]);
    expect((await gateway.waitForIdle("local")).items.filter((entry) => entry.role === "event" || JSON.stringify(entry).includes("Red"))).toEqual([]);

    // needs_you asks again, and an answer in the chat clears it at the next call of the Lead.
    await task(gateway, project, { action: "update", task: added.id, status: "needs_you" });
    expect((await loops(gateway)).map(({ text }) => text)).toEqual(["Green or red?"]);
    const answered = await task(gateway, project, { action: "update", task: added.id, status: "in_progress" });
    expect(answered).not.toHaveProperty("question");
    expect(await loops(gateway)).toEqual([]);
    expect(((await (await gateway.request("local", "/api/me/open-loops")).json()) as { closed: unknown[] }).closed).toEqual([]);

    // A remove withdraws the question.
    const other = await task(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" });
    await lead(gateway, project, { action: "remove", task: other.id });
    expect(await loops(gateway)).toEqual([]);

    // A question in a reply is only in the chat.
    gateway.script("Shall I paint the gate too?");
    expect((await gateway.send("local", "Status?", { sessionId: project.sessionId, clientSendId: "status" })).status).toBe(202);
    await gateway.waitForIdle("local", project.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await loops(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("withdraws the questions on an archive from the tool and the sidebar, and an unarchive does not ask again", async () => {
  const gateway = await startGateway();
  try {
    for (const way of ["tool", "sidebar"] as const) {
      const project = await newProject(gateway, "Orchard " + way);
      await task(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" });
      expect(await loops(gateway)).toHaveLength(1);
      // The withdraw must not need the task list.
      const file = path.join(gateway.home, "extensions", "projects", project.id, "tasks.json");
      const saved = await fs.readFile(file, "utf8");
      await fs.writeFile(file, "not json");
      if (way === "tool") await call(gateway, "project_archive", { project: project.id });
      else expect((await gateway.request("local", "/api/me/sidebar-extensions/action",
        json({ extension: "projects", type: "project", id: project.id, action: "archive" }))).status).toBe(200);
      expect(await loops(gateway)).toEqual([]);
      await fs.writeFile(file, saved);
      await call(gateway, "project_archive", { project: project.id, archived: false });
      expect(await loops(gateway)).toEqual([]);
      expect(await statesOfTasks(gateway, project)).toEqual([["todo", true]]);
    }
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a saved task when its question does not reach Open loops, and a broken task list affects one project only", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const store = path.join(gateway.home, "agent-questions.json");
    await fs.writeFile(store, "not json");
    const failed = await lead(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" });
    await fs.rm(store);
    const [saved] = (await tasksOf(gateway, project)).tasks;
    expect(saved).toMatchObject({ title: "Gate", status: "todo", questionClosed: true, question: "Which gate?" });
    expect(failed).toMatchObject({ isError: true, text: expect.stringContaining(`"${saved!.id}"`) });
    expect(failed.text).not.toContain(gateway.home);
    await task(gateway, project, { action: "update", task: saved!.id, status: "needs_you" });
    expect((await loops(gateway)).map(({ text }) => text)).toEqual(["Which gate?"]);

    const other = await newProject(gateway, "Kiln");
    await task(gateway, other, { action: "add", title: "Fire" });
    await fs.writeFile(path.join(gateway.home, "extensions", "projects", project.id, "tasks.json"), "not json");
    expect((await tasksOf(gateway, project)).tasksError).toContain("tasks.json of this project is broken");
    expect((await lead(gateway, project, { action: "list" })).isError).toBe(true);
    expect((await tasksOf(gateway, other)).tasks).toMatchObject([{ title: "Fire" }]);
    const sidebar = await (await gateway.request("local", "/api/me/sidebar-extensions")).text();
    expect(sidebar).toContain(project.id);
    expect(sidebar).toContain(other.id);
  } finally {
    await gateway.close();
  }
}, 60_000);

const setRole = async (gateway: Gateway, user: User, role: "admin" | "user") => {
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run(role, gateway.accountId(user));
};

it("gives no other admin a task or a question, and no server path to a person who cannot choose a folder", async () => {
  const gateway = await startGateway({ multiUser: true, dropReports: true });
  try {
    await setRole(gateway, "alice", "admin");
    await setRole(gateway, "bob", "admin");
    await fakeWorker(gateway);
    const project = await newProject(gateway, "Orchard", "alice");
    const runId = await startWorker(gateway, project, "worker-path", "alice");
    await task(gateway, project, { action: "add", title: "Count", status: "in_progress", runId }, "alice");
    const asked = await task(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" }, "alice");
    const named = await startWorker(gateway, project, "worker-fails /srv/label", "alice");
    await task(gateway, project, { action: "add", title: "Read /srv/title", status: "in_progress", note: "See /srv/note.", runId: named }, "alice");
    await touch(gateway, "fail-worker-fails");
    expect((await loops(gateway, "alice")).map(({ text }) => text)).toEqual(["Which gate?"]);

    expect(await loops(gateway, "bob")).toEqual([]);
    expect(await dot(gateway, "bob")).toBe(false);
    const read = await call(gateway, "project_get", { project: project.id }, { user: "bob" });
    expect(read).toMatchObject({ isError: true, text: expect.stringContaining("Project not found") });
    expect((await gateway.send("bob", "Go.", { sessionId: project.sessionId, clientSendId: "intrude" })).status).toBe(404);
    // Bob's own Lead reaches no task of this project by its ID, and cannot link the run of alice.
    const own = await newProject(gateway, "Kiln", "bob");
    expect(await lead(gateway, own, { action: "update", task: asked.id, status: "done" }, { user: "bob" })).toMatchObject({ isError: true });
    expect(await lead(gateway, own, { action: "add", title: "Theirs", runId }, { user: "bob" })).toMatchObject({ isError: true });
    expect((await loops(gateway, "alice")).map(({ text }) => text)).toEqual(["Which gate?"]);

    await vi.waitFor(async () => expect((await tasksOf(gateway, project, "alice")).tasks[0]!.worker!.progress).toContain("/srv/orchard"),
      { timeout: 10_000, interval: 500 });
    const { loadConfig, reloadConfig } = await import("../config/index.js");
    const file = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(file, "utf8"));
    config.extensions.projects.chooseFolder = "off";
    await fs.writeFile(file, JSON.stringify(config));
    reloadConfig();
    expect(loadConfig().extensions?.projects).toMatchObject({ chooseFolder: "off" });
    const hidden = await call(gateway, "project_get", { project: project.id }, { user: "alice" });
    expect(hidden.isError, hidden.text).toBe(false);
    for (const secret of ["/srv/orchard", "/srv/label", "/srv/title", "/srv/note"]) expect(hidden.text).not.toContain(secret);
    const tasksFile = path.join(gateway.home, "extensions", "projects", project.id, "tasks.json");
    const kept = await fs.readFile(tasksFile, "utf8");
    await fs.rm(tasksFile);
    await fs.symlink(path.join(gateway.home, "mage.json"), tasksFile);
    const broken = await call(gateway, "project_get", { project: project.id }, { user: "alice" });
    expect(broken.isError, broken.text).toBe(false);
    expect(broken.text).toContain("tasksError");
    expect(broken.text).not.toContain(gateway.home);
    await fs.rm(tasksFile);
    await fs.writeFile(tasksFile, kept);
    expect((JSON.parse(hidden.text) as { tasks: Task[] }).tasks[0]!.worker).toMatchObject({ runId, status: "running" });
    await touch(gateway, "release-worker-path");
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps a withdrawn question away from Undo, and an archived project asks nothing", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const ask = async (title: string) => {
      const added = await task(gateway, project, { action: "add", title, status: "needs_you", question: title + "?" });
      const [item] = await loops(gateway);
      expect((await handle(gateway, item!, true)).status).toBe(200);
      return { added, item: item! };
    };
    const removed = await ask("Gate");
    await lead(gateway, project, { action: "remove", task: removed.added.id });
    expect((await handle(gateway, removed.item, false)).status).toBe(404);
    const changed = await ask("Paint");
    await task(gateway, project, { action: "update", task: changed.added.id, status: "done" });
    expect((await handle(gateway, changed.item, false)).status).toBe(404);
    const archived = await ask("Fence");
    await call(gateway, "project_archive", { project: project.id });
    expect((await handle(gateway, archived.item, false)).status).toBe(404);
    expect(await loops(gateway)).toEqual([]);

    // The thread of an archived project still runs.
    const late = await task(gateway, project, { action: "add", title: "Late", status: "needs_you", question: "Too late?" });
    expect(late).toMatchObject({ status: "todo", questionClosed: true });
    expect(await loops(gateway)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

const context = async (gateway: Gateway, item: Loop) =>
  (await gateway.request("local", "/api/me/open-loops/exchange?id=" + item.id)).text();

it("keeps the context of a waiting question current, and keeps the earlier question when a new post fails", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const added = await task(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" });
    await task(gateway, project, { action: "update", task: added.id, title: "North gate", note: "Two are built.", prUrl: "https://example.test/pr/2" });
    const [item] = await loops(gateway);
    expect(item!.text).toBe("Which gate?");
    for (const part of ["North gate", "Two are built.", "https://example.test/pr/2"]) expect(await context(gateway, item!)).toContain(part);

    // A post refuses this person while the store cannot be written; the earlier question stays.
    const store = path.join(gateway.home, "agent-questions.json");
    const saved = await fs.readFile(store, "utf8");
    await fs.writeFile(store, "not json");
    expect(await lead(gateway, project, { action: "update", task: added.id, question: "Which side?" })).toMatchObject({ isError: true });
    await fs.writeFile(store, saved);
    expect((await loops(gateway)).map(({ text }) => text)).toEqual(["Which gate?"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lists the 20 newest done tasks, and clears a link to a run", async () => {
  const gateway = await startGateway({ dropReports: true });
  try {
    await fakeWorker(gateway);
    const project = await newProject(gateway);
    const runId = await startWorker(gateway, project, "worker-own");
    const open = await task(gateway, project, { action: "add", title: "Open", runId });
    expect(await task(gateway, project, { action: "update", task: open.id, runId: "" }))
      .toEqual(expect.not.objectContaining({ runId: expect.anything(), worker: expect.anything() }));
    for (let number = 1; number <= 21; number++) {
      await task(gateway, project, { action: "add", title: "Done " + number, status: "done" });
    }
    const { tasks, doneCount } = await tasksOf(gateway, project);
    expect(doneCount).toBe(21);
    expect(tasks.map(({ title }) => title)).toEqual(["Open", ...Array.from({ length: 20 }, (_, index) => "Done " + (index + 2))]);
    await touch(gateway, "release-worker-own");
  } finally {
    await gateway.close();
  }
}, 90_000);

// ALG-1292: what the sidebar item of a project says. Seams of the issue's "Testing Decisions" (Pom: "accepted as written").
type Row = { id: string; question?: string; tasks?: { done: number; total: number }; workers?: number };
const sidebarRow = async (gateway: Gateway, project: Lead, user: User = "local") => {
  const { extensions } = await (await gateway.request(user, "/api/me/sidebar-extensions")).json() as
    { extensions: { id: string; items: Row[] }[] };
  return extensions.find(({ id }) => id === "projects")!.items.find(({ id }) => id === project.id)!;
};

it("gives a sidebar item the number of tasks and the first question that waits, one project at a time", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const other = await newProject(gateway, "Kiln");
    const row = () => sidebarRow(gateway, project);
    expect(await row()).toMatchObject({ tasks: { done: 0, total: 0 }, workers: 0 });
    expect(await row()).not.toHaveProperty("question");

    await task(gateway, project, { action: "add", title: "Dig", status: "done" });
    const gate = await task(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" });
    const paint = await task(gateway, project, { action: "add", title: "Paint", status: "needs_you", question: "Which paint?" });
    await task(gateway, other, { action: "add", title: "Fire", status: "needs_you", question: "How hot?" });
    expect(await row()).toMatchObject({ question: "Which gate?", tasks: { done: 1, total: 3 } });
    expect(await sidebarRow(gateway, other)).toMatchObject({ question: "How hot?", tasks: { done: 0, total: 1 } });

    // Mark handled hides the first, so the second shows.
    const [first] = (await loops(gateway)).filter(({ text }) => text === "Which gate?");
    expect((await handle(gateway, first!, true)).status).toBe(200);
    expect((await row()).question).toBe("Which paint?");
    expect((await handle(gateway, first!, false)).status).toBe(200);
    expect((await row()).question).toBe("Which gate?");
    // An answer that the Lead saves: the next one shows, and then none.
    await task(gateway, project, { action: "update", task: gate.id, status: "done" });
    expect(await row()).toMatchObject({ question: "Which paint?", tasks: { done: 2, total: 3 } });
    await task(gateway, project, { action: "update", task: paint.id, status: "in_progress" });
    expect(await row()).not.toHaveProperty("question");
    expect((await loops(gateway)).map(({ text }) => text)).toEqual(["How hot?"]);

    // A failed read of the questions takes away the question only.
    await task(gateway, project, { action: "update", task: paint.id, status: "needs_you", question: "Which paint?" });
    const questions = path.join(gateway.home, "agent-questions.json");
    const saved = await fs.readFile(questions, "utf8");
    await fs.writeFile(questions, "not json");
    expect(await row()).toMatchObject({ tasks: { done: 2, total: 3 } });
    expect(await row()).not.toHaveProperty("question");
    await fs.writeFile(questions, saved);

    // A broken task list takes away the question and the numbers of its project only.
    await fs.writeFile(path.join(gateway.home, "extensions", "projects", project.id, "tasks.json"), "not json");
    expect(await row()).not.toHaveProperty("question");
    expect(await row()).not.toHaveProperty("tasks");
    expect(await sidebarRow(gateway, other)).toMatchObject({ question: "How hot?", tasks: { done: 0, total: 1 } });
  } finally {
    await gateway.close();
  }
}, 90_000);

/** A fake worker CLI that reports progress all the time, until the file `release-<name>` is there. */
async function busyWorker(gateway: Gateway) {
  await fs.writeFile(path.join(gateway.home, "codex"), `#!/bin/sh
name=$(printf '%s' "$*" | grep -o 'worker-[a-z]*' | head -1)
step=0
while [ ! -f "${gateway.home}/release-$name" ]; do
  ${loopGuard(gateway.home)}
  step=$((step + 1))
  echo "{\\"type\\":\\"item.completed\\",\\"item\\":{\\"type\\":\\"agent_message\\",\\"text\\":\\"Step $step.\\"}}"
  sleep 0.2
done
`, { mode: 0o755 });
  vi.stubEnv("PATH", gateway.home + path.delimiter + (process.env.PATH ?? ""));
}

async function watch(gateway: Gateway, user: User) {
  const socket = await gateway.socket(user);
  socket.send({ type: "subscribeStatus" });
  await socket.flush();
  return {
    signals: () => socket.events.filter((event) => event.type === "agent_activity").length,
    reports: () => socket.events.filter((event) => event.type === "subagent_changed" && event.status === "running").length,
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 700));

it("counts the running workers of a project, and signals only its owner at each start and end", async () => {
  const gateway = await startGateway({ multiUser: true, dropReports: true });
  try {
    await setRole(gateway, "alice", "admin");
    await setRole(gateway, "bob", "admin");
    await busyWorker(gateway);
    const project = await newProject(gateway, "Orchard", "alice");
    await task(gateway, project, { action: "add", title: "Gate", status: "needs_you", question: "Which gate?" }, "alice");
    const row = () => sidebarRow(gateway, project, "alice");
    const workers = (count: number) => vi.waitFor(async () => expect((await row()).workers).toBe(count), { timeout: 15_000, interval: 200 });
    const one = await startWorker(gateway, project, "worker-one", "alice");
    await workers(1);
    const two = await startWorker(gateway, project, "worker-two", "alice");
    await workers(2);

    const alice = await watch(gateway, "alice");
    const bob = await watch(gateway, "bob");
    await settle();
    // Progress reports go on, and give no signal.
    const [signals, reports] = [alice.signals(), alice.reports()];
    await vi.waitFor(() => expect(alice.reports()).toBeGreaterThan(reports + 2), { timeout: 15_000 });
    expect(alice.signals()).toBe(signals);

    const next = async (act: () => Promise<unknown>, count: number) => {
      await settle();
      const before = alice.signals();
      await act();
      await vi.waitFor(() => expect(alice.signals()).toBeGreaterThan(before), { timeout: 15_000 });
      await workers(count);
    };
    const post = async (url: string, body: object = {}) =>
      expect((await gateway.request("alice", url, json(body))).ok).toBe(true);
    await next(() => touch(gateway, "release-worker-one"), 1);
    await next(() => post(`/api/agents/pilot/subagents/${two}/interrupt`), 0);
    // A resumed run and a new run start with no run of the Lead, so each signal comes from the start itself.
    await fs.rm(path.join(gateway.home, "release-worker-one"));
    await next(() => post(`/api/subagents/${one}/resume`, { prompt: "worker-one" }), 1);
    await next(() => post("/api/subagents", { cli: "codex", cwd: gateway.home, prompt: "worker-new", label: "worker-new", agentId: "pilot" }), 1);

    expect(bob.signals()).toBe(0);
    expect(await sidebarRow(gateway, project, "bob")).toBeUndefined();
    const theirs = await (await gateway.request("bob", "/api/me/sidebar-extensions")).text();
    expect(theirs).not.toContain("Which gate?");

    // The new run is in no thread, so the number is of the resumed one only.
    await touch(gateway, "release-worker-new");
    await touch(gateway, "release-worker-one");
    await workers(0);
    // This restart stays in one process. The live test checks a running worker over a real restart.
    await gateway.restart();
    expect(await row()).toMatchObject({ workers: 0, tasks: { done: 0, total: 1 }, question: "Which gate?" });
  } finally {
    await gateway.close();
  }
}, 120_000);

const bedBlock = '```openui-lang\nroot = Compare([{name: "Raised bed"}], [{point: "Drainage", values: ["good: fast"]}])\n```';
const bedText = "**Raised bed**\n- Drainage: ✓ fast";

it("saves a task field that holds a block as text, and another field as it is", async () => {
  const gateway = await startGateway();
  try {
    const project = await newProject(gateway);
    const added = await task(gateway, project, {
      action: "add", title: "Bed\n" + bedBlock, status: "needs_you", question: "Which\nbed?\n\n" + bedBlock, note: "Notes.\n\n" + bedBlock,
    });
    expect(added).toMatchObject({ title: "Bed", question: "Which bed?", note: "Notes.\n\n" + bedText });
    const [item] = await loops(gateway);
    expect(item!.text).toBe("Which bed?");
    const exchange = await (await gateway.request("local", "/api/me/open-loops/exchange?id=" + item!.id)).text();
    expect(exchange).toContain("Raised bed");
    expect(exchange).not.toContain("openui");
    // A block alone gives its text on one line. A field without a block keeps its line breaks.
    const other = await task(gateway, project, { action: "add", title: bedBlock, note: "One.\nTwo." });
    expect(other).toMatchObject({ title: "**Raised bed** - Drainage: ✓ fast", note: "One.\nTwo." });
  } finally {
    await gateway.close();
  }
}, 90_000);
