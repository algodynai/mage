import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { call, lead, newProject, startGateway, type Gateway, type Lead, type User } from "../test-utils/projects-gateway.js";

// ALG-1298: the main seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
const start = (options: Parameters<typeof startGateway>[0] = {}) => startGateway({ dropReports: true, ...options, triggers: true });

const json = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

type Added = { trigger: { id: string; webhook?: string; state: string } };

async function trigger(gateway: Gateway, project: Lead, args: object, user: User = "local") {
  const result = await lead(gateway, project, args, { user, tool: "project_trigger" });
  expect(result.isError, result.text).toBe(false);
  return (result.value() as unknown as Added).trigger;
}
const addWebhook = (gateway: Gateway, project: Lead, user: User = "local") =>
  trigger(gateway, project, { action: "add", kind: "webhook", label: "PR check failed", instruction: "Look." }, user);
const addSchedule = (gateway: Gateway, project: Lead, args: object, user: User = "local") =>
  trigger(gateway, project, { action: "add", kind: "schedule", label: "Daily 08:00", instruction: "Look.", ...args }, user);
const daily = { cron: "0 8 * * *", tz: "UTC" };

const webhookPath = (name: string) => `/api/agents/pilot/webhooks/${name}`;
async function patchWebhook(gateway: Gateway, name: string, body: object, user: User = "local") {
  const response = await gateway.request(user, webhookPath(name), json("PATCH", body));
  expect(response.status, await response.text()).toBe(200);
}
const approve = (gateway: Gateway, name: string, user: User = "local") =>
  patchWebhook(gateway, name, { enabled: true, signingSecret: "lin_wh_invented_for_tests" }, user);

type Item = { type: string; id: string; title: string; pills?: { icon: string; text: string }[]; tasks?: { total: number } };
const sidebar = async (gateway: Gateway, user: User = "local") =>
  (await gateway.request(user, "/api/me/sidebar-extensions")).text();
const itemOf = async (gateway: Gateway, project: Lead, user: User = "local") =>
  (JSON.parse(await sidebar(gateway, user)) as { extensions: { id: string; items: Item[] }[] })
    .extensions.find(({ id }) => id === "projects")!.items.find(({ id }) => id === project.id)!;
const pills = async (gateway: Gateway, project: Lead, user: User = "local") => (await itemOf(gateway, project, user)).pills;

const hook = { icon: "webhook", text: "PR check failed" };
const schedule = { icon: "calendar-clock", text: "Daily 08:00" };

it("gives a project the pills of its triggers that are on, the oldest first", async () => {
  const gateway = await start();
  try {
    const project = await newProject(gateway);
    expect(await pills(gateway, project)).toBeUndefined();
    const webhook = await addWebhook(gateway, project);
    // It waits for approval.
    expect(await pills(gateway, project)).toBeUndefined();
    const nightly = await addSchedule(gateway, project, daily);
    expect(await pills(gateway, project)).toEqual([schedule]);
    await approve(gateway, webhook.webhook!);
    expect(await pills(gateway, project)).toEqual([hook, schedule]);
    await trigger(gateway, project, { action: "pause", trigger: nightly.id });
    expect(await pills(gateway, project)).toEqual([hook]);
    await patchWebhook(gateway, webhook.webhook!, { enabled: false });
    expect(await pills(gateway, project)).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);

/** The "sidebar changed" signals that one person gets from now on. */
async function listen(gateway: Gateway, user: User = "local") {
  const socket = await gateway.socket(user);
  socket.send({ type: "subscribeStatus" });
  await socket.flush();
  let seen = 0;
  const count = () => socket.events.filter((event) => event.type === "sidebar_changed").length;
  return {
    /** Waits for a new signal. */
    async signal() {
      await vi.waitFor(() => expect(count()).toBeGreaterThan(seen), { timeout: 10_000 });
      seen = count();
    },
    async quiet() {
      await socket.flush();
      expect(count() - seen).toBe(0);
    },
    async clear() {
      await socket.flush();
      seen = count();
    },
  };
}

it("sends the signal after each change of project_trigger, and none after its list", async () => {
  const gateway = await start();
  try {
    const project = await newProject(gateway);
    const page = await listen(gateway);
    // A webhook trigger: its pause and resume change only the record, so no other source sends a signal.
    const webhook = await addWebhook(gateway, project);
    await page.signal();
    for (const action of ["pause", "resume", "remove"]) {
      await page.clear();
      await trigger(gateway, project, { action, trigger: webhook.id });
      await page.signal();
    }
    await page.clear();
    await lead(gateway, project, { action: "list" }, { tool: "project_trigger" });
    await page.quiet();
  } finally {
    await gateway.close();
  }
}, 90_000);

const makeSuperadmin = async (gateway: Gateway, user: User) => {
  const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
  getMultiUserRuntime()!.db.prepare("UPDATE user SET role = ? WHERE id = ?").run("superadmin", gateway.accountId(user));
};

it("sends the signal to the owner when a webhook of a project is approved, changed or deleted on its page", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await makeSuperadmin(gateway, "bob");
    const project = await newProject(gateway, "Kiln", "bob");
    const webhook = await addWebhook(gateway, project, "bob");
    const owner = await listen(gateway, "bob");
    const other = await listen(gateway, "carol");

    await approve(gateway, webhook.webhook!, "bob");
    await owner.signal();
    expect(await pills(gateway, project, "bob")).toEqual([hook]);
    await other.quiet();

    // Team now: no owner, so everyone gets the signal, which has no data.
    await patchWebhook(gateway, webhook.webhook!, { credentialMode: "team" }, "bob");
    await owner.signal();
    await other.signal();
    expect(await pills(gateway, project, "bob")).toBeUndefined();

    await owner.clear();
    await other.clear();
    expect((await gateway.request("bob", webhookPath(webhook.webhook!), { method: "DELETE" })).status).toBe(200);
    await owner.signal();
    await other.signal();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("sends the signal of a deleted webhook to its owner only", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await makeSuperadmin(gateway, "bob");
    const project = await newProject(gateway, "Kiln", "bob");
    const webhook = await addWebhook(gateway, project, "bob");
    const owner = await listen(gateway, "bob");
    const other = await listen(gateway, "carol");
    expect((await gateway.request("bob", webhookPath(webhook.webhook!), { method: "DELETE" })).status).toBe(200);
    await owner.signal();
    await other.quiet();
  } finally {
    await gateway.close();
  }
}, 90_000);

const script = async (gateway: Gateway, name: string, body: string) => {
  const dir = path.join(gateway.home, "agents", "pilot", "scripts");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
};
const jobOf = async (gateway: Gateway, user: User = "local") =>
  ((await (await gateway.request(user, "/api/schedules")).json()) as { id: string }[])[0]!;

it("sends the signal to the owner after a pause and a remove in the Jobs panel", async () => {
  const gateway = await start({ multiUser: true });
  try {
    await makeSuperadmin(gateway, "bob");
    const project = await newProject(gateway, "Kiln", "bob");
    await addSchedule(gateway, project, daily, "bob");
    const { id } = await jobOf(gateway, "bob");
    const owner = await listen(gateway, "bob");
    const other = await listen(gateway, "carol");
    expect((await gateway.request("bob", `/api/schedules/pilot/${id}`, json("PATCH", { enabled: false }))).status).toBe(200);
    await owner.signal();
    expect(await pills(gateway, project, "bob")).toBeUndefined();
    await owner.clear();
    expect((await gateway.request("bob", `/api/schedules/pilot/${id}`, { method: "DELETE" })).status).toBe(200);
    await owner.signal();
    await other.quiet();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("sends the signal when a one-time schedule is over, also when its script keeps the project asleep", async () => {
  const gateway = await start();
  try {
    const project = await newProject(gateway);
    await script(gateway, "check.sh", `echo '{"wakeAgent": false}'`);
    await addSchedule(gateway, project, { label: "Once", runAt: new Date(Date.now() + 5_000).toISOString(), script: "scripts/check.sh" });
    expect(await pills(gateway, project)).toEqual([{ icon: "calendar-clock", text: "Once" }]);
    const page = await listen(gateway);
    const calls = gateway.callCount();
    await page.signal();
    expect(await pills(gateway, project)).toBeUndefined();
    expect(gateway.callCount()).toBe(calls);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("sends the signal when the project refuses the tick of a one-time schedule", async () => {
  const gateway = await start();
  try {
    const project = await newProject(gateway);
    await addSchedule(gateway, project, { runAt: new Date(Date.now() + 3_600_000).toISOString() });
    const { id } = await jobOf(gateway);
    await call(gateway, "project_archive", { project: project.id });
    const page = await listen(gateway);
    expect((await gateway.request("local", `/api/schedules/pilot/${id}/run`, { method: "POST" })).status).toBe(202);
    await page.signal();
  } finally {
    await gateway.close();
  }
}, 90_000);

it("takes away only the pills for a broken triggers.json, and keeps them for a broken tasks.json", async () => {
  const gateway = await start();
  try {
    const project = await newProject(gateway);
    const other = await newProject(gateway, "Kiln");
    await addSchedule(gateway, project, daily);
    await addSchedule(gateway, other, daily);
    await lead(gateway, project, { action: "add", title: "Gate" }, { tool: "project_task" });
    const file = (name: string) => path.join(gateway.home, "extensions", "projects", project.id, name);
    const triggers = await fs.readFile(file("triggers.json"), "utf8");
    await fs.writeFile(file("triggers.json"), "not json");
    expect(await itemOf(gateway, project)).toMatchObject({ tasks: { total: 1 } });
    expect(await pills(gateway, project)).toBeUndefined();
    expect(await pills(gateway, other)).toEqual([schedule]);
    await fs.writeFile(file("triggers.json"), triggers);
    await fs.writeFile(file("tasks.json"), "not json");
    expect(await pills(gateway, project)).toEqual([schedule]);
    expect(await itemOf(gateway, project)).not.toHaveProperty("tasks");
  } finally {
    await gateway.close();
  }
}, 90_000);

it("gives another person no label or kind, and hides a folder path from a person who cannot choose folders", async () => {
  const gateway = await start({ multiUser: true });
  try {
    const { reloadAfterExtensionWrite } = await import("../extensions/reload.js");
    const setRights = async (chooseFolder: string) => {
      const file = path.join(gateway.home, "mage.json");
      const config = JSON.parse(await fs.readFile(file, "utf8"));
      Object.assign(config.extensions.projects, { use: "anyone", chooseFolder });
      await fs.writeFile(file, JSON.stringify(config));
      await reloadAfterExtensionWrite();
    };
    await setRights("anyone");
    const project = await newProject(gateway, "Kiln", "bob");
    await addSchedule(gateway, project, daily, "bob");
    await addSchedule(gateway, project, { ...daily, label: "Check /srv/orchard" }, "bob");
    expect(await pills(gateway, project, "bob")).toEqual([schedule, { icon: "calendar-clock", text: "Check /srv/orchard" }]);
    await setRights("admin");
    const own = await pills(gateway, project, "bob");
    expect(own?.[0]).toEqual(schedule);
    expect(JSON.stringify(own)).not.toContain("/srv/orchard");
    const others = await sidebar(gateway, "carol");
    for (const secret of ["Daily 08:00", "calendar-clock", "Kiln"]) expect(others).not.toContain(secret);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("sends the signal when the scheduler is switched on again and turns off a one-time schedule that is past", async () => {
  const gateway = await start();
  try {
    const { reloadAfterExtensionWrite } = await import("../extensions/reload.js");
    const { getScheduler } = await import("@mage/extension-scheduler");
    const switchScheduler = async (enabled: boolean) => {
      const file = path.join(gateway.home, "mage.json");
      const config = JSON.parse(await fs.readFile(file, "utf8"));
      config.extensions.scheduler = { enabled };
      await fs.writeFile(file, JSON.stringify(config));
      await reloadAfterExtensionWrite();
      await getScheduler().applySwitch();
    };
    const project = await newProject(gateway);
    const runAt = Date.now() + 5_000;
    await addSchedule(gateway, project, { runAt: new Date(runAt).toISOString() });
    await switchScheduler(false);
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(runAt + 500), { timeout: 10_000 });
    const page = await listen(gateway);
    await switchScheduler(true);
    await page.signal();
    expect(await pills(gateway, project)).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);
