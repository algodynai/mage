import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";

const exec = promisify(execFile);
const repo = fileURLToPath(new URL(".", import.meta.url));
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

// A test file's worker runs vitest.setup.ts before the test's own imports. This does the same in a child
// process that inherits the legacy variables, as a shell inside a Mage agent would.
it("strips an inherited YOPLAI_HOME and YOPLAI_CONFIG, so a test cannot write into the legacy install they name", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mage-setup-"));
  roots.push(root);
  const home = path.join(root, "home");
  await fs.mkdir(home);
  const legacyHome = path.join(root, "legacy-home");
  const sentinel = path.join(legacyHome, "settings.json");
  await fs.mkdir(legacyHome);
  await fs.writeFile(sentinel, "legacy settings");
  const script = `
    await import("./vitest.setup.ts");
    const { resolveHomeDir } = await import("./packages/shared/src/config-path.ts");
    console.log(JSON.stringify({
      yoplaiHome: process.env.YOPLAI_HOME ?? null,
      yoplaiConfig: process.env.YOPLAI_CONFIG ?? null,
      home: resolveHomeDir(),
    }));
  `;
  const { stdout } = await exec(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: repo,
    env: { PATH: process.env.PATH, HOME: home, YOPLAI_HOME: legacyHome, YOPLAI_CONFIG: sentinel },
    // tsx compiles the setup and the shared package from source: seconds on a loaded CI runner.
    timeout: 30_000,
  });
  // Either variable left in place would resolve the config home to the sentinel.
  expect(JSON.parse(stdout)).toEqual({ yoplaiHome: null, yoplaiConfig: null, home: path.join(home, ".mage") });
  await expect(fs.readFile(sentinel, "utf8")).resolves.toBe("legacy settings");
  await expect(fs.readdir(legacyHome)).resolves.toEqual(["settings.json"]);
}, 35_000);

it("gives vi.waitFor a 5 second default while keeping explicit caller timeouts", async () => {
  const readyAt = Date.now() + 1_150;
  // Would fail under Vitest's built-in 1000 ms default (no options arg).
  const result = await vi.waitFor(() => {
    if (Date.now() < readyAt) throw new Error("not ready yet");
    return "ready";
  });
  expect(result).toBe("ready");

  const readyWithIntervalAt = Date.now() + 1_150;
  const resultWithInterval = await vi.waitFor(
    () => {
      if (Date.now() < readyWithIntervalAt) throw new Error("still not ready");
      return "ready-interval";
    },
    { interval: 25 },
  );
  expect(resultWithInterval).toBe("ready-interval");

  const shortStart = Date.now();
  await expect(
    vi.waitFor(
      () => {
        throw new Error("still failing");
      },
      { timeout: 80, interval: 20 },
    ),
  ).rejects.toThrow("still failing");
  expect(Date.now() - shortStart).toBeLessThan(1_000);

  const numericStart = Date.now();
  await expect(
    vi.waitFor(() => {
      throw new Error("numeric timeout");
    }, 80),
  ).rejects.toThrow("numeric timeout");
  expect(Date.now() - numericStart).toBeLessThan(1_000);

  const untilReadyAt = Date.now() + 1_150;
  const untilResult = await vi.waitUntil(() => (Date.now() >= untilReadyAt ? "until-ready" : false));
  expect(untilResult).toBe("until-ready");
});
