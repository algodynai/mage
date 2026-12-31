// The Durable test gateway with the real `projects` and `subagents` extensions, for the project tests.
import type { Extension, ExtensionContext } from "@mage/shared";
import { expect } from "vitest";
import { startDurableTestGateway } from "./durable-gateway.js";

export type Gateway = Awaited<ReturnType<typeof startGateway>>;
type Options = NonNullable<Parameters<typeof startDurableTestGateway>[0]>;
export type User = "local" | "alice" | "bob" | "carol";

export async function startGateway({ multiUser = false, dropReports = false, extraExtensions = [], ...options }: Options & { dropReports?: boolean; extraExtensions?: Extension[] } = {}) {
  /** The lead of each private thread that Projects asked the gateway for. No list shows a hidden thread. */
  const threads: string[] = [];
  /** Each subagent report that the subagents extension sent to the gateway. */
  const reports: Promise<unknown>[] = [];
  const contexts: ExtensionContext[] = [];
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
      ...extraExtensions,
    ],
    async startChannels(context) {
      const extensions = [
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
      return async () => {
        for (const extension of extensions) await extension.stop();
      };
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
