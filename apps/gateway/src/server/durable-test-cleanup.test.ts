// The fake worker CLIs of the tests must end with their test: their folder goes, or the gateway closes.
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { waitForFileLoop } from "../test-utils/durable-gateway.js";
import { newProject, startGateway, startWorker } from "../test-utils/projects-gateway.js";

const alive = (pid: number) => {
  try { return process.kill(pid, 0); } catch { return false; }
};

it.skipIf(process.platform === "win32")("ends a wait loop when its folder is deleted", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mage-durable-loop-"));
  const child = spawn("/bin/sh", ["-c", waitForFileLoop(path.join(dir, "release"), dir)], { stdio: "ignore" });
  const exit = once(child, "exit");
  try {
    await delay(200);
    expect(child.exitCode).toBeNull();
    await fs.rm(dir, { recursive: true, force: true });
    await expect(Promise.race([exit, delay(5_000, "still running")])).resolves.toEqual([1, null]);
  } finally {
    child.kill("SIGKILL");
    await fs.rm(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("keeps a worker over a restart, and kills it when the gateway closes", async () => {
  const gateway = await startGateway({ dropReports: true });
  let pid = 0;
  let closed = false;
  try {
    // This worker ignores its folder, so only `close` can end it.
    await fs.writeFile(path.join(gateway.home, "codex"), `#!/bin/sh
echo $$ > "${gateway.home}/pid"
exec sleep 30
`, { mode: 0o755 });
    vi.stubEnv("PATH", gateway.home + path.delimiter + (process.env.PATH ?? ""));
    const project = await newProject(gateway);
    await startWorker(gateway, project, "worker-own");
    pid = await vi.waitFor(async () => {
      const value = Number(await fs.readFile(path.join(gateway.home, "pid"), "utf8"));
      expect(value).toBeGreaterThan(1);
      return value;
    });
    await gateway.restart(undefined, async () => { expect(alive(pid)).toBe(true); });
    expect(alive(pid)).toBe(true);
    closed = true;
    await gateway.close();
    expect(alive(pid)).toBe(false);
    await expect(fs.stat(gateway.home)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    if (!closed) await gateway.close();
  }
}, 60_000);
