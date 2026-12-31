import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentConfigSchema } from "@mage/shared";
import { afterEach, expect, it } from "vitest";
import { buildDurableSandboxMounts, buildDurableSandboxArgs } from "./launch.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

it.each([
  { writable: false, custom: false, owner: "alice", room: false },
  { writable: true, custom: false, owner: undefined, room: true },
  { writable: false, custom: true, owner: undefined, room: false },
  { writable: true, custom: true, owner: undefined, room: true },
])("scopes Durable bind mounts and masks gateway state ($writable/$custom/$owner/$room)", ({ writable, custom, owner, room }) => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "durable-mount-"));
  homes.push(home);
  const agentDir = path.join(home, "agents", "pilot");
  const workspace = custom ? path.join(home, "custom") : agentDir;
  fs.mkdirSync(workspace, { recursive: true });
  for (const file of ["agent.yaml", "mcp.json", ".env"]) fs.writeFileSync(path.join(workspace, file), "fixture");
  const agent = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true, workspaceWritable: writable },
  });
  const conversationFiles = path.join(home, "conversation-files", "this-audience");
  const roomFiles = room ? path.join(home, "project") : undefined;
  const plan = buildDurableSandboxMounts(agent, { sandbox: { gatewayTransport: "socket" } }, home, {
    conversationFiles, userId: owner, roomFiles,
  });
  const targets = new Map(plan.mounts.map((mount) => [mount.target, { source: mount.source, readonly: mount.readonly }]));
  expect(targets.get("/workspace")).toEqual({ source: workspace, readonly: !writable });
  expect(targets.get("/workspace/data")).toEqual({ source: path.join(workspace, "data"), readonly: false });
  expect(targets.get("/workspace/files")).toEqual({ source: conversationFiles, readonly: false });
  expect(targets.get("/workspace/.env")).toEqual({ source: "/dev/null", readonly: true });
  expect(targets.has("/workspace/agent.yaml")).toBe(writable);
  expect(targets.has("/workspace/mcp.json")).toBe(writable);
  expect(targets.get("/users/alice")).toEqual(owner ? { source: path.join(home, "sessions", "users", "alice"), readonly: false } : undefined);
  expect(targets.get("/project-files")).toEqual(roomFiles ? { source: roomFiles, readonly: true } : undefined);
  for (const dir of ["durable", "uploads", "cron", "dreams"]) {
    if (custom && dir === "uploads") expect(targets.has("/workspace/" + dir)).toBe(false);
    else expect(targets.get("/workspace/" + dir)).toEqual({ source: path.join(home, "run", "durable-sandbox-mask"), readonly: true });
  }
  expect([...targets.keys()]).not.toEqual(expect.arrayContaining(["/sessions"]));
  expect(targets.has("/run/mage")).toBe(false);
  expect(targets.has("/workspace/ipc")).toBe(false);
  expect(fs.existsSync(path.join(workspace, "cron"))).toBe(false);
});

it("launches stdio with the OneCLI proxy and filtered operator env", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "durable-args-"));
  homes.push(home);
  const agent = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace: home, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true, env: { CANARY_LABEL: "pilot", MODEL_API_KEY: "fixture" } },
  });
  const args = buildDurableSandboxArgs(agent, {
    onecli: { enabled: true, mode: "proxy", gatewayUrl: "http://localhost:9000" },
    env: { GATEWAY_URL: "http://gateway:4000", ONECLI_URL: "http://internal-proxy:9000", GLOBAL_LABEL: "global" },
  }, home, []);
  const env = args.flatMap((arg, index) => arg === "--env" ? [args[index + 1]] : []);
  expect(args.slice(0, 3)).toEqual(["run", "-i", "--rm"]);
  expect(args).toContain("--entrypoint");
  expect(env).toEqual(expect.arrayContaining([
    "HTTP_PROXY=http://host.docker.internal:9000", "HTTPS_PROXY=http://host.docker.internal:9000", "CANARY_LABEL=pilot", "GLOBAL_LABEL=global",
  ]));
  expect(env.some((entry) => /^(?:GATEWAY_URL|ONECLI_URL|MODEL_API_KEY)=/.test(entry))).toBe(false);
});

it("refuses a workspace symlink that would bind the gateway home into a conversation", () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "durable-alias-"));
  homes.push(parent);
  const home = path.join(parent, "home");
  const workspace = path.join(parent, "workspace");
  fs.mkdirSync(home);
  fs.symlinkSync(home, workspace);
  const pilot = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true },
  });
  expect(() => buildDurableSandboxMounts(pilot, {}, home, {
    conversationFiles: path.join(home, "conversation-files", "main"),
  })).toThrow("Sandbox workspace overlaps gateway state");
});

it("masks state stored under a custom workspace reached through an agent-directory symlink", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "durable-linked-workspace-"));
  homes.push(home);
  const workspace = path.join(home, "custom");
  fs.mkdirSync(workspace);
  fs.mkdirSync(path.join(home, "agents"));
  fs.symlinkSync(workspace, path.join(home, "agents", "pilot"));
  const pilot = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true },
  });
  const plan = buildDurableSandboxMounts(pilot, {}, home, {
    conversationFiles: path.join(home, "conversation-files", "main"),
  });
  expect(plan.mounts).toEqual(expect.arrayContaining([
    expect.objectContaining({ target: "/workspace/durable", readonly: true }),
    expect.objectContaining({ target: "/workspace/uploads", readonly: true }),
  ]));
});

it("refuses to remount a symlink as a writable workspace's read-only config file", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "durable-config-symlink-"));
  homes.push(home);
  const workspace = path.join(home, "agents", "pilot");
  fs.mkdirSync(workspace, { recursive: true });
  const auth = path.join(home, "auth.json");
  fs.writeFileSync(auth, "{}");
  fs.symlinkSync(auth, path.join(workspace, "mcp.json"));
  const pilot = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true, workspaceWritable: true },
  });
  expect(() => buildDurableSandboxMounts(pilot, {}, home, {
    conversationFiles: path.join(home, "conversation-files", "main"),
  })).toThrow("Sandbox config mount requires a regular file");
});

it("masks the store of an agent whose workspace is inside the mounted one, once for each target", () => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "durable-nested-"));
  homes.push(home);
  const agent = (id: string, workspace: string) => {
    fs.mkdirSync(workspace, { recursive: true });
    return AgentConfigSchema.parse({
      id, name: id, workspace, model: { provider: "openai", model: "fixture" }, sandbox: { enabled: true, durable: true },
    });
  };
  const outer = agent("outer", path.join(home, "work", "outer"));
  const inner = agent("inner", path.join(home, "work", "outer", "team", "inner"));
  const beside = agent("beside", path.join(home, "work", "beside"));
  const plan = buildDurableSandboxMounts(outer, { agents: [outer, inner, beside] }, home, {
    conversationFiles: path.join(home, "conversation-files", "main"),
  });
  const masked = plan.mounts.map((mount) => mount.target).filter((target) => target.endsWith("/durable"));
  expect(masked.sort()).toEqual(["/workspace/durable", "/workspace/team/inner/durable"]);
  expect(plan.directories).toEqual(expect.arrayContaining([
    path.join(outer.workspace, "durable"), path.join(inner.workspace, "durable"),
  ]));
});

it("refuses a workspace inside the gateway uploads folder", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "durable-uploads-"));
  homes.push(home);
  const workspace = path.join(home, "uploads", "other");
  fs.mkdirSync(workspace, { recursive: true });
  const pilot = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true },
  });
  expect(() => buildDurableSandboxMounts(pilot, {}, home, {
    conversationFiles: path.join(home, "conversation-files", "main"),
  })).toThrow("Sandbox workspace overlaps gateway state");
});

it("keeps the uploads folder of the user in an external workspace visible", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "durable-user-uploads-"));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "durable-user-workspace-"));
  homes.push(home, workspace);
  fs.mkdirSync(path.join(workspace, "uploads"));
  const pilot = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true },
  });
  const plan = buildDurableSandboxMounts(pilot, {}, home, {
    conversationFiles: path.join(home, "conversation-files", "main"),
  });
  const targets = plan.mounts.map((mount) => mount.target);
  expect(targets).not.toContain("/workspace/uploads");
  expect(targets).toContain("/workspace/data/human-chat");
});

/** A gateway home with one sandboxed agent, and a project folder outside it. */
function projectFixture(mounts: { host: string; container: string }[] = []) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "durable-project-")));
  homes.push(root);
  const home = path.join(root, "home");
  const workspace = path.join(home, "agents", "pilot");
  const folder = path.join(root, "orchard");
  const shared = path.join(root, "shared");
  const custom = path.join(root, "custom");
  for (const dir of [workspace, folder, shared, custom]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(workspace, ".env"), "fixture");
  const agent = AgentConfigSchema.parse({
    id: "pilot", name: "Pilot", workspace, model: { provider: "openai", model: "fixture" },
    sandbox: { enabled: true, durable: true, workspaceWritable: true, mounts: mounts.map(({ container }) => ({ host: custom, container })) },
  });
  const conversationFiles = path.join(home, "conversation-files", "this-thread");
  const plan = (project: { folder?: string }) => buildDurableSandboxMounts(agent, {
    sandbox: { sharedDir: shared, mountAllowlist: { allowedRoots: [root], blockedPatterns: [] } }, agents: [agent],
  }, home, { conversationFiles, userId: "alice", project });
  return { root, home, workspace, folder, shared, custom, conversationFiles, plan };
}

const targets = (mounts: { source: string; target: string; readonly: boolean }[]) =>
  Object.fromEntries(mounts.map(({ source, target, readonly }) => [target, [source, readonly ? "ro" : "rw"]]));

it("mounts only the project folder, the conversation files and the operator's folders for a project", () => {
  const { folder, shared, custom, conversationFiles, plan } = projectFixture(
    ["/opt/tools", "/workspace", "/workspace/extra", "/project", "/project/extra", "/projects", "/opt/../project/sly"]
      .filter((target) => !target.includes("..")).map((container) => ({ host: "", container })),
  );
  const { mounts, directories } = plan({ folder });
  expect(targets(mounts)).toEqual({
    "/project": [folder, "rw"],
    "/workspace/files": [conversationFiles, "rw"],
    "/shared": [shared, "rw"],
    "/opt/tools": [custom, "ro"],
    "/projects": [custom, "ro"],
  });
  // The gateway creates no folder in the person's folder.
  expect(directories).toEqual([conversationFiles]);
});

it("mounts no project folder for a project without one", () => {
  const { shared, conversationFiles, plan } = projectFixture();
  expect(targets(plan({}).mounts)).toEqual({ "/workspace/files": [conversationFiles, "rw"], "/shared": [shared, "rw"] });
});

it("refuses a project folder that is gone, is now a link, or overlaps gateway data, and creates nothing", () => {
  const { root, home, folder, plan } = projectFixture();
  fs.rmdirSync(folder);
  expect(() => plan({ folder })).toThrow(`The project folder ${folder} does not exist.`);
  expect(fs.existsSync(folder)).toBe(false);
  const other = path.join(root, "quince");
  fs.mkdirSync(other);
  fs.symlinkSync(other, folder);
  expect(() => plan({ folder })).toThrow(`The project folder ${folder} now points to another place.`);
  fs.rmSync(folder);
  fs.symlinkSync(home, folder);
  expect(() => plan({ folder })).toThrow("overlaps the data of Mage or the workspace of an agent");
});
