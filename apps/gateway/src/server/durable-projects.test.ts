import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { ChatSearchResult, Extension } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { fixtureThreadOwner, waitForFileLoop } from "../test-utils/durable-gateway.js";
import { call, request, sendId, startGateway, type Gateway, type User } from "../test-utils/projects-gateway.js";

// ALG-1266: the main seam of the issue's "Testing Decisions" (Pom: "The spec is accepted as written").
const exists = (file: string) => fs.stat(file).then(() => true, () => false);

it("creates a project from Main, and its thread has the rules, also after a restart", async () => {
  const gateway = await startGateway();
  try {
    const folder = path.join(gateway.home, "orchard");
    const created = await call(gateway, "project_create", { title: "Orchard", folder, goal: "Grow periwinkles." });
    expect(created.isError, created.text).toBe(false);
    const project = created.json();
    expect(project).toMatchObject({ leadAgentId: "project-lead", projectDir: await fs.realpath(folder), status: "active" });
    expect(project.link).toBe(`/chat/project-lead?thread=${project.threadId}`);
    expect(await fs.readdir(folder)).toEqual([]);
    expect(gateway.callCount()).toBe(2);

    // The scripted model calls tools directly, without tool_search.
    await gateway.restart(undefined, async () => {
      await fs.appendFile(path.join(gateway.home, "agents", "project-lead", "agent.yaml"), "toolDeferral: { enabled: false }\n");
      (await import("../config/index.js")).reloadConfig();
    });
    const lead = async (tool: string, args: object) => {
      const sessionId = "thread:" + project.threadId;
      const id = sendId("lead");
      gateway.script({ tool, id, args: args as Record<string, string> }, "Done.");
      expect((await gateway.request("local", "/api/agents/project-lead/messages", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Go.", sessionId, clientSendId: id }),
      })).status).toBe(202);
      await vi.waitFor(() => expect(gateway.requests.at(-1)?.messages).toContainEqual(expect.objectContaining({ role: "toolResult", toolCallId: id })), { timeout: 10_000 });
      return JSON.stringify(gateway.requests.at(-1));
    };
    for (const text of ["Keep PRs under 200 lines.", "Keep PRs under 200 lines."]) {
      await lead("project_memory", { action: "add_rule", text });
    }
    const rules = await fs.readFile(path.join(gateway.home, "extensions", "projects", project.id, "preferences.md"), "utf8");
    expect(rules).toBe("Keep PRs under 200 lines.\n");

    await gateway.restart();
    // The first request after the restart, before any worker brief: the system prompt has the rule.
    const first = gateway.callCount();
    await lead("project_get", {});
    expect(gateway.prompt(first)).toContain("- Keep PRs under 200 lines.");
    await fs.writeFile(path.join(gateway.home, "codex"), `#!/bin/sh
printf '%s\\n' "$PWD" "$@" >> "${gateway.home}/briefs.txt"
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Six periwinkles."}}'
`, { mode: 0o755 });
    vi.stubEnv("PATH", gateway.home + path.delimiter + (process.env.PATH ?? ""));
    const request = await lead("subagent", { action: "start", profile: "Counter", label: "Count", prompt: "Count. Rule: Keep PRs under 200 lines.", cwd: folder, mode: "async" });
    expect(request).toContain("Keep PRs under 200 lines.");
    expect(request).toContain("Grow periwinkles.");
    expect(request).toContain(folder);
    await vi.waitFor(async () => expect(await fs.readFile(path.join(gateway.home, "briefs.txt"), "utf8")).toContain("Keep PRs under 200 lines."));
    expect((await fs.readFile(path.join(gateway.home, "briefs.txt"), "utf8")).split("\n")[0]).toBe(await fs.realpath(folder));
    await vi.waitFor(async () => expect(JSON.stringify(await (await gateway.request("local", `/api/agents/project-lead/feed?thread=${project.threadId}`)).json()))
      .toContain("Six periwinkles."), { timeout: 10_000 });
    expect(await fs.readdir(folder)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps Main of the lead free of project text, and lists and archives from Main", async () => {
  const gateway = await startGateway({ additionalAgents: [{ id: "grug", model: { provider: "faux", model: "fixture" } }] });
  try {
    const project = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot", goal: "Fire the periwinkle pots." })).json();
    const thread = "thread:" + project.threadId;
    await request(gateway, thread);
    expect(gateway.prompt(-1)).toContain("Fire the periwinkle pots.");
    await request(gateway);
    expect(gateway.prompt(-1)).not.toContain("<project>");
    const main = async () => (await gateway.waitForIdle("local")).items.filter((item) => item.role === "event");

    expect((await call(gateway, "project_list", {})).text).toContain(project.id);
    expect((await call(gateway, "project_get", { project: project.id })).text).toContain("Fire the periwinkle pots.");
    expect((await call(gateway, "project_archive", { project: project.id })).json().status).toBe("archived");
    expect((await call(gateway, "project_list", {})).text).not.toContain(project.id);
    expect((await call(gateway, "project_list", { includeArchived: true })).text).toContain(project.id);
    await request(gateway, thread);
    expect(gateway.prompt(-1)).toContain("Fire the periwinkle pots.");
    await request(gateway);
    expect(gateway.prompt(-1)).not.toContain("<project>");
    expect(await main()).toEqual([]);
    expect(await exists(path.join(gateway.home, "extensions", "projects", project.id, "notes.md"))).toBe(true);
    expect((await call(gateway, "project_archive", { project: project.id, archived: false })).json().status).toBe("active");
    expect((await call(gateway, "project_list", {})).text).toContain(project.id);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses another machine, a sandboxed lead and a lead without Projects before it creates anything", async () => {
  const gateway = await startGateway({ additionalAgents: [
    { id: "boxed", model: { provider: "faux", model: "fixture" }, extraYaml: "sandbox: { enabled: true }" },
    { id: "quiet", model: { provider: "faux", model: "fixture" }, extraYaml: "extensions: { projects: { enabled: false } }" },
  ] });
  try {
    const folder = path.join(gateway.home, "refused");
    for (const [args, error] of [
      [{ machine: "other" }, "is not supported"],
      [{ lead: "boxed" }, "sandbox.durable"],
      [{ lead: "quiet" }, "Projects turned off"],
      [{ lead: "nobody" }, "You cannot use the agent"],
    ] as const) {
      const result = await call(gateway, "project_create", { title: "Orchard", folder, ...args });
      expect(result).toMatchObject({ isError: true, text: expect.stringContaining(error) });
    }
    expect(await exists(folder)).toBe(false);
    expect(await exists(path.join(gateway.home, "extensions", "projects", "registry.json"))).toBe(false);
    expect(gateway.threads).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("lets only admins use Projects, and hides a project from another admin", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    for (const user of ["alice", "bob"] as const) {
      const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
      getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run("admin", gateway.accountId(user));
    }
    await gateway.setDurableMode("carol", true);
    await request(gateway, undefined, "carol");
    expect(gateway.offeredTools(-1)).toContain("read");
    expect(gateway.offeredTools(-1).filter((name) => name.startsWith("project_"))).toEqual([]);

    const project = (await call(gateway, "project_create", { title: "Orchard", lead: "pilot" }, { user: "alice" })).json();
    expect((await call(gateway, "project_list", { includeArchived: true }, { user: "bob" })).text).not.toContain(project.id);
    for (const [tool, args] of [["project_get", {}], ["project_archive", {}]] as const) {
      const result = await call(gateway, tool, { project: project.id, ...args }, { user: "bob" });
      expect(result).toMatchObject({ isError: true, text: expect.stringContaining("Project not found") });
    }
    expect((await call(gateway, "project_get", { project: project.id }, { user: "alice" })).isError).toBe(false);

    // project_memory has no project input: bob cannot reach alice's thread, and his own thread writes only his project.
    const sessionId = "thread:" + project.threadId;
    expect((await gateway.send("bob", "Go.", { sessionId, clientSendId: "bob-intrudes" })).status).toBe(404);
    const own = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" }, { user: "bob" })).json();
    await call(gateway, "project_memory", { action: "set_notes", text: "Bob was here." }, { user: "bob", sessionId: "thread:" + own.threadId });
    const notes = (id: string) => fs.readFile(path.join(gateway.home, "extensions", "projects", id, "notes.md"), "utf8");
    expect(await notes(own.id)).toBe("Bob was here.");
    expect(await notes(project.id)).toBe("");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses another machine before it reads the registry, and a project thread with a broken registry", async () => {
  const gateway = await startGateway();
  try {
    const project = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" })).json();
    await fs.writeFile(path.join(gateway.home, "extensions", "projects", "registry.json"), "not json");
    const result = await call(gateway, "project_create", { title: "Orchard", machine: "other" });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining('Machine "other" is not supported') });
    const refused = await gateway.send("local", "Go.", { sessionId: "thread:" + project.threadId, clientSendId: "broken" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "Projects cannot read its project list. Ask an admin for help." });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives a lead that turns Projects off no project text and no project tool", async () => {
  const gateway = await startGateway();
  try {
    const project = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot", goal: "Fire the periwinkle pots." })).json();
    const sessionId = "thread:" + project.threadId;
    expect(await request(gateway, sessionId)).toContain("Fire the periwinkle pots.");
    await fs.appendFile(path.join(gateway.home, "agents", "pilot", "agent.yaml"), "extensions: { projects: { enabled: false } }\n");
    (await import("../config/index.js")).reloadConfig();
    await request(gateway, sessionId);
    expect(gateway.prompt(-1)).not.toContain("<project>");
    const result = await call(gateway, "project_memory", { action: "set_notes", text: "Changed." }, { sessionId });
    expect(result.isError).toBe(true);
    expect(await fs.readFile(path.join(gateway.home, "extensions", "projects", project.id, "notes.md"), "utf8")).toBe("Goal: Fire the periwinkle pots.\n");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives a subagent with inherited tools no project tool", async () => {
  const offered: string[][] = [];
  const provider = createServer(async (incoming, response) => {
    let body = "";
    for await (const chunk of incoming) body += chunk;
    offered.push((JSON.parse(body) as { tools: { function: { name: string } }[] }).tools.map((tool) => tool.function.name));
    response.writeHead(200, { "Content-Type": "text/event-stream" }).end([
      'data: {"id":"fixture","choices":[{"index":0,"delta":{"content":"Survey finished."},"finish_reason":null}]}',
      'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
      "data: [DONE]\n\n",
    ].join("\n\n"));
  }).listen(0, "127.0.0.1");
  await once(provider, "listening");
  const gateway = await startGateway();
  try {
    await fs.writeFile(path.join(gateway.home, "models.json"), JSON.stringify({ providers: { orchard: {
      api: "openai-completions", baseUrl: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
      apiKey: "fixture-model-key", models: [{ id: "small" }],
    } } }));
    const result = await call(gateway, "subagent", { action: "start", profile: "Researcher", label: "Survey", prompt: "Survey.", inheritTools: true });
    expect(result.text).toContain("Survey finished.");
    // The caller has the project tools. Its subagent has none of them.
    expect(gateway.offeredTools(-2)).toContain("project_create");
    expect(offered[0]).toContain("read");
    expect(offered[0]!.filter((name) => name.startsWith("project_"))).toEqual([]);
  } finally {
    await gateway.close();
    provider.close();
  }
}, 60_000);

it("refuses a goal that the notes cannot hold before it creates a folder or a thread", async () => {
  const gateway = await startGateway();
  try {
    const folder = path.join(gateway.home, "long");
    // 7,995 characters fit the limit of 8,000, the notes with "Goal: " do not.
    const result = await call(gateway, "project_create", { title: "Long", folder, lead: "pilot", goal: "a".repeat(7995) });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("8000") });
    expect(await exists(folder)).toBe(false);
    expect(gateway.threads).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("does not bring a deleted Project Lead back, and says so on a create without a lead", async () => {
  const gateway = await startGateway();
  try {
    expect((await call(gateway, "project_create", { title: "Orchard" })).isError).toBe(false);
    expect((await gateway.request("local", "/api/agents/project-lead", { method: "DELETE" })).status).toBe(200);
    await gateway.restart();
    const result = await call(gateway, "project_create", { title: "Kiln" });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("Project Lead was deleted") });
    const { loadConfig } = await import("../config/index.js");
    expect(loadConfig().agents.map((agent) => agent.id)).toEqual(["pilot"]);
  } finally {
    await gateway.close();
  }
}, 60_000);

// ALG-1267: the main seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
type Item = {
  id: string; title: string; key: string; thread: { agentId: string; id: string; role?: string };
  lastMessage?: string; activityAt?: number; unread?: boolean; working?: boolean; reply?: { startedAt: number; finishedAt: number };
};

/** The project items of one person, as the sidebar reads them. */
async function sidebar(gateway: Gateway, user: User = "local") {
  const body = await (await gateway.request(user, "/api/me/sidebar-extensions")).json() as { extensions: { id: string; types: unknown[]; items: Item[] }[] };
  const answer = body.extensions.find((extension) => extension.id === "projects")!;
  // The Projects entry has its own test.
  return { ...answer, items: answer.items.filter(({ id }) => id !== "all") };
}

const json = (body: unknown, method = "POST"): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

it("gives each active project as one sidebar item with its thread, and the gateway fills in the rest", async () => {
  const gateway = await startGateway();
  try {
    const project = (await call(gateway, "project_create", { title: "Orchard" })).json();
    const created = await sidebar(gateway);
    expect(created.types).toContainEqual({ id: "project", name: "Project", icon: "square-kanban" });
    expect(created.items).toEqual([{
      type: "project", id: project.id, title: "Orchard", key: "ext//projects/project/" + project.id,
      thread: {
        agentId: "project-lead", id: project.threadId, role: "Lead",
        panel: { name: "Board", icon: "square-kanban", path: "/x/projects/board/" + project.id },
      },
      canRename: true, actions: [expect.objectContaining({ id: "archive", name: "Archive" })],
      activityAt: expect.any(Number), unread: false, working: false, tasks: { done: 0, total: 0 }, workers: 0,
    }]);

    gateway.script("I'll tell you when the first PR is up.");
    const before = Date.now();
    expect((await gateway.request("local", "/api/agents/project-lead/messages",
      json({ message: "Start.", sessionId: "thread:" + project.threadId, clientSendId: "start" }))).status).toBe(202);
    await vi.waitFor(async () => expect((await sidebar(gateway)).items[0]).toMatchObject({
      lastMessage: "Lead: I'll tell you when the first PR is up.", unread: true, working: false,
    }), { timeout: 10_000 });
    const item = (await sidebar(gateway)).items[0]!;
    expect(item.activityAt).toBeGreaterThanOrEqual(before);
    expect(item.reply!.startedAt).toBeGreaterThanOrEqual(before);
    expect(item.reply!.finishedAt).toBeGreaterThanOrEqual(item.reply!.startedAt);

    const activity = await (await gateway.request("local", "/api/me/agent-activity")).json();
    expect(activity.threads).toEqual([]);
    expect(JSON.stringify(await (await gateway.request("local", "/api/agents/project-lead/threads")).json())).not.toContain(project.threadId);

    expect((await gateway.request("local", "/api/me/agent-read",
      json({ agentId: "project-lead", thread: project.threadId, seenAt: item.reply!.finishedAt }, "PUT"))).status).toBe(200);
    expect((await sidebar(gateway)).items[0]!.unread).toBe(false);

    // Another lead has no role, so the name of the agent comes first. The message of the person starts with "You: ".
    const kiln = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" })).json();
    const own = async () => (await sidebar(gateway)).items.find((other) => other.id === kiln.id)!;
    expect((await own()).thread).toEqual({ agentId: "pilot", id: kiln.threadId, panel: expect.anything() });
    await request(gateway, "thread:" + kiln.threadId);
    expect((await own()).lastMessage).toBe("pilot: Noted.");
  } finally {
    await gateway.close();
  }
}, 60_000);

/** A CLI worker that runs until `release` exists. */
async function slowWorker(gateway: Gateway) {
  await fs.writeFile(path.join(gateway.home, "codex"), `#!/bin/sh
${waitForFileLoop(`${gateway.home}/release`, gateway.home)}
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Six periwinkles."}}'
`, { mode: 0o755 });
  vi.stubEnv("PATH", gateway.home + path.delimiter + (process.env.PATH ?? ""));
}

/** The Lead starts a worker and answers, so only the worker still runs. */
async function startWorker(gateway: Gateway, threadId: string) {
  const id = sendId("worker");
  gateway.script({ tool: "subagent", id, args: { action: "start", profile: "Counter", label: id, prompt: "Count.", cwd: gateway.home, mode: "async" } }, "Started.");
  expect((await gateway.request("local", "/api/agents/pilot/messages",
    json({ message: "Go.", sessionId: "thread:" + threadId, clientSendId: id }))).status).toBe(202);
  await vi.waitFor(async () => expect((await sidebar(gateway)).items[0]!.lastMessage).toBe("pilot: Started."), { timeout: 10_000 });
  const result = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === id);
  if (result?.role !== "toolResult" || result.content[0]?.type !== "text") throw new Error("Missing worker result");
  return (JSON.parse(result.content[0].text) as { runId: string }).runId;
}

it("shows work while only a worker runs, and signals the owner when the worker ends or is stopped", async () => {
  const gateway = await startGateway({ dropReports: true });
  try {
    await slowWorker(gateway);
    const project = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" })).json();
    const socket = await gateway.socket("local");
    socket.send({ type: "subscribeStatus" });
    await socket.flush();
    const signals = () => socket.events.filter((event) => event.type === "agent_activity").length;
    // Until the reply starts, the row shows the message of the person.
    let answer!: () => void;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    gateway.script(async () => { await held; return "Counted."; });
    expect((await gateway.request("local", "/api/agents/pilot/messages",
      json({ message: "Count them.", sessionId: "thread:" + project.threadId, clientSendId: "held" }))).status).toBe(202);
    try {
      await vi.waitFor(async () => expect((await sidebar(gateway)).items[0]).toMatchObject({ lastMessage: "You: Count them.", working: true }), { timeout: 10_000 });
    } finally {
      answer();
    }
    await gateway.waitForIdle("local", "thread:" + project.threadId);
    for (const end of ["stop", "finish"] as const) {
      const runId = await startWorker(gateway, project.threadId);
      expect((await sidebar(gateway)).items[0]).toMatchObject({ working: true, unread: true });
      // The sidebar shows the reply, so the signals of the run of the Lead are sent. A short wait lets them arrive.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const before = signals();
      if (end === "stop") {
        expect((await gateway.request("local", `/api/agents/pilot/subagents/${runId}/interrupt`, { method: "POST" })).status).toBe(200);
      } else {
        await fs.writeFile(path.join(gateway.home, "release"), "");
      }
      await vi.waitFor(() => expect(signals()).toBeGreaterThan(before), { timeout: 10_000 });
      await vi.waitFor(async () => expect((await sidebar(gateway)).items[0]!.working).toBe(false), { timeout: 10_000 });
    }
  } finally {
    await gateway.close();
  }
}, 60_000);

it("renames, pins, groups and archives a project from the sidebar, and keeps that over a restart", async () => {
  const gateway = await startGateway();
  const act = (body: object) => gateway.request("local", "/api/me/sidebar-extensions/action", json({ extension: "projects", type: "project", ...body }));
  const arrangement = async () => (await gateway.request("local", "/api/me/sidebar-arrangement")).json() as Promise<{ items: string[]; pinned: string[]; groups: { items: string[] }[] }>;
  const titles = async () => (await sidebar(gateway)).items.map(({ title }) => title);
  try {
    const socket = await gateway.socket("local");
    socket.send({ type: "subscribeStatus" });
    await socket.flush();
    const changes = () => socket.events.filter((event) => event.type === "sidebar_changed").length;
    const changed = async (before: number) => vi.waitFor(() => expect(changes()).toBeGreaterThan(before), { timeout: 5_000 });

    const kiln = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" })).json();
    await changed(0);
    await sidebar(gateway);
    // The saved order of the person, before the second project.
    await arrangement();
    const orchard = (await call(gateway, "project_create", { title: "Orchard", lead: "pilot", folder: path.join(gateway.home, "orchard") })).json();
    await sidebar(gateway);
    const keys = { kiln: "ext//projects/project/" + kiln.id, orchard: "ext//projects/project/" + orchard.id };
    // The new project is at the top.
    expect((await arrangement()).items[0]).toBe(keys.orchard);

    const count = changes();
    expect((await act({ id: orchard.id, rename: "a".repeat(121) })).status).toBe(502);
    expect(await (await act({ id: orchard.id, rename: "a".repeat(121) })).json()).toEqual({ error: "A project name can have at most 120 characters." });
    expect((await act({ id: orchard.id, rename: "Pear trees" })).status).toBe(200);
    await changed(count);
    expect(await titles()).toEqual(["Kiln", "Pear trees"]);
    const thread = "thread:" + orchard.threadId;
    await request(gateway, thread);
    expect(gateway.prompt(-1)).toContain('the project "Pear trees"');
    // A reopen of an open thread changes nothing and returns its description.
    const threadTitle = async () => JSON.stringify(await (await gateway.request("local", `/api/agents/pilot/threads/${orchard.threadId}/reopen`, { method: "POST" })).json());
    expect(await threadTitle()).toContain('"title":"Pear trees"');

    const current = await arrangement();
    const saved = {
      items: ["group/trees", ...current.items.filter((key) => key !== keys.orchard)],
      pinned: [keys.kiln], groups: [{ id: "trees", name: "Trees", items: [keys.orchard] }],
    };
    expect((await gateway.request("local", "/api/me/sidebar-arrangement", json(saved, "PUT"))).status).toBe(200);

    await gateway.restart();
    expect(await titles()).toEqual(["Kiln", "Pear trees"]);
    expect(await arrangement()).toMatchObject({ pinned: [keys.kiln], groups: [{ items: [keys.orchard] }] });

    const again = await gateway.socket("local");
    again.send({ type: "subscribeStatus" });
    await again.flush();
    const main = async () => (await gateway.waitForIdle("local")).items.filter((item) => item.role === "event");
    expect((await act({ id: orchard.id, action: "archive" })).status).toBe(200);
    await vi.waitFor(() => expect(again.events.map(({ type }) => type)).toContain("sidebar_changed"));
    expect(await titles()).toEqual(["Kiln"]);
    expect(await exists(path.join(gateway.home, "extensions", "projects", orchard.id, "notes.md"))).toBe(true);
    expect(await main()).toEqual([]);
    expect(await request(gateway, thread)).toContain("Status?");
    // A read of the order while the item is gone must not drop its place.
    await arrangement();

    await gateway.restart();
    expect(await titles()).toEqual(["Kiln"]);
    const last = await gateway.socket("local");
    last.send({ type: "subscribeStatus" });
    await last.flush();
    expect((await call(gateway, "project_archive", { project: orchard.id, archived: false })).isError).toBe(false);
    await vi.waitFor(() => expect(last.events.map(({ type }) => type)).toContain("sidebar_changed"));
    expect(await titles()).toEqual(["Kiln", "Pear trees"]);
    expect((await arrangement()).groups).toMatchObject([{ items: [keys.orchard] }]);
  } finally {
    await gateway.close();
  }
}, 90_000);

// ALG-1294: the Projects entry. Seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
it("gives the Projects entry to each person who can use Projects, also without a project, and to no other", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run("admin", gateway.accountId("alice"));
    await gateway.setDurableMode("carol", true);
    const entries = async (user: User) => {
      const body = await (await gateway.request(user, "/api/me/sidebar-extensions")).json() as { extensions: { id: string; types: unknown[]; items: unknown[] }[] };
      return body.extensions.find((extension) => extension.id === "projects")!;
    };
    const alice = await entries("alice");
    expect(alice.types).toContainEqual({ id: "list", name: "Project list", icon: "folder-kanban" });
    expect(alice.items).toEqual([{ type: "list", id: "all", key: "ext//projects/list/all", title: "Projects", list: "project" }]);
    expect((await entries("carol")).items).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives no other person the sidebar item of a project, and a member gets none", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    const role = (user: User, value: string) =>
      getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run(value, gateway.accountId(user));
    role("alice", "admin");
    role("bob", "admin");
    await gateway.setDurableMode("carol", true);
    const project = (await call(gateway, "project_create", { title: "Orchard", lead: "pilot" }, { user: "alice" })).json();
    expect((await sidebar(gateway, "alice")).items.map(({ id }) => id)).toEqual([project.id]);
    expect((await sidebar(gateway, "bob")).items).toEqual([]);
    expect((await sidebar(gateway, "carol")).items).toEqual([]);
    const act = (user: User, body: object) => gateway.request(user, "/api/me/sidebar-extensions/action",
      json({ extension: "projects", type: "project", id: project.id, ...body }));
    for (const body of [{ rename: "Stolen" }, { action: "archive" }]) {
      expect((await act("bob", body)).status).toBe(404);
      expect((await act("carol", body)).status).toBe(404);
    }
    expect((await sidebar(gateway, "alice")).items[0]).toMatchObject({ title: "Orchard" });
    // An admin who loses the role loses the items and the actions.
    role("alice", "user");
    expect((await sidebar(gateway, "alice")).items).toEqual([]);
    expect((await act("alice", { action: "archive" })).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 60_000);

// No test can show that a model follows the line. This one shows that the model gets it.
it("tells the lead in the thread of a project to tell its workers not to push", async () => {
  const gateway = await startGateway();
  try {
    const project = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" })).json();
    await request(gateway, "thread:" + project.threadId);
    expect(gateway.prompt(-1)).toContain("Tell each worker in its brief not to push unless the person asked for it.");
  } finally {
    await gateway.close();
  }
}, 60_000);

// ALG-1279: the main seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
const REFUSAL = "You cannot use Projects now. Ask an admin for access.";

async function setRole(gateway: Gateway, user: User, role: "admin" | "user") {
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run(role, gateway.accountId(user));
}

/** A team gateway where alice, an admin, has a project that the member agent "pilot" leads. */
async function adminProject(gateway: Gateway) {
  await setRole(gateway, "alice", "admin");
  const project = (await call(gateway, "project_create", { title: "Orchard", lead: "pilot" }, { user: "alice" })).json();
  return { ...project, sessionId: "thread:" + project.threadId };
}

const threadFeed = async (gateway: Gateway, user: User, threadId: string) => {
  const response = await gateway.request(user, "/api/agents/pilot/feed?thread=" + threadId);
  expect(response.status).toBe(200);
  return JSON.stringify(await response.json());
};

it("refuses an answer after the owner loses the right, and saves no message and no record", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    gateway.script("```openui-lang\nroot = Card([])\n```");
    expect((await gateway.send("alice", "Show the trees.", { sessionId, clientSendId: "blocks" })).status).toBe(202);
    const before = await threadFeed(gateway, "alice", threadId);
    const reply = (JSON.parse(before) as { items: { id: string; role: string }[] }).items.reverse().find((item) => item.role === "assistant")!.id;
    await setRole(gateway, "alice", "user");
    const refused = await gateway.request("alice", "/api/agents/pilot/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "I pick quinces.", sessionId, clientSendId: "answer", answer: { to: { message: reply }, values: { tree: "quince" } } }),
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: REFUSAL });
    expect(await threadFeed(gateway, "alice", threadId)).toBe(before);
    // With the right again, the same answer counts in the project chat.
    await setRole(gateway, "alice", "admin");
    gateway.script("Noted.");
    const taken = await gateway.request("alice", "/api/agents/pilot/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "I pick quinces.", sessionId, clientSendId: "answer-again", answer: { to: { message: reply }, values: { tree: "quince" } } }),
    });
    expect(taken.status).toBe(202);
    expect(await taken.json()).toMatchObject({ answered: { values: { tree: "quince" } } });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses a send after the owner loses the right, keeps the thread readable and works again after", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    await request(gateway, sessionId, "alice");
    await setRole(gateway, "alice", "user");
    const calls = gateway.callCount();
    const refused = await gateway.send("alice", "Plant the quinces.", { sessionId, clientSendId: "refused" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: REFUSAL });
    expect(await threadFeed(gateway, "alice", threadId)).toContain("Noted.");
    expect(await threadFeed(gateway, "alice", threadId)).not.toContain("quinces");
    expect(gateway.callCount()).toBe(calls);

    await setRole(gateway, "alice", "admin");
    expect(await request(gateway, sessionId, "alice")).not.toContain("quinces");
  } finally {
    await gateway.close();
  }
}, 60_000);

const exists403 = (response: Response) => expect(response.status).toBe(403);

it("stops a running lead: no later tool call, no later model request, and no send", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    const file = path.join(gateway.home, "quince.txt");
    const calls = gateway.callCount();
    // The role goes while the model answers. Its answer is a tool call.
    gateway.script(async () => {
      await setRole(gateway, "alice", "user");
      exists403(await gateway.postMessage("alice", "Plant the quinces.", { sessionId, clientSendId: "live" }));
      return { tool: "write", args: { path: file, content: "quinces" } };
    }, "A model request after the role change.");
    expect((await gateway.send("alice", "Go.", { sessionId, clientSendId: "go" })).status).toBe(202);
    const feed = await threadFeed(gateway, "alice", threadId);
    expect(await exists(file)).toBe(false);
    expect(gateway.callCount()).toBe(calls + 1);
    expect(feed).not.toContain("quinces.");
    expect(feed).not.toContain("A model request after the role change.");

    await setRole(gateway, "alice", "admin");
    gateway.script({ tool: "write", args: { path: file, content: "quinces" } }, "Planted.");
    expect((await gateway.send("alice", "Again.", { sessionId, clientSendId: "again" })).status).toBe(202);
    expect(await fs.readFile(file, "utf8")).toBe("quinces");
  } finally {
    await gateway.close();
  }
}, 60_000);

/** Starts a run in the thread and holds it in its model request until `finish` is called. */
async function heldRun(gateway: Gateway, sessionId: string, answer: string) {
  let finish!: () => void;
  const released = new Promise<void>((resolve) => { finish = resolve; });
  let started!: () => void;
  const running = new Promise<void>((resolve) => { started = resolve; });
  gateway.script(async (_model, signal) => {
    signal?.addEventListener("abort", () => finish());
    started();
    await released;
    return answer;
  });
  expect((await gateway.postMessage("alice", "Go.", { sessionId, clientSendId: sendId("held") })).status).toBe(202);
  await running;
  return finish;
}

it("stops a run with a message in the queue from before the change, and the message starts no run", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { sessionId } = await adminProject(gateway);
    const finish = await heldRun(gateway, sessionId, "Too late.");
    expect((await gateway.postMessage("alice", "Plant the quinces.", { sessionId, clientSendId: "queued" })).status).toBe(202);
    const calls = gateway.callCount();
    await setRole(gateway, "alice", "user");

    const stopped = await gateway.postMessage("alice", "/stop", { sessionId });
    expect(await stopped.json()).toEqual({ status: "stopped" });
    expect(stopped.status).toBe(200);
    finish();
    await gateway.waitForIdle("alice", sessionId);
    expect(gateway.callCount()).toBe(calls);
    // The message stays in the queue: the model reads it when the right is back.
    await setRole(gateway, "alice", "admin");
    expect(await request(gateway, sessionId, "alice")).toContain("Plant the quinces.");
  } finally {
    await gateway.close();
  }
}, 60_000);

/** Everything that Main of the person holds. */
const mainFeed = async (gateway: Gateway, user: User) => JSON.stringify((await gateway.waitForIdle(user)).items);

it("refuses a late worker report and a late extension input: no run, nothing in Main", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    const go = path.join(gateway.home, "go");
    await fs.writeFile(path.join(gateway.home, "codex"), `#!/bin/sh
${waitForFileLoop(go, gateway.home)}
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Six periwinkles."}}'
`, { mode: 0o755 });
    vi.stubEnv("PATH", gateway.home + path.delimiter + (process.env.PATH ?? ""));
    const started = await call(gateway, "subagent", { action: "start", profile: "Counter", label: "Count", prompt: "Count.", mode: "async" }, { user: "alice", sessionId });
    expect(started.isError, started.text).toBe(false);
    const calls = gateway.callCount();
    await setRole(gateway, "alice", "user");

    await fs.writeFile(go, "");
    await vi.waitFor(() => expect(gateway.reports).toHaveLength(1), { timeout: 10_000 });
    await expect(gateway.reports[0]).rejects.toThrow(REFUSAL);
    await expect(gateway.contexts[0]!.submitExtensionInput!({
      agentId: "pilot", owner: gateway.accountId("alice"), label: "Orchard", target: { threadId }, requestId: "late", text: "Pears are ripe.",
    })).rejects.toThrow(REFUSAL);
    expect(gateway.callCount()).toBe(calls);
    expect(await mainFeed(gateway, "alice")).not.toMatch(/periwinkles|Pears are ripe/);
    expect(await threadFeed(gateway, "alice", threadId)).not.toMatch(/periwinkles|Pears are ripe/);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a late report of an asked agent for the next gateway start, and sends it nowhere else", async () => {
  const gateway = await startGateway({ multiUser: true, additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }] });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    let answer!: () => void;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    // The two agents share one scripted model: each answer depends on its request.
    const reply = async (_model: string, _signal: AbortSignal | undefined, request: (typeof gateway.requests)[number]): Promise<string | { tool: string; args: Record<string, string> }> => {
      const last = JSON.stringify(request.messages.at(-1));
      // The right goes again during the turn of the report.
      if (last.includes("Reports from the agents")) {
        await setRole(gateway, "alice", "user");
        return { tool: "write", args: { path: path.join(gateway.home, "crates.txt"), content: "6" } };
      }
      if (last.includes("via web]\\nCount the pears.")) return { tool: "ask_agent", args: { action: "start", agent: "scout", message: "How many crates?", mode: "async" } };
      if (last.includes("How many crates?") && !last.includes("toolResult")) {
        await held;
        return "Six crates.";
      }
      return "Waiting.";
    };
    gateway.script(...Array.from({ length: 8 }, () => reply));
    expect((await gateway.send("alice", "Count the pears.", { sessionId, clientSendId: "ask-scout" })).status).toBe(202);
    await vi.waitFor(() => expect(gateway.callCount()).toBe(5));
    const calls = gateway.callCount();
    await setRole(gateway, "alice", "user");

    answer();
    // Longer than several delivery tries of 250 ms.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await setRole(gateway, "alice", "admin");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(gateway.callCount()).toBe(calls);
    expect(await threadFeed(gateway, "alice", threadId)).not.toContain("Six crates.");
    expect(await mainFeed(gateway, "alice")).not.toContain("Six crates.");

    await gateway.restart();
    await vi.waitFor(() => expect(gateway.callCount()).toBe(calls + 1), { timeout: 10_000 });
    await gateway.waitForIdle("alice", sessionId);
    expect(gateway.callCount()).toBe(calls + 1);
    expect(await exists(path.join(gateway.home, "crates.txt"))).toBe(false);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("starts no model request for the thread after a restart, and another person can use the agent", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    await heldRun(gateway, sessionId, "Too late.");
    expect((await gateway.postMessage("alice", "Plant the quinces.", { sessionId, clientSendId: "queued" })).status).toBe(202);
    await setRole(gateway, "alice", "user");
    const calls = gateway.callCount();

    await gateway.restart();
    await gateway.waitForIdle("alice", sessionId);
    expect(gateway.callCount()).toBe(calls);
    expect(await request(gateway, undefined, "bob")).toContain("Status?");
    expect(gateway.callCount()).toBe(calls + 1);
    expect(await threadFeed(gateway, "alice", threadId)).toContain("Go.");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("makes a project thread read-only while the Projects extension is off", async () => {
  const gateway = await startGateway();
  try {
    const project = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" })).json();
    const sessionId = "thread:" + project.threadId;
    await request(gateway, sessionId);
    const ordinary = await gateway.request("local", "/api/agents/pilot/threads", { method: "POST" });
    expect(ordinary.status).toBe(201);
    const ordinaryId = (await ordinary.json() as { id: string }).id;
    const feed = async (id: string) => {
      const answer = await gateway.request("local", `/api/agents/pilot/feed?thread=${id}`);
      expect(answer.status).toBe(200);
      return answer.json();
    };
    const toggle = async (enabled: boolean) => {
      const answer = await gateway.request("local", "/api/admin/features/projects", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled }),
      });
      expect(answer.status).toBe(200);
    };
    expect(await feed(project.threadId)).toMatchObject({ project: { title: "Kiln", archived: false } });
    expect(await feed(project.threadId)).not.toHaveProperty("threadExtensionOff");
    await toggle(false);
    expect(await feed(project.threadId)).toMatchObject({
      threadExtensionOff: { id: "projects", name: "Projects" }, project: { title: "Kiln", archived: false },
    });
    const ordinaryFeed = await feed(ordinaryId);
    expect(ordinaryFeed).not.toHaveProperty("threadExtensionOff");
    expect(ordinaryFeed).not.toHaveProperty("project");

    const refused = await gateway.send("local", "Fire the pots.", { sessionId, clientSendId: "off" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'This thread belongs to the extension "projects", which is off.' });
    expect(await threadFeed(gateway, "local", project.threadId)).toContain("Noted.");
    expect(await request(gateway)).toContain("Status?");
    await toggle(true);
    expect(await feed(project.threadId)).not.toHaveProperty("threadExtensionOff");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses a send that waits for a reply review while the right goes", async () => {
  let finish!: () => void;
  const reviewed = new Promise<void>((resolve) => { finish = resolve; });
  let reviewing = false;
  let hold = false;
  const gateway = await startGateway({ multiUser: true, reviewer: { begin() {}, end() {}, review: async () => {
    if (hold) {
      reviewing = true;
      await reviewed;
    }
    return { ok: true };
  } } });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    hold = true;
    gateway.script("A draft.");
    expect((await gateway.postMessage("alice", "Go.", { sessionId, clientSendId: "reviewed" })).status).toBe(202);
    await vi.waitFor(() => expect(reviewing).toBe(true), { timeout: 10_000 });
    const sent = gateway.postMessage("alice", "Plant the quinces.", { sessionId, clientSendId: "waiting" });
    // Time for the send to pass the first check and wait for the review.
    await new Promise((resolve) => setTimeout(resolve, 500));
    await setRole(gateway, "alice", "user");
    finish();
    const refused = await sent;
    expect(await refused.json()).toEqual({ error: REFUSAL });
    expect(refused.status).toBe(403);
    await gateway.waitForIdle("alice", sessionId);
    expect(await threadFeed(gateway, "alice", threadId)).not.toContain("quinces");
  } finally {
    await gateway.close();
  }
}, 60_000);

it.each(["the right goes", "Projects fails one time"])("stores no report of an asked agent when %s while the gateway prepares its turn", async (loss) => {
  let prepare: (() => Promise<void>) | undefined;
  let prepared = false;
  const gateway = await startGateway({
    multiUser: true,
    additionalAgents: [{ id: "scout", model: { provider: "faux", model: "fixture" } }],
    // The last step before the gateway stores the report: it builds the prompt of the lead.
    extraExtensions: [{ ...fixtureThreadOwner, async getSystemPromptContributions(agent) {
      if (agent.id === "pilot" && prepare) {
        await prepare();
        prepare = undefined;
        prepared = true;
      }
      return [];
    } }],
  });
  try {
    const { sessionId, threadId } = await adminProject(gateway);
    let answer!: () => void;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    const reply = async (_model: string, _signal: AbortSignal | undefined, request: (typeof gateway.requests)[number]): Promise<string | { tool: string; args: Record<string, string> }> => {
      const last = JSON.stringify(request.messages.at(-1));
      if (last.includes("via web]\\nCount the pears.")) return { tool: "ask_agent", args: { action: "start", agent: "scout", message: "How many crates?", mode: "async" } };
      if (last.includes("How many crates?") && !last.includes("toolResult")) {
        await held;
        return "Six crates.";
      }
      return "Waiting.";
    };
    gateway.script(...Array.from({ length: 6 }, () => reply));
    expect((await gateway.send("alice", "Count the pears.", { sessionId, clientSendId: "ask-scout" })).status).toBe(202);
    await vi.waitFor(() => expect(gateway.callCount()).toBe(5));
    const calls = gateway.callCount();
    const { projectsExtension } = await import("@mage/extension-projects");
    const scope = vi.spyOn(projectsExtension as Required<Extension>, "getPrivateThreadScope");
    prepare = async () => {
      if (loss === "the right goes") await setRole(gateway, "alice", "user");
      else scope.mockRejectedValueOnce(new Error("Projects cannot read its project list."));
    };

    answer();
    await vi.waitFor(() => expect(prepared).toBe(true), { timeout: 10_000 });
    // The right is back before the next delivery try: the report still waits for the next gateway start.
    await setRole(gateway, "alice", "admin");
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(gateway.callCount()).toBe(calls);
    expect(await threadFeed(gateway, "alice", threadId)).not.toContain("Six crates.");
    expect(await mainFeed(gateway, "alice")).not.toContain("Six crates.");
  } finally {
    await gateway.close();
  }
}, 60_000);

/** Projects allows the first check of the next action, and fails one time in a later step of the same action. */
async function failSecondCheck() {
  const { projectsExtension } = await import("@mage/extension-projects");
  const scope = vi.spyOn(projectsExtension as Required<Extension>, "getPrivateThreadScope");
  scope.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error(REFUSAL));
  return scope;
}

it("answers Stop and a send as usual when Projects fails one time in a later step", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { sessionId } = await adminProject(gateway);
    await heldRun(gateway, sessionId, "Too late.");
    expect((await gateway.postMessage("alice", "Plant the quinces.", { sessionId, clientSendId: "queued" })).status).toBe(202);
    const calls = gateway.callCount();
    const scope = await failSecondCheck();
    const stopped = await gateway.postMessage("alice", "/stop", { sessionId });
    expect(await stopped.json()).toEqual({ status: "stopped" });
    await gateway.waitForIdle("alice", sessionId);
    expect(gateway.callCount()).toBe(calls);

    scope.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error(REFUSAL));
    const refused = await gateway.postMessage("alice", "Plant the pears.", { sessionId, clientSendId: "pears" });
    expect(await refused.json()).toEqual({ error: REFUSAL });
    expect(refused.status).toBe(403);
    scope.mockRestore();
  } finally {
    await gateway.close();
  }
}, 60_000);

it("accepts an interrupt send that the gateway stored before the right went", async () => {
  let lose: (() => Promise<void>) | undefined;
  const gateway = await startGateway({ multiUser: true, afterInputCommit: async () => { await lose?.(); } });
  try {
    await gateway.configure("fixture", "toolDeferral: { enabled: false }\nqueueMode: interrupt");
    const { sessionId } = await adminProject(gateway);
    await heldRun(gateway, sessionId, "Too late.");
    const calls = gateway.callCount();
    lose = () => setRole(gateway, "alice", "user");
    // The message is in the queue, so the answer must say so.
    expect((await gateway.postMessage("alice", "Plant the quinces.", { sessionId, clientSendId: "interrupt" })).status).toBe(202);
    await gateway.waitForIdle("alice", sessionId);
    expect(gateway.callCount()).toBe(calls);
  } finally {
    await gateway.close();
  }
}, 60_000);

// ALG-1310: ⌘K finds archived projects by name, and the messages of project chats.
async function chatSearch(gateway: Gateway, query: string, user: User = "local") {
  const response = await gateway.request(user, "/api/chat-search?q=" + encodeURIComponent(query));
  expect(response.status).toBe(200);
  return await response.json() as ChatSearchResult;
}

const projectChat = (id: string, title: string, lead: { role?: string }, projectId: string) => ({
  extension: "projects", id: projectId, title, type: { id: "project", name: "Project", icon: "square-kanban" },
  ...lead, panel: { name: "Board", icon: "square-kanban", path: "/x/projects/board/" + id },
});

it("finds an archived project by its name, and the messages of active and archived project chats", async () => {
  const gateway = await startGateway();
  try {
    const create = async (title: string, lead?: string) =>
      (await call(gateway, "project_create", { title, ...(lead && { lead }) })).json();
    const kiln = await create("Kiln import");
    gateway.script("Noted.");
    expect((await gateway.request("local", "/api/agents/project-lead/messages",
      json({ message: "Status?", sessionId: "thread:" + kiln.threadId, clientSendId: "kiln" }))).status).toBe(202);
    await vi.waitFor(async () => expect((await sidebar(gateway)).items[0]!.lastMessage).toBe("Lead: Noted."), { timeout: 10_000 });
    const live = await create("Kiln tests", "pilot");
    await request(gateway, "thread:" + live.threadId);
    // No message of its own.
    const silent = await create("Kiln notes", "pilot");
    await call(gateway, "project_archive", { project: kiln.id });
    await call(gateway, "project_archive", { project: silent.id });

    const archived = { ...projectChat(kiln.id, "Kiln import", { role: "Lead" }, kiln.id), archived: true };
    const silentItem = { ...projectChat(silent.id, "Kiln notes", {}, silent.id), archived: true };
    const found = await chatSearch(gateway, "kiln");
    expect(found.closedChats).toEqual([
      {
        kind: "chat", agentId: "project-lead", agentName: "Project Lead", avatar: expect.any(String), threadId: kiln.threadId, title: "Kiln import",
        lastMessageAt: expect.any(Number), item: archived,
      },
      { kind: "chat", agentId: "pilot", agentName: "pilot", threadId: silent.threadId, title: "Kiln notes", item: silentItem },
    ]);

    const hits = (await chatSearch(gateway, "status")).items;
    const hit = { kind: "chat", role: "user", snippet: "Status?", id: expect.any(String), timestamp: expect.any(Number) };
    expect(hits).toEqual([
      { ...hit, agentId: "pilot", agentName: "pilot", threadId: live.threadId, threadTitle: "Kiln tests", item: projectChat(live.id, "Kiln tests", {}, live.id) },
      { ...hit, agentId: "project-lead", agentName: "Project Lead", avatar: expect.any(String), threadId: kiln.threadId, threadTitle: "Kiln import", item: archived },
    ]);

    // The name of the project record counts, also after a rename.
    expect((await gateway.request("local", "/api/me/sidebar-extensions/action",
      json({ extension: "projects", type: "project", id: live.id, rename: "Glaze tests" }))).status).toBe(200);
    expect((await chatSearch(gateway, "status")).items[0]).toMatchObject({ threadTitle: "Glaze tests", item: { title: "Glaze tests" } });
    await call(gateway, "project_archive", { project: live.id });
    expect((await chatSearch(gateway, "glaze")).closedChats).toMatchObject([{ threadId: live.threadId, title: "Glaze tests" }]);
    expect((await (await gateway.request("local", "/api/agents/pilot/feed?thread=" + live.threadId)).json()).project)
      .toMatchObject({ archived: true });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("names no project to another person, below the use level or with Projects off", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    const role = (user: User, value: string) =>
      getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run(value, gateway.accountId(user));
    role("alice", "admin");
    role("bob", "admin");
    const create = async (title: string) =>
      (await call(gateway, "project_create", { title, lead: "pilot" }, { user: "alice" })).json();
    const live = await create("Kiln tests");
    await request(gateway, "thread:" + live.threadId, "alice");
    const old = await create("Kiln import");
    await request(gateway, "thread:" + old.threadId, "alice");
    await call(gateway, "project_archive", { project: old.id }, { user: "alice" });
    /** The project hits and closed chats of the person for the word that the projects have. */
    const projectRows = async (user: User) => {
      const name = await chatSearch(gateway, "kiln", user);
      const said = await chatSearch(gateway, "status", user);
      return [name.closedChats!.map(({ threadId }) => threadId), said.items.filter((hit) => hit.threadId).map(({ threadId }) => threadId)];
    };
    const all = [[old.threadId], [old.threadId, live.threadId]];

    expect(await projectRows("alice")).toEqual(all);
    expect(await projectRows("bob")).toEqual([[], []]);
    // A person below the use level.
    role("alice", "user");
    expect(await projectRows("alice")).toEqual([[], []]);
    role("alice", "admin");
    expect(await projectRows("alice")).toEqual(all);
    expect((await gateway.request("alice", "/api/admin/features/projects", json({ enabled: false }, "PUT"))).status).toBe(200);
    expect(await projectRows("alice")).toEqual([[], []]);
  } finally {
    await gateway.close();
  }
}, 60_000);
