import { getCurrentTools } from "@earendil-works/pi-ai-durable";
import type { Extension, RuntimeMcp } from "@mage/shared";
import { expect, it } from "vitest";
import { runtimeFixture } from "../test-utils/durable-runtime.js";
import { newProject, request, sendId, startGateway, type Gateway } from "../test-utils/projects-gateway.js";

// ALG-1313: the main seam of the issue's "Testing Decisions" (Pom: "go").

/** A person with many connected tools: 60 large ones. `direct` ones are never deferred by the policy. */
function orchardTools(direct: boolean): Extension {
  return {
    ...runtimeFixture(async () => ({ text: "unused" }), { id: "orchard" }),
    getAgentTools: () => Array.from({ length: 60 }, (_, index) => ({
      name: "orchard_tool_" + index, description: "Orchard tool", ...(direct && { core: true }),
      parameters: { type: "object", properties: { note: { type: "string", description: "Fruit tree notes. ".repeat(65) } } },
      execute: () => "unused",
    })),
  };
}

/**
 * A gateway with one project and the extra extensions. A create of a project loads the extensions again from the
 * config, so the fixtures come after it.
 */
async function projectWith(...fixtures: Extension[]) {
  const gateway = await startGateway();
  const project = await newProject(gateway);
  const { getExtensionRuntime } = await import("../extensions/registry.js");
  getExtensionRuntime().load([...getExtensionRuntime().getLoadedExtensions(), ...fixtures]);
  return { gateway, project };
}

/** The names of the tools that Pi SDK gives the model for one message. */
async function offered(gateway: Gateway, sessionId?: string): Promise<string[]> {
  await request(gateway, sessionId);
  return (getCurrentTools(gateway.requests.at(-1)!.messages) ?? []).map(({ name }) => name);
}

/** A gateway with one project, and a CLI runtime fixture that records what it gets from the tool bridge. */
async function cliGateway({ direct = false } = {}) {
  let turn: { listed: string[]; prompt: string; found: string[] } | undefined;
  const { gateway, project } = await projectWith(orchardTools(direct), runtimeFixture(async ({ host }) => {
      const prompt = (await host.systemPrompt()).text;
      const mcp = (await host.mcp?.()) as RuntimeMcp;
      const rpc = async <T>(method: string, params = {}) => (await (await fetch(mcp.url, {
        method: "POST", headers: { authorization: `Bearer ${mcp.token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })).json() as { result: T }).result;
      const { tools } = await rpc<{ tools: { name: string }[] }>("tools/list");
      const search = await rpc<{ content: { text: string }[] }>("tools/call",
        { name: "tool_search", arguments: { query: "project", limit: 25 } });
      const found = (JSON.parse(search.content[0]!.text) as { tools: { name: string }[] }).tools;
      turn = { listed: tools.map(({ name }) => name), prompt, found: found.map(({ name }) => name) };
    return { text: "Noted." };
  }));
  await gateway.configure("fixture", "sdk: echo");
  /** One message to the CLI runtime. */
  async function send(sessionId?: string) {
    turn = undefined;
    expect((await gateway.send("local", "Status?", { sessionId, clientSendId: sendId("cli") })).status).toBe(202);
    await gateway.waitForIdle("local", sessionId);
    return turn!;
  }
  return { gateway, project, send };
}

const LEAD_TOOLS = ["project_task", "project_memory", "subagent"];

it("gives the Lead on Pi SDK its task, memory and worker tools without a search", async () => {
  const { gateway, project } = await projectWith(orchardTools(false));
  try {
    await gateway.configure("fixture", "");
    const inThread = await offered(gateway, project.sessionId);
    expect(inThread).toEqual(expect.arrayContaining([...LEAD_TOOLS, "tool_search"]));
    expect(inThread).not.toContain("project_list");

    const inMain = await offered(gateway);
    expect(inMain).toEqual(expect.arrayContaining(["subagent", "tool_search"]));
    for (const name of ["project_task", "project_memory", "project_list"]) expect(inMain).not.toContain(name);
    const mainRequest = JSON.stringify(gateway.requests.at(-1));
    expect(mainRequest).toContain("project_list");
    for (const name of ["project_task", "project_memory"]) expect(mainRequest).not.toContain(name);
  } finally {
    await gateway.close();
  }
});

it("lists the Lead's tools directly to a CLI runtime, and changes nothing in Main", async () => {
  const { gateway, project, send } = await cliGateway();
  try {
    const inThread = await send(project.sessionId);
    expect(inThread.listed).toEqual(expect.arrayContaining([...LEAD_TOOLS, "tool_search", "tool_call"]));
    expect(inThread.listed).not.toContain("project_list");

    const inMain = await send();
    expect(inMain.listed).toEqual(expect.arrayContaining(["subagent", "tool_search", "tool_call"]));
    for (const name of ["project_task", "project_memory", "project_list"]) expect(inMain.listed).not.toContain(name);
    // Main has no task or memory tool at all, and its other project tools stay behind the search.
    expect(inMain.found).toContain("project_list");
    for (const name of ["project_task", "project_memory"]) expect(inMain.found).not.toContain(name);
  } finally {
    await gateway.close();
  }
});

it("keeps the Lead's tools in the list of a CLI runtime when the direct tools alone are over the limit", async () => {
  const { gateway, project, send } = await cliGateway({ direct: true });
  try {
    const inThread = await send(project.sessionId);
    expect(inThread.listed).toEqual(expect.arrayContaining([...LEAD_TOOLS, "tool_search", "tool_call"]));
    // The list is full: some of the other direct tools are behind the search.
    expect(inThread.listed.filter((name) => name.startsWith("orchard_tool_")).length).toBeLessThan(60);
    // Outside the thread nothing is pinned: the larger subagent tool moves first.
    expect((await send()).listed).not.toContain("subagent");
  } finally {
    await gateway.close();
  }
});

it("tells the Lead to use Mage's subagent tool and to report what failed, and says nothing of it in Main", async () => {
  const { gateway, project, send } = await cliGateway();
  try {
    const rules = [
      "Start workers only with Mage's subagent tool, never with a subagent or agent tool of the CLI itself.",
      "mcp__mage__subagent or mage__subagent",
      "When project_task, project_memory or subagent fails or is missing, tell the person in the chat what did not happen.",
      "Never say that a task, a rule or a worker exists without a successful tool result.",
    ];
    const inThread = await send(project.sessionId);
    for (const rule of rules) expect(inThread.prompt).toContain(rule);
    const inMain = await send();
    for (const rule of rules) expect(inMain.prompt).not.toContain(rule);
  } finally {
    await gateway.close();
  }
});
