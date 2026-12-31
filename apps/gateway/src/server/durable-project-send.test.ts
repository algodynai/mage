import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { FeedWindow } from "@mage/shared";
import type { ScriptedFunction } from "../durable/faux.js";
import { call, startGateway, type Gateway, type User } from "../test-utils/projects-gateway.js";

// ALG-1271: the main seam of the issue's "Testing Decisions" (Pom: "the spec is accepted as groomed").
const grug = { id: "grug", name: "Grug", model: { provider: "faux", model: "fixture" }, extraYaml: "toolDeferral: { enabled: false }" };
const start = (options: Parameters<typeof startGateway>[0] = {}) =>
  startGateway({ additionalAgents: [grug], extraConfig: { localUser: { name: "Thinh" } }, ...options });

const createProject = async (gateway: Gateway, title = "Billing tests", user: User = "local", lead = "pilot") =>
  (await call(gateway, "project_create", { title, lead }, { user })).json();

/** The chat of a project, when its Lead is done. */
async function chat(gateway: Gateway, project: { threadId: string; leadAgentId: string }, user: User = "local") {
  return vi.waitFor(async () => {
    const feed = await (await gateway.request(user, `/api/agents/${project.leadAgentId}/feed?thread=${project.threadId}`)).json() as FeedWindow;
    expect(feed.live).toBeFalsy();
    return feed.items;
  }, { timeout: 10_000 });
}

type Step = { tool: string; args: object };
type Project = { id: string; threadId: string; leadAgentId: string; link: string };
type Message = { id: string; role: string; sender?: string; text: string; toolCalls?: object[]; omittedToolCalls?: number };
let turns = 0;
/**
 * One turn of a chat in which the model makes these tool calls, one after another. A Lead that wakes meanwhile
 * answers "On it.". Returns the tool results. `before` runs before the model asks for that call.
 */
async function turn(gateway: Gateway, steps: (Step & { before?: () => Promise<unknown> })[], { user = "local" as User, sessionId, agent }: { user?: User; sessionId?: string; agent?: string } = {}) {
  const prefix = `turn-${++turns}`;
  let next = 0;
  const answer: ScriptedFunction = async (_model, _signal, request) => {
    const last = request.messages.at(-1)!;
    const text = JSON.stringify(last);
    if (last.role === "user" && !text.includes(prefix)) return "On it.";
    const step = steps[next];
    if (!step) return "Done.";
    await step.before?.();
    return { tool: step.tool, id: `${prefix}-${next++}`, args: step.args as Record<string, string> };
  };
  gateway.script(...Array<ScriptedFunction>(20).fill(answer));
  // gateway.send writes to pilot. Another agent gets the message in its Main.
  const posted = agent
    ? gateway.request(user, `/api/agents/${agent}/messages`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: prefix, clientSendId: prefix }),
      })
    : gateway.send(user, prefix, { sessionId, clientSendId: prefix });
  expect((await posted).status).toBe(202);
  return vi.waitFor(() => {
    const messages = gateway.requests.flatMap((request) => request.messages);
    return steps.map((_step, index) => {
      const message = messages.find((item) => item.role === "toolResult" && item.toolCallId === `${prefix}-${index}`);
      if (message?.role !== "toolResult") throw new Error("Missing result " + index);
      const text = message.content[0]?.type === "text" ? message.content[0].text : "";
      return { isError: message.isError, text, json: () => JSON.parse(text) };
    });
  }, { timeout: 15_000 });
}
const send = (project: string, message: string): Step => ({ tool: "project_send", args: { project, message } });
const archive = (project: string): Step => ({ tool: "project_archive", args: { project } });

it("passes on an instruction to a project, under the name of the sending agent, and the Lead runs with it", async () => {
  const gateway = await start({ additionalAgents: [grug, { ...grug, id: "lead", name: "Lead" }] });
  try {
    const project = await createProject(gateway, "Billing tests", "local", "lead");
    const main = async () => ((await (await gateway.request("local", "/api/agents/lead/feed")).json()) as FeedWindow).items;
    const [sent] = await turn(gateway, [send("billing TESTS", "Do invoice webhooks first. Then the refunds.")], { agent: "grug" });
    expect(sent!.isError, sent!.text).toBe(false);
    expect(sent!.json()).toEqual({
      status: "sent", project: { id: project.id, title: "Billing tests" }, summary: "Do invoice webhooks first", link: project.link,
    });
    await vi.waitFor(async () => expect((await chat(gateway, project)).map(({ role }) => role)).toEqual(["user", "assistant"]));
    expect((await chat(gateway, project))[0]).toMatchObject({
      role: "user", sender: "Grug", agent: { id: "grug", for: "Thinh" }, text: "Do invoice webhooks first. Then the refunds.",
    });
    expect(JSON.stringify(gateway.requests.flatMap(({ messages }) => messages.filter(({ role }) => role === "user"))))
      .toContain("[from Grug for Thinh via web]\\nDo invoice webhooks first. Then the refunds.");
    expect(await main()).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

const texts = (items: FeedWindow["items"]) => items.filter(({ role }) => role === "user").map((item) => (item as { text: string }).text);

it("stores one message for the same words in one turn, and another in the next turn", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    const twice = send(project.id, "Refunds first.");
    const [first, again] = await turn(gateway, [twice, twice]);
    expect(first!.json()).toMatchObject({ status: "sent", summary: "Refunds first" });
    expect(again!.json()).toEqual({
      project: { id: project.id, title: "Billing tests" }, link: project.link, duplicate: true,
      note: "An earlier call already sent this. Nothing new was sent.",
    });
    expect(texts(await chat(gateway, project))).toEqual(["Refunds first."]);
    const [later] = await turn(gateway, [twice]);
    expect(later!.json()).toMatchObject({ status: "sent" });
    await vi.waitFor(async () => expect(texts(await chat(gateway, project))).toEqual(["Refunds first.", "Refunds first."]));
  } finally {
    await gateway.close();
  }
}, 60_000);

/** The person writes in the project's chat, and its Lead gives this answer. */
async function say(gateway: Gateway, project: Project, message: string, ...answers: ScriptedFunction[] | string[]) {
  gateway.script(...answers);
  expect((await gateway.request("local", `/api/agents/${project.leadAgentId}/messages`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, sessionId: "thread:" + project.threadId, clientSendId: `say-${++turns}` }),
  })).status).toBe(202);
  await chat(gateway, project);
}
const history = (args: object): Step => ({ tool: "project_history", args });

it("reads a project that another agent leads in pages, without a gap or a repeat", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway, "Billing tests", "local", "grug");
    await say(gateway, project, "Count the invoices.", "Nine invoices.");
    await say(gateway, project, "Count the refunds.", "Two refunds.");

    const [latest] = await turn(gateway, [history({ project: "billing tests", limit: 3 })]);
    const newest = latest!.json();
    expect(newest.project).toEqual({ id: project.id, title: "Billing tests", status: "active" });
    expect(newest.messages.map(({ role, sender, text }: Message) => [role, sender, text])).toEqual([
      ["assistant", undefined, "Nine invoices."],
      ["user", "Thinh", "Count the refunds."],
      ["assistant", undefined, "Two refunds."],
    ]);
    expect(newest.messages[0]).toEqual({ id: expect.any(String), role: "assistant", text: "Nine invoices.", timestamp: expect.any(Number) });
    expect(newest.before).toBe(newest.messages[0].id);

    const [earlier] = await turn(gateway, [history({ project: project.id, limit: 3, before: newest.before })]);
    expect(earlier!.json().messages.map(({ text }: Message) => text)).toEqual(["Count the invoices."]);
    expect(earlier!.json().before).toBeUndefined();

    // In the project's own thread the project is optional.
    const [own] = await turn(gateway, [history({})], { sessionId: "thread:" + (await createProject(gateway, "Kiln")).threadId });
    expect(own!.json().project).toMatchObject({ title: "Kiln" });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives tool details only on request, and cuts their arguments and results", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    const unknown = "n".repeat(2_000);
    await say(gateway, project, "Look.", { tool: "project_get", args: { project: unknown } } as never, { tool: "project_get", args: {} } as never, "Seen.");

    const [plain] = await turn(gateway, [history({ project: project.id })]);
    expect(plain!.text).not.toContain("toolCalls");
    const [detailed] = await turn(gateway, [history({ project: project.id, includeToolDetails: true })]);
    const [missed, read] = detailed!.json().messages.flatMap(({ toolCalls }: Message) => toolCalls ?? []);
    expect(missed).toEqual({ name: "project_get", status: "error", arguments: ('{"project":"' + unknown).slice(0, 300) + "…", result: expect.any(String) });
    expect(read).toEqual({ name: "project_get", status: "done", arguments: "{}", result: expect.stringMatching(/…$/) });
    expect(read.result).toHaveLength(301);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("keeps a long history under 40 KB, with the newest messages and before", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    for (let index = 0; index < 10; index++) await say(gateway, project, `${index}`.padEnd(8_000, "a"), `${index}`.padEnd(8_000, "b"));
    const [result] = await turn(gateway, [history({ project: project.id, limit: 20 })]);
    expect(Buffer.byteLength(result!.text)).toBeLessThan(40_000);
    const { messages, before } = result!.json();
    expect(messages.map(({ text }: Message) => text.slice(0, 2))).toEqual(["8a", "8b", "9a", "9b"]);
    expect(before).toBe(messages[0].id);

    await say(gateway, project, "c".repeat(9_000), "Noted.");
    const [cut] = await turn(gateway, [history({ project: project.id, limit: 2 })]);
    expect(cut!.json().messages[0].text).toBe("c".repeat(8_000) + "… [truncated at 8000 chars]");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("leaves out the last tool calls of one message that alone is over 40 KB, and gives their number", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    const look = { tool: "project_get", args: { project: "€".repeat(300) } };
    await say(gateway, project, "Look often.", ["€".repeat(8_000), ...Array(60).fill(look)] as never, "Seen.");
    const [last] = await turn(gateway, [history({ project: project.id, limit: 1 })]);
    const [result] = await turn(gateway, [history({ project: project.id, limit: 1, includeToolDetails: true, before: last!.json().before })]);
    expect(Buffer.byteLength(result!.text)).toBeLessThan(40_000);
    const [message] = result!.json().messages;
    expect(message.toolCalls.length).toBeGreaterThan(0);
    expect(message.toolCalls.length + message.omittedToolCalls).toBe(60);
  } finally {
    await gateway.close();
  }
}, 90_000);

const admins = async (gateway: Gateway) => {
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  for (const user of ["alice", "bob"] as const) {
    getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run("admin", gateway.accountId(user));
  }
};

it("reaches only the person's own projects, by ID or title, and asks for the ID when a title is not unique", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await admins(gateway);
    const first = await createProject(gateway, "Orchard", "alice");
    const byBob = await turn(gateway, [first.id, "orchard"].flatMap((project) => [send(project, "Pick the pears."), history({ project })]), { user: "bob" });
    for (const result of byBob) expect(result).toMatchObject({ isError: true, text: expect.stringContaining("Project not found") });

    const second = await createProject(gateway, "ORCHARD", "alice");
    const unclear = await turn(gateway, [send("Orchard", "Pick the pears."), history({ project: "Orchard" })], { user: "alice" });
    for (const result of unclear) {
      expect(result).toMatchObject({ isError: true, text: expect.stringContaining("More than one project has this title. Give the project ID.") });
      expect(result.text).not.toContain(first.id);
    }
    // An active project wins over an archived one.
    await turn(gateway, [archive(second.id)], { user: "alice" });
    const [sent] = await turn(gateway, [send("orchard", "Pick the pears.")], { user: "alice" });
    expect(sent!.json()).toMatchObject({ status: "sent", project: { id: first.id } });
    await turn(gateway, [archive(first.id)], { user: "alice" });
    const [both] = await turn(gateway, [history({ project: "Orchard" })], { user: "alice" });
    expect(both!.text).toContain("Give the project ID.");
  } finally {
    await gateway.close();
  }
}, 90_000);

const threadTexts = async (gateway: Gateway, project: Project, user: User = "local") => texts(await chat(gateway, project, user));

it("refuses a send to an archived project and stores nothing, while its history stays readable", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    await say(gateway, project, "Count the invoices.", "Nine invoices.");
    const [, sent, read] = await turn(gateway, [archive(project.id), send(project.id, "Refunds first."), history({ project: project.id })]);
    expect(sent).toMatchObject({ isError: true, text: expect.stringContaining("This project is archived. project_archive with archived: false brings it back.") });
    expect(read!.json()).toMatchObject({ project: { status: "archived" } });
    expect(read!.text).toContain("Nine invoices.");
    expect(await threadTexts(gateway, project)).toEqual(["Count the invoices."]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives an error for a closed or deleted thread, and Main of the lead gets nothing", async () => {
  const gateway = await start({ additionalAgents: [grug] });
  try {
    const closed = await createProject(gateway, "Kiln", "local", "grug");
    const deleted = await createProject(gateway, "Orchard", "local", "grug");
    const threads = "/api/agents/grug/threads";
    for (const project of [closed, deleted]) {
      await say(gateway, project, "Start.", "Started.");
      expect((await gateway.request("local", `${threads}/${project.threadId}/close`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: '{"generation":1}',
      })).status).toBe(200);
    }
    expect((await gateway.request("local", `${threads}/${deleted.threadId}`, { method: "DELETE" })).status).toBe(204);
    const mainOfLead = async () => ((await (await gateway.request("local", "/api/agents/grug/feed")).json()) as FeedWindow).items;
    const before = await mainOfLead();

    const [toClosed, toDeleted] = await turn(gateway, [send("Kiln", "Fire the pots."), send("Orchard", "Pick the pears.")]);
    expect(toClosed).toMatchObject({ isError: true, text: expect.stringContaining("Thread is closed") });
    expect(toDeleted).toMatchObject({ isError: true, text: expect.stringContaining("Thread not found") });
    expect(await mainOfLead()).toEqual(before);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("refuses both tools and stores nothing for a person who lost the right to use Projects", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await admins(gateway);
    const project = await createProject(gateway, "Orchard", "alice");
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    const demote = async () => getMultiUserRuntime()!.db.prepare("UPDATE user SET role = 'user' WHERE id = ?").run(gateway.accountId("alice"));
    // The right goes during the turn, after the tools were offered.
    const results = await turn(gateway, [{ ...send(project.id, "Pick the pears."), before: demote }, history({ project: project.id })], { user: "alice" });
    // The host blocks a tool that the person is no longer offered.
    for (const result of results) expect(result).toMatchObject({ isError: true, text: expect.stringContaining("Tool is no longer available.") });
    await admins(gateway);
    expect(await threadTexts(gateway, project, "alice")).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

/** The result of one tool call that any conversation got. */
async function resultOf(gateway: Gateway, id: string) {
  return vi.waitFor(() => {
    const message = gateway.requests.flatMap((request) => request.messages).find((item) => item.role === "toolResult" && item.toolCallId === id);
    if (message?.role !== "toolResult") throw new Error("Missing result " + id);
    return { isError: message.isError, text: message.content[0]?.type === "text" ? message.content[0].text : "" };
  }, { timeout: 15_000 });
}

it("lets a woken Lead send only after a message of the person, so two agents cannot go on without end", async () => {
  const gateway = await start();
  try {
    const orchard = await createProject(gateway, "Orchard");
    const kiln = await createProject(gateway, "Kiln");
    const relay: ScriptedFunction = async (_model, _signal, request) => {
      const last = JSON.stringify(request.messages.at(-1));
      if (request.messages.at(-1)!.role === "toolResult") return "Done.";
      if (last.includes("Start the relay.")) return { tool: "project_send", id: "from-main", args: { project: orchard.id, message: "Tell the kiln." } };
      return { tool: "project_send", id: "from-lead", args: { project: kiln.id, message: "Fire the pots." } };
    };
    gateway.script(...Array<ScriptedFunction>(6).fill(relay));
    expect((await gateway.send("local", "Start the relay.", { clientSendId: "relay" })).status).toBe(202);
    expect(await resultOf(gateway, "from-lead")).toMatchObject({
      isError: true, text: expect.stringContaining("This turn has automatic input, so project_send does not work here. A person can ask for it."),
    });
    await chat(gateway, orchard);
    expect(await threadTexts(gateway, kiln)).toEqual([]);

    await say(gateway, orchard, "Tell the kiln now.", { tool: "project_send", id: "own", args: { project: kiln.id, message: "Fire the pots." } } as never, "Done.", "On it.");
    expect((await resultOf(gateway, "own")).isError).toBe(false);
    await vi.waitFor(async () => expect(await threadTexts(gateway, kiln)).toEqual(["Fire the pots."]));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("sends from Main in a turn that a worker report started", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    const report: ScriptedFunction = async (_model, _signal, request) => request.messages.at(-1)!.role !== "toolResult" &&
      JSON.stringify(request.messages.at(-1)).includes("The survey is ready.")
      ? { tool: "project_send", id: "after-report", args: { project: project.id, message: "Read the survey." } } : "Noted.";
    gateway.script(...Array<ScriptedFunction>(4).fill(report));
    expect(await gateway.contexts[0]!.submitSubagentReport!({ agentId: "pilot", owner: "local", target: "main", requestId: "survey", label: "Survey",
      runId: "sar_survey", status: "done", output: "Four trees.", text: "The survey is ready." })).toMatchObject({ status: "admitted" });
    expect((await resultOf(gateway, "after-report")).isError).toBe(false);
    await vi.waitFor(async () => expect(await threadTexts(gateway, project)).toEqual(["Read the survey."]));
  } finally {
    await gateway.close();
  }
}, 60_000);

it("tells the Lead what a passed-on message is", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    await say(gateway, project, "Hello.", "Hello.");
    expect(gateway.prompt(-1)).toContain("- A message that starts with [from AGENT for PERSON via web] is an instruction that another agent passes on for the person. Act on it as on the person's own message.");
    expect(gateway.prompt(-1)).toContain("- That agent waits for no reply. Answer in this chat.");
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives the refusal of the project's thread as the error, and stores nothing", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await admins(gateway);
    const project = await createProject(gateway, "Orchard", "alice");
    // Alice keeps Projects and loses the right to choose a folder. The Lead of this project has no sandbox.
    const file = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(file, "utf8"));
    config.extensions.projects.chooseFolder = "superadmin";
    await fs.writeFile(file, JSON.stringify(config));
    (await import("../config/index.js")).reloadConfig();
    const [refused] = await turn(gateway, [send(project.id, "Pick the pears.")], { user: "alice" });
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("You cannot use the folder of this project now. Ask a superadmin for access.") });
    expect(await threadTexts(gateway, project, "alice")).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

/** The person keeps Projects and loses the right to choose a folder. */
async function loseFolderRight(gateway: Gateway) {
  const file = path.join(gateway.home, "mage.json");
  const config = JSON.parse(await fs.readFile(file, "utf8"));
  config.extensions.projects.chooseFolder = "superadmin";
  await fs.writeFile(file, JSON.stringify(config));
  (await import("../config/index.js")).reloadConfig();
}
const hidden = "Hidden, because it names a folder of the server.";

it("hides the recorded tool details that name a server path from a person who lost the right to choose a folder", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await admins(gateway);
    const folder = path.join(gateway.home, "orchard");
    const project = (await call(gateway, "project_create", { title: "Orchard", lead: "pilot", folder }, { user: "alice" })).json();
    gateway.script(
      // The path is past the cut of 300 characters.
      { tool: "project_get", args: { project: "x".repeat(400) + " /srv/orchard/plan" } },
      // In the JSON of the arguments, a letter of the escaped line break stands before the path.
      { tool: "project_get", args: { project: "beds:\n/srv/orchard/plan" } },
      { tool: "project_get", args: {} },
      "Seen.",
    );
    expect((await gateway.send("alice", "Look at /srv/orchard/beds.", { sessionId: "thread:" + project.threadId, clientSendId: "look" })).status).toBe(202);
    await loseFolderRight(gateway);
    const [read] = await turn(gateway, [history({ project: project.id, includeToolDetails: true })], { user: "alice" });
    expect(read!.isError, read!.text).toBe(false);
    const { messages } = read!.json();
    expect(messages[0].text).toBe("Look at /srv/orchard/beds.");
    expect(messages.flatMap(({ toolCalls }: Message) => toolCalls ?? [])).toEqual([
      { name: "project_get", status: "error", arguments: hidden, result: "" },
      { name: "project_get", status: "error", arguments: hidden, result: "" },
      { name: "project_get", status: "done", arguments: "{}", result: hidden },
    ]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it.each([["no", undefined], ["an empty", ""]])("refuses a send to a project record with %s thread ID, and Main of the lead gets nothing", async (_name, threadId) => {
  const gateway = await start();
  try {
    await createProject(gateway, "Kiln", "local", "grug");
    const registry = path.join(gateway.home, "extensions", "projects", "registry.json");
    const records = JSON.parse(await fs.readFile(registry, "utf8"));
    await fs.writeFile(registry, JSON.stringify([{ ...records[0], threadId }]));
    const [sent] = await turn(gateway, [send("Kiln", "Fire the pots.")]);
    expect(sent).toMatchObject({ isError: true, text: expect.stringContaining("Thread not found") });
    expect(((await (await gateway.request("local", "/api/agents/grug/feed")).json()) as FeedWindow).items).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("cuts one message that is over 40 KB as JSON, and keeps before", async () => {
  const gateway = await start();
  try {
    const project = await createProject(gateway);
    // Each control character takes six bytes in the JSON result: 8,000 of them take 48,000.
    await say(gateway, project, "Ring the bell.", "\u0007".repeat(8_000));
    const [result] = await turn(gateway, [history({ project: project.id })]);
    expect(Buffer.byteLength(result!.text)).toBeLessThan(40_000);
    const { messages, before } = result!.json();
    expect(messages).toHaveLength(1);
    const [kept, marker] = messages[0].text.split("…");
    expect(kept.length).toBeGreaterThan(6_000);
    expect(kept).toBe("\u0007".repeat(kept.length));
    expect(marker).toBe(` [truncated at ${kept.length} chars]`);
    expect(before).toBe(messages[0].id);
  } finally {
    await gateway.close();
  }
}, 60_000);
