import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-1266: the main seam of the issue's "Testing Decisions" (Pom: "The spec is accepted as written").
type Gateway = Awaited<ReturnType<typeof startGateway>>;
type Options = NonNullable<Parameters<typeof startDurableTestGateway>[0]>;
type User = "local" | "alice" | "bob" | "carol";

async function startGateway({ multiUser = false, ...options }: Options = {}) {
  /** The lead of each private thread that Projects asked the gateway for. No list shows a hidden thread. */
  const threads: string[] = [];
  const gateway = await startDurableTestGateway({
    ...options,
    multiUser,
    extraYaml: "toolDeferral: { enabled: false }",
    extraConfig: { agents: "$MAGE_HOME/agents/*", extensions: {
      ...(multiUser && { multiUser: {
        enabled: true, autoApprove: true, emailAndPassword: { enabled: true },
        sessionSecret: "fixture-session-secret-for-durable-tests",
      } }),
      projects: { enabled: true },
      subagents: { builtinModels: false, profiles: [
        { name: "Counter", cli: "codex" },
        { name: "Researcher", runtime: "pi-sdk", provider: "orchard", model: "small" },
      ] },
    } },
    fixtureExtensions: async () => [
      (await import("@mage/extension-subagents")).subagentsExtension,
      (await import("@mage/extension-projects")).projectsExtension,
    ],
    async startChannels(context) {
      const extensions = [
        (await import("@mage/extension-subagents")).subagentsExtension,
        (await import("@mage/extension-projects")).projectsExtension,
      ];
      const { bindExtensionContext } = await import("../extensions/context.js");
      const { buildInnerApi } = await import("./api.core.js");
      const { setExtensionActivator } = await import("../extensions/registry.js");
      setExtensionActivator(async () => {}, buildInnerApi, buildInnerApi(extensions));
      for (const extension of extensions) {
        const bound = bindExtensionContext(context, extension);
        await extension.start(extension.id !== "projects" ? bound : { ...bound, createPrivateThread: (agentId, ...args) => {
          threads.push(agentId);
          return bound.createPrivateThread!(agentId, ...args);
        } });
      }
      return async () => {
        for (const extension of extensions) await extension.stop();
      };
    },
  });
  return Object.assign(gateway, { threads });
}

let sends = 0;
/** Sends one message that makes the model call one tool, and returns the tool result. */
async function call(gateway: Gateway, tool: string, args: object, { user = "local" as User, sessionId }: { user?: User; sessionId?: string } = {}) {
  const id = `call-${++sends}`;
  gateway.script({ tool, id, args: args as Record<string, string> }, "Done.");
  expect((await gateway.send(user, "Go.", { sessionId, clientSendId: id })).status).toBe(202);
  await gateway.waitForIdle(user, sessionId);
  const message = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === id);
  if (message?.role !== "toolResult") throw new Error("Missing result for " + id);
  const text = message.content[0]?.type === "text" ? message.content[0].text : "";
  return { isError: message.isError, text, json: () => JSON.parse(text) as Created };
}

type Created = { id: string; threadId: string; leadAgentId: string; link: string; repoUrl?: string; projectDir?: string; status: string };

/** Says something in a session and returns the model request. */
async function request(gateway: Gateway, sessionId?: string, user: User = "local") {
  gateway.script("Noted.");
  expect((await gateway.send(user, "Status?", { sessionId, clientSendId: `ask-${++sends}` })).status).toBe(202);
  await gateway.waitForIdle(user, sessionId);
  return JSON.stringify(gateway.requests.at(-1));
}

const exists = (file: string) => fs.stat(file).then(() => true, () => false);

it("creates a project from Main, and its thread has the rules, also after a restart", async () => {
  const gateway = await startGateway();
  try {
    const folder = path.join(gateway.home, "orchard");
    const created = await call(gateway, "project_create", { title: "Orchard", folder, goal: "Grow periwinkles." });
    expect(created.isError, created.text).toBe(false);
    const project = created.json();
    expect(project).toMatchObject({ leadAgentId: "project-lead", projectDir: folder, status: "active" });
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
      const id = `lead-${++sends}`;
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
      [{ lead: "boxed" }, "sandbox"],
      [{ lead: "quiet" }, "Projects turned off"],
      [{ lead: "nobody" }, "does not exist"],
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

it("refuses another machine from a private thread before it reads the registry", async () => {
  const gateway = await startGateway();
  try {
    const project = (await call(gateway, "project_create", { title: "Kiln", lead: "pilot" })).json();
    await fs.writeFile(path.join(gateway.home, "extensions", "projects", "registry.json"), "not json");
    const result = await call(gateway, "project_create", { title: "Orchard", machine: "other" }, { sessionId: "thread:" + project.threadId });
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining('Machine "other" is not supported') });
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
