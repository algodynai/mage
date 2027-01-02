import fs from "node:fs/promises";
import path from "node:path";
import type { Extension, ExtensionContext } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { runCleanupStages, startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-1266: the second seam of the issue's "Testing Decisions", Project Lead setup.
type Options = NonNullable<Parameters<typeof startDurableTestGateway>[0]>;

/** A gateway without the extension started: the tests call the setup call of the `projects` context. */
async function startGateway(options: Options = {}, discovery = "$MAGE_HOME/agents/*") {
  let context!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    ...options,
    extraConfig: { agents: discovery, ...options.extraConfig },
    async startChannels(ctx) {
      const { bindExtensionContext } = await import("../extensions/context.js");
      const { buildInnerApi } = await import("./api.core.js");
      const { setExtensionActivator } = await import("../extensions/registry.js");
      setExtensionActivator(async () => {}, buildInnerApi, buildInnerApi([]));
      context = bindExtensionContext(ctx, { id: "projects" });
    },
  });
  return { gateway, ensure: () => context.ensureProjectLead!(), context: () => context };
}

const agentIds = async () => {
  const { loadConfig } = await import("../config/index.js");
  return loadConfig().agents.map((agent) => agent.id);
};

it("creates project-lead once with the model of an agent and never changes it", async () => {
  const { gateway, ensure, context } = await startGateway();
  try {
    expect(await Promise.all([ensure(), ensure()])).toEqual(["project-lead", "project-lead"]);
    expect(await agentIds()).toEqual(["pilot", "project-lead"]);
    expect(context().getAgent("project-lead")).toMatchObject({
      name: "Project Lead", role: "Leads your projects", avatar: "ribbon:v1:petal:focused:periwinkle",
      model: { provider: "faux", model: "fixture" },
    });
    const yaml = path.join(gateway.home, "agents", "project-lead", "agent.yaml");
    expect(await fs.readFile(yaml, "utf8")).toContain("hiddenFromSidebar: true\n");
    // A person who removes the field keeps the row: a later setup does not put it back.
    await fs.writeFile(yaml, (await fs.readFile(yaml, "utf8")).replace("hiddenFromSidebar: true\n", ""));
    await fs.appendFile(yaml, "description: Mine.\n");
    const changed = await fs.readFile(yaml, "utf8");
    await ensure();
    expect(await fs.readFile(yaml, "utf8")).toBe(changed);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("copies the runtime of an agent that has only sdk in its file", async () => {
  const { gateway, ensure, context } = await startGateway();
  try {
    await fs.writeFile(path.join(gateway.home, "agents", "pilot", "agent.yaml"), "id: pilot\nname: pilot\nsdk: codex\n");
    (await import("../config/index.js")).reloadConfig();
    await ensure();
    expect(context().getAgent("project-lead")).toMatchObject({ sdk: "codex", model: { model: context().getAgent("pilot")!.model.model } });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("does not create a deleted project-lead again, nor take a folder or an ID that is in use", async () => {
  const { gateway, ensure } = await startGateway();
  try {
    const folder = path.join(gateway.home, "agents", "project-lead");
    await fs.mkdir(folder);
    await expect(ensure()).rejects.toThrow("already uses");
    expect(await fs.readdir(folder)).toEqual([]);
    await fs.rmdir(folder);
    await fs.mkdir(path.join(gateway.home, "trash", "agents", "project-lead-2026-01-01T00-00-00-000Z"), { recursive: true });
    await expect(ensure()).rejects.toThrow("was deleted");
    expect(await agentIds()).toEqual(["pilot"]);
    expect(await fs.readdir(path.join(gateway.home, "agents"))).toEqual(["pilot"]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("fails with the reason when the discovery rules refuse the folder", async () => {
  const { gateway, ensure } = await startGateway({}, "$MAGE_HOME/agents/pilot");
  try {
    await expect(ensure()).rejects.toThrow("discovery rules");
    expect(await agentIds()).toEqual(["pilot"]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("is Private on a multi-user gateway, and waits for a superadmin", async () => {
  const { gateway, ensure } = await startGateway({ multiUser: true, extraConfig: { extensions: { multiUser: {
    enabled: true, autoApprove: true, emailAndPassword: { enabled: true }, sessionSecret: "fixture-session-secret-for-durable-tests",
  } } } });
  try {
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    const db = getMultiUserRuntime()!.db;
    db.prepare("UPDATE user SET role = 'user'").run();
    await expect(ensure()).rejects.toThrow("superadmin");
    db.prepare("UPDATE user SET role = 'superadmin' WHERE id = ?").run(gateway.accountId("alice"));
    await ensure();
    const sees = async (user: "alice" | "bob") => JSON.stringify(await (await gateway.request(user, "/api/agents")).json()).includes("project-lead");
    expect(await sees("alice")).toBe(true);
    expect(await sees("bob")).toBe(false);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("is set up without a restart when a config change turns Projects on", async () => {
  const gateway = await startDurableTestGateway({
    extraConfig: { agents: "$MAGE_HOME/agents/*" },
    // The scripted model calls project_create without tool_search.
    extraYaml: "toolDeferral: { enabled: false }",
    async startChannels(ctx) {
      const { bindExtensionContext } = await import("../extensions/context.js");
      const { buildInnerApi } = await import("./api.core.js");
      const { setExtensionActivator } = await import("../extensions/registry.js");
      const started = new Set<Extension>();
      setExtensionActivator(async (extension) => {
        started.add(extension);
        await extension.start(bindExtensionContext(ctx, extension));
      }, buildInnerApi, buildInnerApi([]));
      return () => runCleanupStages(...[...started].reverse().map((extension) => () => extension.stop()));
    },
  });
  try {
    const file = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(file, "utf8")) as { extensions?: object };
    await fs.writeFile(file, JSON.stringify({ ...config, extensions: { ...config.extensions, projects: { root: "~/old" } } }));
    const { reloadAfterExtensionWrite } = await import("../extensions/reload.js");
    const { isExtensionLoaded } = await import("../extensions/registry.js");
    await reloadAfterExtensionWrite();
    expect(isExtensionLoaded("projects")).toBe(false);
    await fs.writeFile(file, JSON.stringify({ ...config, extensions: { ...config.extensions, projects: { enabled: true } } }));
    await reloadAfterExtensionWrite();
    expect(isExtensionLoaded("projects")).toBe(true);
    await vi.waitFor(async () => expect(await agentIds()).toContain("project-lead"), { timeout: 10_000 });

    gateway.script({ tool: "project_create", id: "create", args: { title: "Orchard" } }, "Done.");
    expect((await gateway.send("local", "Go.", { clientSendId: "create" })).status).toBe(202);
    await gateway.waitForIdle("local");
    expect(gateway.requests.at(-1)?.messages).toContainEqual(expect.objectContaining({
      role: "toolResult", toolCallId: "create", isError: false,
      content: [{ type: "text", text: expect.stringContaining('"leadAgentId":"project-lead"') }],
    }));
  } finally {
    await gateway.close();
  }
}, 30_000);

it("copies an sdk agent that names a model and no provider", async () => {
  const { gateway, ensure, context } = await startGateway();
  try {
    await fs.writeFile(path.join(gateway.home, "agents", "pilot", "agent.yaml"), "id: pilot\nname: pilot\nsdk: codex\nmodel: { model: fixture-cli }\n");
    (await import("../config/index.js")).reloadConfig();
    await ensure();
    expect(context().getAgent("project-lead")).toMatchObject({ sdk: "codex", model: { model: "fixture-cli" } });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("creates project-lead when only another folder holds its creation request", async () => {
  const { gateway, ensure } = await startGateway();
  try {
    await ensure();
    // A person moves Project Lead to another ID by hand: the folder keeps the request ID of the setup.
    const agents = path.join(gateway.home, "agents");
    await fs.rename(path.join(agents, "project-lead"), path.join(agents, "moved"));
    const yaml = path.join(agents, "moved", "agent.yaml");
    await fs.writeFile(yaml, (await fs.readFile(yaml, "utf8")).replace("id: project-lead", "id: moved"));
    (await import("../config/index.js")).reloadConfig();
    expect(await ensure()).toBe("project-lead");
    expect(await agentIds()).toEqual(["moved", "pilot", "project-lead"]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("starts the setup after the current extension operation ends", async () => {
  const { gateway, ensure } = await startGateway();
  try {
    const { withExtensionMutation } = await import("../extensions/registry.js");
    let setup!: Promise<string>;
    await withExtensionMutation(async () => {
      setup = ensure();
      // Long enough for a setup that does not wait to write the folder.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(await fs.readdir(path.join(gateway.home, "agents"))).toEqual(["pilot"]);
    });
    expect(await setup).toBe("project-lead");
    expect(await agentIds()).toEqual(["pilot", "project-lead"]);
  } finally {
    await gateway.close();
  }
}, 30_000);
