import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractFile } from "@electron/asar";
import { afterEach, beforeEach, expect, it } from "vitest";
import { GATEWAY_ARCHIVE, packGateway } from "./pack-gateway.mjs";

let root: string;
let stage: string;
let archive: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mage-pack-"));
  stage = path.join(root, "gateway");
  archive = path.join(root, GATEWAY_ARCHIVE);
  write("package.json", "{}");
  write("dist/cli/index.js", "entry");
  write("dist/skills/dashboard/SKILL.md", "skill");
  write("dist/skills/dashboard/templates/run.mjs", "script");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(file: string, data: string | Buffer) {
  const full = path.join(stage, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, data);
}

const onDisk = (file: string) => fs.existsSync(path.join(`${archive}.unpacked`, file));

it("packs the gateway and keeps skills and native files on disk", async () => {
  write("node_modules/@scope/native/addon.node", "native");
  write("node_modules/sample/.hidden/index.js", "hidden");
  await packGateway(stage, archive);

  expect(extractFile(archive, "dist/cli/index.js").toString()).toBe("entry");
  expect(extractFile(archive, "node_modules/sample/.hidden/index.js").toString()).toBe("hidden");
  for (const file of ["dist/skills/dashboard/SKILL.md", "dist/skills/dashboard/templates/run.mjs", "node_modules/@scope/native/addon.node"]) {
    expect(onDisk(file), file).toBe(true);
  }
  expect(onDisk("dist/cli/index.js")).toBe(false);
});

it.runIf(process.platform === "darwin")("rejects a native file that would stay inside the archive", async () => {
  write("node_modules/sample/bin/tool", fs.readFileSync("/bin/echo"));
  await expect(packGateway(stage, archive)).rejects.toThrow("must keep node_modules/sample/bin/tool on disk");
});

it("rejects a gateway without the built-in skills", async () => {
  fs.rmSync(path.join(stage, "dist/skills"), { recursive: true });
  await expect(packGateway(stage, archive)).rejects.toThrow("No built-in skills");
});
