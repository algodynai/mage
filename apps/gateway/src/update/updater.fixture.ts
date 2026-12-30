import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createUpdater, type UpdaterOptions } from "./updater.js";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8" }).trim();
}

const write = (root: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};

// The fake install and build record the version that they ran for.
const script = (output: string, failFile: string) => `
  import fs from "node:fs";
  const { version } = JSON.parse(fs.readFileSync("apps/gateway/package.json", "utf8"));
  if (fs.existsSync("${failFile}")) { console.error("broken ${failFile}"); process.exit(1); }
  fs.mkdirSync("${output}", { recursive: true });
  fs.writeFileSync("${output}/version.txt", version);
`;

/** A public repository with releases 1.0.0 and 1.1.0, and a live checkout of 1.0.0. */
export function makeWorld() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "updater-"));
  const repository = path.join(root, "public");
  const checkout = path.join(root, "live");
  const home = path.join(root, "home");
  fs.mkdirSync(repository);
  git(repository, "init", "-q", "-b", "main");
  const release = (version: string, files: Record<string, string> = {}) => {
    write(repository, "apps/gateway/package.json", JSON.stringify({ version }));
    for (const [file, text] of Object.entries(files)) write(repository, file, text);
    git(repository, "add", "-A", "-f");
    git(repository, "commit", "-q", "-m", version);
    git(repository, "tag", `v${version}`);
  };
  release("1.0.0", {
    ".gitignore": "dist/\nnode_modules/\nlocal.env\n",
    "install.mjs": script("node_modules", "fail-install"),
    "build.mjs": script("apps/gateway/dist", "fail-build"),
  });
  git(root, "clone", "-q", repository, checkout);
  execFileSync("node", ["install.mjs"], { cwd: checkout });
  execFileSync("node", ["build.mjs"], { cwd: checkout });

  const state = {
    selfUpdate: true,
    latest: "1.1.0",
    checks: 0,
    offline: false,
    agents: [] as { id: string; name: string }[],
    busy: false,
    swap: undefined as (() => Promise<void>) | undefined,
  };
  const updater = (version = "1.0.0", overrides: Partial<UpdaterOptions> = {}) => createUpdater({
    home,
    checkout,
    version,
    selfUpdate: () => state.selfUpdate,
    source: {
      async latest() {
        state.checks += 1;
        if (state.offline) throw new Error("offline");
        return { repository, version: state.latest, notesUrl: `https://example.test/notes/v${state.latest}` };
      },
    },
    commands: { install: ["node", "install.mjs"], build: [["node", "build.mjs"]] },
    env: { PATH: process.env.PATH },
    work: () => ({ busy: state.busy, workingAgents: state.agents }),
    restart: (swap) => { state.swap = swap; },
    pollMs: 20,
    ...overrides,
  });
  const read = (file: string) => fs.readFileSync(path.join(checkout, file), "utf8");
  return {
    root, repository, checkout, home, state, release, updater, read,
    write: (file: string, text: string) => write(checkout, file, text),
    head: () => git(checkout, "rev-parse", "HEAD"),
    remove: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }),
  };
}
