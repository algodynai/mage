import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { acquireHomeLock, keepHomeLocks } from "../durable-mode/home-lock.js";

it("keeps the home lock through a restart, so that no second gateway starts during the swap", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "home-lock-"));
  const lock = acquireHomeLock(home);
  keepHomeLocks();
  // The shutdown steps release it.
  lock.release();
  expect(() => acquireHomeLock(home)).toThrow(`Another gateway (pid ${process.pid}) holds ${home}`);
  fs.rmSync(home, { recursive: true, force: true });
});
