// The Durable test gateway with the real `projects` and `subagents` extensions, for the project tests.
import fs from "node:fs/promises";
import path from "node:path";
import type { Extension, ExtensionContext } from "@mage/shared";
import { expect, vi } from "vitest";
import { runCleanupStages, startDurableTestGateway, waitForFileLoop } from "./durable-gateway.js";

export type Gateway = Awaited<ReturnType<typeof startGateway>>;
type Options = NonNullable<Parameters<typeof startDurableTestGateway>[0]>;
export type User = "local" | "alice" | "bob" | "carol";

export async function startGateway({ multiUser = false, dropReports = false, extraExtensions = [], triggers = false, ...options }: Options & { dropReports?: boolean; extraExtensions?: Extension[]; triggers?: boolean } = {}) {
  /** Imported after the reset of the modules, so that Projects and the gateway see the same instance. */
  const triggerExtensions = async () => triggers ? [
    (await import("@mage/extension-scheduler")).schedulerExtension,
    (await import("@mage/extension-webhooks")).webhooksExtension,
  ] : [];
  /** The lead of each private thread that Projects asked the gateway for. No list shows a hidden thread. */
  const threads: string[] = [];
  /** Each subagent report that the subagents extension sent to the gateway. */
  const reports: Promise<unknown>[] = [];
  const contexts: ExtensionContext[] = [];
  const gateway = await startDurableTestGateway({
    ...options,
    multiUser,
    extraYaml: "toolDeferral: { enabled: false }",
    extraConfig: { ...options.extraConfig, agents: "$MAGE_HOME/agents/*", extensions: {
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
      ...extraExtensions,
      ...await triggerExtensions(),
    ],
    async startChannels(context, home) {
      const cleanupChannels = await options.startChannels?.(context, home);
      const extensions = [
        // First, as in the gateway: the scheduler starts before Projects.
        ...await triggerExtensions(),
        (await import("@mage/extension-subagents")).subagentsExtension,
        (await import("@mage/extension-projects")).projectsExtension,
      ];
      const { bindExtensionContext } = await import("../extensions/context.js");
      const { buildInnerApi } = await import("../server/api.core.js");
      const { setExtensionActivator } = await import("../extensions/registry.js");
      setExtensionActivator(async () => {}, buildInnerApi, buildInnerApi(extensions));
      for (const extension of extensions) {
        const bound = bindExtensionContext(context, extension);
        // Without a report, no run of the Lead follows a worker.
        if (dropReports && extension.id === "subagents") bound.submitSubagentReport = async () => ({ status: "admitted", duplicate: false });
        contexts.push(bound);
        await extension.start(extension.id !== "projects" ? { ...bound, submitSubagentReport: (input) => {
          const report = bound.submitSubagentReport!(input);
          reports.push(report);
          return report;
        } } : { ...bound, createPrivateThread: (agentId, ...args) => {
          threads.push(agentId);
          return bound.createPrivateThread!(agentId, ...args);
        } });
      }
      return () => runCleanupStages(
        ...extensions.reverse().map((extension) => () => extension.stop()),
        () => cleanupChannels?.(),
      );
    },
  });
  return Object.assign(gateway, { threads, reports, contexts });
}

let sends = 0;
/** A send ID that no other send of this test file has. */
export const sendId = (prefix: string) => `${prefix}-${++sends}`;
/** Sends one message that makes the model call one tool, and returns the tool result. */
export async function call(gateway: Gateway, tool: string, args: object, { user = "local" as User, sessionId }: { user?: User; sessionId?: string } = {}) {
  const id = sendId("call");
  gateway.script({ tool, id, args: args as Record<string, string> }, "Done.");
  expect((await gateway.send(user, "Go.", { sessionId, clientSendId: id })).status).toBe(202);
  await gateway.waitForIdle(user, sessionId);
  const message = gateway.requests.at(-1)?.messages.find((item) => item.role === "toolResult" && item.toolCallId === id);
  if (message?.role !== "toolResult") throw new Error("Missing result for " + id);
  const text = message.content[0]?.type === "text" ? message.content[0].text : "";
  return { isError: message.isError, text, json: () => JSON.parse(text) as Created };
}

export type Created = { id: string; threadId: string; leadAgentId: string; link: string; repoUrl?: string; projectDir?: string; status: string };

/** Says something in a session and returns the model request. */
export async function request(gateway: Gateway, sessionId?: string, user: User = "local") {
  gateway.script("Noted.");
  expect((await gateway.send(user, "Status?", { sessionId, clientSendId: sendId("ask") })).status).toBe(202);
  await gateway.waitForIdle(user, sessionId);
  return JSON.stringify(gateway.requests.at(-1));
}

export type Task = {
  id: string; title: string; status: string; reason?: string; questionClosed?: boolean;
  note?: string; question?: string; runId?: string; prUrl?: string;
  worker?: { runId: string; label: string; status: string; startedAt: string; finishedAt?: string; progress?: string; error?: string };
};
export async function newProject(gateway: Gateway, title = "Orchard", user: User = "local") {
  const result = await call(gateway, "project_create", { title, lead: "pilot" }, { user });
  expect(result.isError, result.text).toBe(false);
  const project = result.json();
  return { ...project, sessionId: "thread:" + project.threadId };
}
export type Lead = Created & { sessionId: string };

/** The Lead calls one tool in the thread of its project. */
export async function lead(gateway: Gateway, project: Lead, args: object, { user = "local" as User, tool = "project_task" } = {}) {
  const result = await call(gateway, tool, args, { user, sessionId: project.sessionId });
  return { ...result, value: () => JSON.parse(result.text) as object };
}
export async function task(gateway: Gateway, project: Lead, args: object, user: User = "local") {
  const result = await lead(gateway, project, args, { user });
  expect(result.isError, result.text).toBe(false);
  return result.value() as unknown as Task;
}
/** A fake worker CLI. It waits for the file `release-<name>`, and fails when the file `fail-<name>` is there. */
export async function fakeWorker(gateway: Gateway) {
  await fs.writeFile(path.join(gateway.home, "codex"), `#!/bin/sh
name=$(printf '%s' "$*" | grep -o 'worker-[a-z]*' | head -1)
echo $$ > "${gateway.home}/pid-$name"
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Counting in /srv/orchard."}}'
${waitForFileLoop([`${gateway.home}/release-$name`, `${gateway.home}/fail-$name`], gateway.home)}
if [ -f "${gateway.home}/fail-$name" ]; then echo "The counter broke." >&2; exit 3; fi
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Six periwinkles."}}'
`, { mode: 0o755 });
  vi.stubEnv("PATH", gateway.home + path.delimiter + (process.env.PATH ?? ""));
}
export const touch = (gateway: Gateway, name: string) => fs.writeFile(path.join(gateway.home, name), "");

export async function startWorker(gateway: Gateway, project: Lead, name: string, user: User = "local") {
  const result = await lead(gateway, project,
    { action: "start", profile: "Counter", label: name, prompt: name, mode: "async" }, { user, tool: "subagent" });
  expect(result.isError, result.text).toBe(false);
  return (result.value() as { runId: string }).runId;
}
export const interrupt = async (gateway: Gateway, runId: string) =>
  expect((await gateway.request("local", `/api/agents/pilot/subagents/${runId}/interrupt`, { method: "POST" })).status).toBe(200);
