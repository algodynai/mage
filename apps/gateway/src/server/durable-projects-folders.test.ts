// ALG-1295: the main seam of the issue's "Testing Decisions" (accepted by Pom on 2026-12-31).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { fakeWorker, newProject, startGateway, startWorker, touch, type Gateway, type User } from "../test-utils/projects-gateway.js";

// The drives of the computer differ, and CI has none. A test can give its own drive folder.
const fixture = vi.hoisted(() => ({ drives: undefined as string[] | undefined }));
vi.mock("../../../../packages/extensions/projects/src/workspace.js", async (original) => {
  const workspace = await original<typeof import("../../../../packages/extensions/projects/src/workspace.js")>();
  return { ...workspace, localSystem: () => ({ ...workspace.localSystem(), ...(fixture.drives && { drives: fixture.drives }) }) };
});

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  fixture.drives = undefined;
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

/** An invented Home with invented folders. The folder picker reads the Home of the gateway. */
async function inventHome(...folders: string[]) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mage-picker-")));
  roots.push(root);
  const home = path.join(root, "home");
  await Promise.all(["", ...folders].map((folder) => fs.mkdir(path.join(home, folder), { recursive: true })));
  vi.stubEnv("HOME", home);
  return { root, home };
}
const get = async (gateway: Gateway, query = "", user: User = "local", address = "/api/projects/folders") => {
  const response = await gateway.request(user, address + query);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
};
const post = (gateway: Gateway, url: string, body: object, user: User = "local") => gateway.request(user, url, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body),
});
const everything = async (folder: string) => (await fs.readdir(folder, { recursive: true })).sort();

it("gives recent folders of runs and projects, browse and search, and writes nothing", async () => {
  const gateway = await startGateway();
  try {
    await gateway.setDurableMode("local", true);
    const { home } = await inventHome("code/billing", "code/garden", "code/notes");
    execFileSync("git", ["init", "-q", "-b", "main", path.join(home, "code/billing")]);
    await fakeWorker(gateway);

    const project = await newProject(gateway);
    const made = await post(gateway, "/api/projects", { title: "Design QA", lead: "pilot", folder: "~/code/garden" });
    expect(made.status).toBe(200);
    // A worker of a project without a folder runs in the agent workspace, so it gives no row.
    await startWorker(gateway, project, "worker-plain");
    const run = await post(gateway, "/api/subagents", {
      agentId: "pilot", cli: "codex", cwd: path.join(home, "code/billing"), prompt: "worker-bill", label: "worker-bill",
    });
    expect(run.status).toBeLessThan(300);
    await Promise.all([touch(gateway, "release-worker-plain"), touch(gateway, "release-worker-bill")]);
    const before = await everything(home);

    const start = await get(gateway);
    expect(start.status).toBe(200);
    expect(start.body.recent).toEqual([
      { path: "~/code/billing", git: true, by: expect.any(String), at: expect.any(String) },
      { path: "~/code/garden", by: "Design QA", at: expect.any(String) },
    ]);
    expect((start.body.places as object[])[0]).toEqual({ path: "~" });
    expect((await get(gateway, "?path=~%2Fcode%2Fgarden")).body)
      .toEqual({ path: "~/code/garden", found: true, project: "Design QA", folders: [] });
    expect((await get(gateway, "?path=~")).body).toMatchObject({ path: "~", folders: [{ path: "~/code" }] });
    expect((await get(gateway, "?search=ill&path=~%2Fcode")).body).toEqual({ folders: [{ path: "~/code/billing", git: true }] });
    expect((await get(gateway, "?path=code")).status).toBe(400);
    expect(await everything(home)).toEqual(before);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("keeps the two rules, the recent folders of each person, and refuses a view as another person", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { home } = await inventHome("shared/alice-repo", "shared/bob-repo");
    const admin = (query = "", user: User = "alice") => get(gateway, query, user, "/api/admin/projects/folders");
    const settings = (body: object) => gateway.request("alice", "/api/admin/projects", {
      method: "PUT", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" }, body: JSON.stringify(body),
    });
    const noChoice = { status: 403, body: { error: "You cannot choose folders on this gateway." } };
    await gateway.setDurableMode("alice", true);
    await gateway.setDurableMode("bob", true);

    // A member: no folder from either address.
    expect(await get(gateway, "?path=~", "carol")).toEqual(noChoice);
    expect(await admin("?path=~", "carol")).toEqual({ status: 403, body: { error: "forbidden" } });

    // Two people with the folder right. Each has one project and one run.
    expect((await settings({ use: "anyone", chooseFolder: "anyone" })).status).toBe(200);
    await fakeWorker(gateway);
    for (const user of ["alice", "bob"] as const) {
      await fs.mkdir(path.join(home, `runs/${user}`), { recursive: true });
      expect((await post(gateway, "/api/projects",
        { title: `${user} secret`, lead: "pilot", folder: `~/shared/${user}-repo` }, user)).status).toBe(200);
      expect((await post(gateway, "/api/subagents",
        { agentId: "pilot", cli: "codex", cwd: path.join(home, `runs/${user}`), prompt: `worker-${user}`, label: `worker-${user}` }, user)).status)
        .toBeLessThan(300);
      await touch(gateway, `release-worker-${user}`);
    }
    const bob = await get(gateway, "", "bob");
    expect((bob.body.recent as { path: string }[]).map((row) => row.path).sort()).toEqual(["~/runs/bob", "~/shared/bob-repo"]);
    expect(JSON.stringify(bob.body)).not.toContain("alice");
    expect((await get(gateway, "?path=~/shared/alice-repo", "bob")).body)
      .toEqual({ path: "~/shared/alice-repo", found: true, folders: [] });
    expect((await admin()).body.recent).toHaveLength(2);

    // With `chooseFolder: "off"`, the superadmin keeps the settings address only.
    expect((await settings({ chooseFolder: "off" })).status).toBe(200);
    expect(await get(gateway, "", "alice")).toEqual(noChoice);
    expect((await admin("?path=~")).status).toBe(200);

    // A view as another person: both addresses refuse.
    expect((await settings({ chooseFolder: "anyone" })).status).toBe(200);
    expect((await post(gateway, "/api/admin/impersonate/start", { targetUserId: gateway.accountId("bob") }, "alice")).status).toBe(204);
    const viewing = { status: 403, body: { error: "You cannot choose folders while you view Mage as another person." } };
    expect(await get(gateway, "", "alice")).toEqual(viewing);
    expect((await admin()).status).toBe(403);
  } finally {
    await gateway.close();
  }
}, 120_000);

it("takes each ~ form of the picker at the create and in the settings", async () => {
  const gateway = await startGateway({ multiUser: true });
  try {
    const { root, home } = await inventHome("chosen/inner", "projects");
    await fs.symlink(home, path.join(root, "door"));
    vi.stubEnv("HOME", path.join(root, "door"));
    const put = (projectsFolder: string) => gateway.request("alice", "/api/admin/projects", {
      method: "PUT", headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
      body: JSON.stringify({ projectsFolder }),
    });
    await gateway.setDurableMode("alice", true);
    const row = (await get(gateway, "?path=~/chosen", "alice")).body.folders as { path: string }[];
    expect(row).toEqual([{ path: "~/chosen/inner" }]);
    const made = await post(gateway, "/api/projects", { title: "Orchard", lead: "pilot", folder: row[0]!.path }, "alice");
    expect(await made.json()).toMatchObject({ projectDir: path.join(home, "chosen/inner") });
    const saved = await put("~/projects");
    expect([saved.status, (await saved.json() as { projectsFolder: string }).projectsFolder]).toEqual([200, path.join(home, "projects")]);
    // `~` alone is Home.
    expect(await (await put("~")).json()).toMatchObject({ projectsFolder: home });
  } finally {
    await gateway.close();
  }
}, 120_000);

it("answers the start at the deadline when the run files do not answer", async () => {
  const gateway = await startGateway();
  try {
    await gateway.setDurableMode("local", true);
    const { root } = await inventHome();
    await fs.mkdir(path.join(root, "drives", "Archive"), { recursive: true });
    fixture.drives = [path.join(root, "drives")];
    const places = [{ path: "~" }, { path: path.join(root, "drives", "Archive") }];
    // A run file on a disk that hangs: a pipe that nothing writes to.
    const run = path.join(process.env.MAGE_HOME!, "sessions", "subagents", "runs", "stuck");
    await fs.mkdir(run, { recursive: true });
    const pipe = path.join(run, "config.json");
    execFileSync("mkfifo", [pipe]);
    // A process releases the pipe, because hung reads can keep all file threads of this process.
    const release = setTimeout(() => spawn("sh", ["-c", `echo null > "${pipe}"`]), 9000);
    const started = Date.now();
    const requests = Array.from({ length: 5 }, () => get(gateway));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    // Other file reads of the gateway process still run: the hung history reads do not take all threads.
    const other = await Promise.race([
      fs.readdir(root).then(() => "read"), new Promise((resolve) => setTimeout(() => resolve("stalled"), 2000)),
    ]);
    const answers = await Promise.all(requests);
    const answer = answers[0]!;
    const took = Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, Math.max(9500 - took, 0)));
    clearTimeout(release);
    expect(other).toBe("read");
    expect(answers).toEqual(Array(5).fill(answer));
    expect(answer).toEqual({ status: 200, body: { recent: [], places } });
    expect(took).toBeLessThan(7000);
  } finally {
    await gateway.close();
  }
}, 45_000);
