import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("replaces the process after the shutdown and the swap, with the same PID, port and start environment", async () => {
  const script = fileURLToPath(new URL("./restart.fixture.ts", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", script, "0"], { env: { PATH: process.env.PATH } });
  const [first, swapped, second] = stdout.trim().split("\n");
  const fields = /^generation=1 pid=(\d+) port=(\d+) cwd=(.+) loaded=no$/.exec(first)!;
  expect(swapped).toBe("swapped");
  expect(second).toBe(`generation=2 pid=${fields[1]} port=${fields[2]} cwd=${fields[3]} loaded=no`);
}, 30_000);
