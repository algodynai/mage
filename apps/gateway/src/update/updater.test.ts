import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { git, makeWorld } from "./updater.fixture.js";

// Updater module seam from the Testing Decisions of ALG-1239.
let world: ReturnType<typeof makeWorld>;
beforeEach(() => { world = makeWorld(); });
afterEach(() => world.remove());

it("reports the latest release and keeps the answer for four hours", async () => {
  world.release("1.1.0");
  const updater = world.updater();
  const [first, second] = await Promise.all([updater.status(), updater.status()]);
  expect(first).toEqual({
    current: "1.0.0", selfUpdate: true, available: true, phase: "idle", workingAgents: [], busy: false,
    latest: { version: "1.1.0", notesUrl: "https://example.test/notes/v1.1.0" },
  });
  expect(second).toEqual(first);
  await updater.status();
  expect(world.state.checks).toBe(1);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 4 * 3_600_000 + 1 });
  await updater.status();
  vi.useRealTimers();
  expect(world.state.checks).toBe(2);
});

it("asks for no release while the host manages updates, and refuses to start", async () => {
  world.state.selfUpdate = false;
  const updater = world.updater();
  expect(await updater.status()).toEqual({
    current: "1.0.0", selfUpdate: false, available: false, phase: "idle", workingAgents: [], busy: false,
  });
  await expect(updater.start()).rejects.toMatchObject({ code: "managed_by_host" });
  expect(world.state.checks).toBe(0);
});

it("answers without the latest release when the check fails", async () => {
  world.state.offline = true;
  const status = await world.updater().status();
  expect(status.latest).toBeUndefined();
  expect(status.available).toBe(false);
});

it("refuses a start that could lose work, and changes nothing", async () => {
  world.release("1.1.0");
  const head = world.head();
  world.state.latest = "1.0.0";
  await expect(world.updater().start()).rejects.toMatchObject({ code: "no_update" });
  world.state.latest = "1.1.0";
  await expect(world.updater("1.0.0", { checkout: undefined }).start()).rejects.toMatchObject({ code: "not_a_checkout" });
  world.write("build.mjs", "// my change");
  await expect(world.updater().start()).rejects.toMatchObject({ code: "local_changes" });
  expect(world.read("build.mjs")).toBe("// my change");
  git(world.checkout, "commit", "-q", "-am", "mine");
  const mine = world.head();
  await expect(world.updater().start()).rejects.toMatchObject({ code: "local_commits" });
  expect(world.head()).toBe(mine);
  expect(mine).not.toBe(head);
});

const phase = async (updater: ReturnType<typeof world.updater>) => (await updater.status()).phase;
const until = (assertion: () => unknown) => vi.waitFor(assertion, { timeout: 10_000, interval: 20 });
const built = () => world.read("apps/gateway/dist/version.txt");

it("builds beside the live checkout, waits for work, then swaps to the release", async () => {
  world.release("1.1.0");
  world.state.busy = true;
  world.state.agents = [{ id: "sales", name: "Sales" }];
  const head = world.head();
  const updater = world.updater();
  expect(await updater.start()).toMatchObject({ phase: "waiting", target: "1.1.0", workingAgents: [{ id: "sales", name: "Sales" }] });
  expect(await updater.start()).toMatchObject({ phase: "waiting", target: "1.1.0" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(world.state.swap).toBeUndefined();
  expect([world.head(), built()]).toEqual([head, "1.0.0"]);

  world.state.busy = false;
  await until(() => expect(world.state.swap).toBeDefined());
  expect(await phase(updater)).toBe("restarting");
  await expect(updater.cancel()).rejects.toMatchObject({ code: "restarting" });
  await world.state.swap!();

  expect(git(world.checkout, "symbolic-ref", "--short", "HEAD")).toBe("main");
  expect(built()).toBe("1.1.0");
  expect(world.read("node_modules/version.txt")).toBe("1.1.0");
  expect(await world.updater("1.1.0").status()).toMatchObject({ current: "1.1.0", phase: "updated", target: "1.1.0", available: false });
  expect(fs.existsSync(path.join(world.home, "run", "update-build"))).toBe(false);
  // The result goes away when the gateway starts on another version.
  expect((await world.updater("1.2.0").status()).phase).toBe("idle");
});

it("cancels before the restart and leaves the live checkout as it was", async () => {
  world.release("1.1.0");
  world.state.busy = true;
  const head = world.head();
  const updater = world.updater();
  await updater.start();
  expect(await updater.cancel()).toMatchObject({ phase: "idle" });
  world.state.busy = false;
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(world.state.swap).toBeUndefined();
  expect([world.head(), built()]).toEqual([head, "1.0.0"]);
  expect(fs.existsSync(path.join(world.home, "run", "update-build"))).toBe(false);
  expect((await world.updater().status()).phase).toBe("idle");
});

it("goes to idle when the gateway stopped during an update", async () => {
  world.release("1.1.0");
  world.state.busy = true;
  const stopped = world.updater();
  await stopped.start();
  await stopped.stop();
  expect(await phase(world.updater())).toBe("idle");
});

it("stays on the old version after a failed build, and can start again", async () => {
  world.release("1.1.0", { "fail-build": "" });
  const head = world.head();
  const updater = world.updater();
  await updater.start();
  await until(async () => expect(await phase(updater)).toBe("failed"));
  expect(await updater.status()).toMatchObject({ target: "1.1.0", error: { code: "build_failed", message: expect.stringContaining("broken fail-build") } });
  expect([world.head(), built()]).toEqual([head, "1.0.0"]);
  expect(world.state.swap).toBeUndefined();
  expect(await phase(world.updater())).toBe("failed");
  expect((await updater.start()).phase).toBe("preparing");
  await updater.stop();
});

it("brings back the old version when the swap fails, and keeps an ignored file", async () => {
  // The release tracks a file that the owner has as an ignored file.
  world.release("1.1.0", { "local.env": "from the release" });
  world.write("local.env", "mine");
  const head = world.head();
  const updater = world.updater();
  await updater.start();
  await until(() => expect(world.state.swap).toBeDefined());
  await world.state.swap!();
  expect(world.read("local.env")).toBe("mine");
  expect([world.head(), built()]).toEqual([head, "1.0.0"]);
  expect(await world.updater().status()).toMatchObject({ phase: "failed", target: "1.1.0", error: { code: "swap_failed" } });
});

/** An install that the swap runs with --offline, after `onSwap`. The build checkout runs it without. */
function installThat(onSwap: string) {
  world.write("../install.mjs", `
    import fs from "node:fs";
    const { version } = JSON.parse(fs.readFileSync("apps/gateway/package.json", "utf8"));
    fs.mkdirSync("node_modules", { recursive: true });
    fs.writeFileSync("node_modules/version.txt", version);
    if (version === "1.1.0" && process.argv.includes("--offline")) { ${onSwap} }
  `);
  return world.updater("1.0.0", {
    commands: { install: ["node", path.join(world.root, "install.mjs")], build: [["node", "build.mjs"]] },
  });
}

it.each([
  ["a failed install", "process.exit(1);"],
  ["a failed copy of the build outputs", "fs.chmodSync(process.argv[1] + '/../home/run/update-build/apps/gateway/dist/version.txt', 0);"],
  ["a failed install and a record that cannot be written",
    "fs.rmSync('../home/run/gateway-update.json'); fs.mkdirSync('../home/run/gateway-update.json'); process.exit(1);"],
])("puts back the commit, dependencies and build outputs after %s", async (_name, onSwap) => {
  world.release("1.1.0");
  const head = world.head();
  const updater = installThat(onSwap.replace("process.argv[1] + '/../home", "'" + world.root + "/home"));
  await updater.start();
  await until(() => expect(world.state.swap).toBeDefined());
  await world.state.swap!();
  expect([world.head(), built(), world.read("node_modules/version.txt")]).toEqual([head, "1.0.0", "1.0.0"]);
  expect(git(world.checkout, "symbolic-ref", "--short", "HEAD")).toBe("main");
  // The old version starts again, also when the record cannot be read or written.
  expect((await world.updater().status()).current).toBe("1.0.0");
});

it("replaces only the outputs that the build made", async () => {
  world.release("1.1.0");
  world.write("apps/desktop/dist/app.txt", "another build");
  const updater = world.updater();
  await updater.start();
  await until(() => expect(world.state.swap).toBeDefined());
  await world.state.swap!();
  expect([built(), world.read("apps/desktop/dist/app.txt")]).toEqual(["1.1.0", "another build"]);
});

it("builds outside the live checkout when the Mage home is inside it", async () => {
  world.release("1.1.0");
  world.state.busy = true;
  const home = path.join(world.checkout, "home");
  const updater = world.updater("1.0.0", { home });
  await updater.start();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(fs.readdirSync(path.join(home, "run"))).toEqual(["gateway-update.json"]);
  world.state.busy = false;
  await until(() => expect(world.state.swap).toBeDefined());
  await world.state.swap!();
  expect(built()).toBe("1.1.0");
});

it("reports failed when the old version starts again after a restart", async () => {
  world.release("1.1.0");
  const updater = world.updater();
  await updater.start();
  await until(() => expect(world.state.swap).toBeDefined());
  expect(await world.updater().status()).toMatchObject({ phase: "failed", error: { code: "restart_failed" } });
});

it("checks out a release that does not descend from the running tag", async () => {
  // A hotfix on a side branch: 1.0.1 is the running version, and 1.1.0 does not contain it.
  git(world.repository, "checkout", "-q", "-b", "hotfix");
  world.release("1.0.1");
  git(world.repository, "checkout", "-q", "main");
  world.release("1.1.0");
  git(world.checkout, "fetch", "-q", "origin", "tag", "v1.0.1");
  git(world.checkout, "checkout", "-q", "v1.0.1");
  const updater = world.updater("1.0.1");
  await updater.start();
  await until(() => expect(world.state.swap).toBeDefined());
  await world.state.swap!();
  expect(world.head()).toBe(git(world.repository, "rev-parse", "v1.1.0"));
  expect(built()).toBe("1.1.0");
  expect((await world.updater("1.1.0").status()).phase).toBe("updated");
});
