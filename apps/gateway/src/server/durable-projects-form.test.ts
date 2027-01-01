import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { startGateway, type Gateway, type User } from "../test-utils/projects-gateway.js";

// ALG-1269: the main seam of the issue's "Testing Decisions" (Pom: "the spec and the split are accepted as groomed").
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const options = async (gateway: Gateway, user: User = "local") => {
  const response = await gateway.request(user, "/api/projects/new");
  return { status: response.status, body: await response.json() as { chooseFolder?: boolean; leads?: { id: string; name: string }[]; error?: string } };
};
const create = async (gateway: Gateway, body: object, user: User = "local", origin = "http://localhost:3000") => {
  const response = await gateway.request(user, "/api/projects", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as { id?: string; leadAgentId?: string; projectDir?: string; error?: string } };
};
const faux = { provider: "faux", model: "fixture" };

it("offers Project Lead first and each agent that can lead", async () => {
  const gateway = await startGateway({ additionalAgents: [
    { id: "amber", model: faux },
    { id: "quiet", model: faux, extraYaml: "extensions: { projects: { enabled: false } }" },
    { id: "boxed", model: faux, extraYaml: "sandbox: { enabled: true }" },
    { id: "other", model: faux, extraYaml: "sdk: claude-code\nsandbox: { enabled: true, durable: true }" },
  ] });
  try {
    await gateway.setDurableMode("local", true);
    const { status, body } = await options(gateway);
    expect(status).toBe(200);
    expect(body.chooseFolder).toBe(true);
    expect(body.leads!.map(({ id }) => id)).toEqual(["project-lead", "amber", "pilot"]);
    expect(body.leads![0]).toEqual({ id: "project-lead", name: "Project Lead" });
  } finally {
    await gateway.close();
  }
}, 60_000);

it("creates the project that project_list of the person shows, and refuses a wrong body, origin and folder", async () => {
  const gateway = await startGateway();
  try {
    await gateway.setDurableMode("local", true);
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mage-form-")));
    roots.push(root);
    const folder = path.join(root, "orchard");

    expect((await create(gateway, { title: "Orchard", lead: "pilot", folder }, "local", "https://evil.test")).status).toBe(403);
    expect((await create(gateway, { title: "x".repeat(121), lead: "pilot" })).body.error).toBe("Give a name of 1 to 120 characters.");
    expect((await create(gateway, { title: "Orchard" })).status).toBe(400);
    const inHome = await create(gateway, { title: "Orchard", lead: "nobody", folder });
    expect(inHome).toEqual({ status: 400, body: { error: 'You cannot use the agent "nobody" as lead. Choose another lead.' } });
    await expect(fs.stat(folder)).rejects.toThrow();

    await fs.writeFile(path.join(root, "notes"), "");
    const beneath = path.join(root, "notes", "repo");
    expect(await create(gateway, { title: "Orchard", lead: "pilot", folder: beneath }))
      .toEqual({ status: 400, body: { error: `Mage cannot create the folder ${beneath.replace(/^\/var/, "/private/var")}. Choose another folder.` } });

    const made = await create(gateway, { title: "Orchard", lead: "project-lead", folder });
    expect(made).toMatchObject({ status: 200, body: { leadAgentId: "project-lead", title: "Orchard", projectDir: folder } });
    expect((await fs.stat(folder)).isDirectory()).toBe(true);
    const registry = await fs.readFile(path.join(gateway.home, "extensions", "projects", "registry.json"), "utf8");
    expect(registry).toContain(made.body.id);
    const sidebar = await (await gateway.request("local", "/api/me/sidebar-extensions")).json() as
      { extensions: { id: string; items: { id: string; thread: { agentId: string } }[] }[] };
    expect(sidebar.extensions.find(({ id }) => id === "projects")!.items.filter(({ id }) => id !== "all").map((item) => [item.id, item.thread.agentId]))
      .toEqual([[made.body.id, "project-lead"]]);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("asks for Natural conversations", async () => {
  const gateway = await startGateway({ enableDurableMode: false });
  try {
    await gateway.setDurableMode("local", false);
    const refusal = { status: 403, body: { error: "Turn on Natural conversations on this gateway to start a project." } };
    expect(await options(gateway)).toEqual(refusal);
    expect(await create(gateway, { title: "Orchard", lead: "pilot" })).toEqual(refusal);
  } finally {
    await gateway.close();
  }
}, 60_000);

it("gives a team member only sandboxed leads and a folder that Mage makes, and signals each change of the rights", async () => {
  const gateway = await startGateway({ multiUser: true, additionalAgents: [
    { id: "boxed", model: faux, extraYaml: "sandbox: { enabled: true, durable: true }" },
  ] });
  try {
    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    const { onSidebarChanged } = await import("../extensions/sidebar.js");
    await gateway.setDurableMode("carol", true);
    const settings = (body: object) => gateway.request("alice", "/api/admin/projects", {
      method: "PUT", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body),
    });
    const flag = async () => {
      const body = await (await gateway.request("carol", "/api/me/sidebar-extensions")).json() as { extensions: { id: string; newProject?: boolean }[] };
      return body.extensions.find(({ id }) => id === "projects")!.newProject;
    };
    const refused = { status: 403, body: { error: "You cannot use Projects now. Ask an admin for access." } };
    expect(await flag()).toBe(false);
    expect(await options(gateway, "carol")).toEqual(refused);
    expect(await create(gateway, { title: "Orchard", lead: "boxed" }, "carol")).toEqual(refused);

    let signals = 0;
    const stop = onSidebarChanged((userId) => { if (!userId) signals++; });
    expect((await settings({ use: "anyone" })).status).toBe(200);
    expect((await options(gateway, "carol")).body.error).toBe("You cannot create a project yet. Ask a superadmin to set the Projects folder.");
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mage-form-")));
    roots.push(root);
    expect((await settings({ projectsFolder: root })).status).toBe(200);
    expect(await flag()).toBe(true);
    expect((await settings({ chooseFolder: "off" })).status).toBe(200);
    expect(signals).toBe(3);
    stop();

    const offered = await options(gateway, "carol");
    expect(offered).toEqual({ status: 200, body: { chooseFolder: false, leads: [{ id: "boxed", name: expect.any(String) }] } });

    // A private agent of another person and an unknown agent give the same answer.
    getMultiUserRuntime()!.forks!.reservePrivate("pilot", gateway.accountId("alice"));
    const hidden = await create(gateway, { title: "Orchard", lead: "pilot" }, "carol");
    const unknown = await create(gateway, { title: "Orchard", lead: "nobody" }, "carol");
    expect(hidden.body.error).toBe('You cannot use the agent "pilot" as lead. Choose another lead.');
    expect(unknown.body.error).toBe('You cannot use the agent "nobody" as lead. Choose another lead.');
    expect((await create(gateway, { title: "Orchard", lead: "project-lead" }, "carol")).body.error).toContain("has no sandbox");

    const withFolder = await create(gateway, { title: "Orchard", lead: "boxed", folder: path.join(root, "mine") }, "carol");
    expect(withFolder).toEqual({ status: 400, body: { error: "You cannot choose the folder of a project. Create it with a title only." } });
    expect(await fs.readdir(root)).toEqual([]);

    const made = await create(gateway, { title: "Orchard", lead: "boxed" }, "carol");
    expect(made.status).toBe(200);
    expect(JSON.stringify([offered, made, hidden, withFolder])).not.toContain(root);
    expect((await fs.readdir(root)).length).toBe(1);
  } finally {
    await gateway.close();
  }
}, 90_000);
