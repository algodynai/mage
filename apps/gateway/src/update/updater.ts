import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { compareVersions } from "@mage/shared/compare-versions";

export type Release = { version: string; notesUrl: string };
/** The latest release, and the Git repository that has its tag. */
export type ReleaseSource = { latest(): Promise<Release & { repository: string }> };
export type UpdatePhase = "idle" | "preparing" | "waiting" | "restarting" | "updated" | "failed";

export type GatewayUpdateStatus = {
  current: string;
  selfUpdate: boolean;
  latest?: Release;
  available: boolean;
  phase: UpdatePhase;
  target?: string;
  workingAgents: { id: string; name: string }[];
  busy: boolean;
  error?: { code: string; message: string };
};

export type UpdaterOptions = {
  home: string;
  /** The Git checkout that the compiled code runs from. Missing for a desktop bundle or a development run. */
  checkout: string | undefined;
  /** The running version. */
  version: string;
  selfUpdate: () => boolean;
  source: ReleaseSource;
  /** `store` prints the package store of the live checkout, so that the offline install there finds each package. */
  commands: { install: string[]; build: string[][]; store?: string[] };
  /** The environment of the install and build commands. It carries no gateway secret. */
  env: NodeJS.ProcessEnv;
  work: () => { busy: boolean; workingAgents: { id: string; name: string }[] };
  /** Shuts the gateway down, runs `swap`, and starts the gateway again. */
  restart: (swap: () => Promise<void>) => void;
  pollMs?: number;
  log?: (message: string) => void;
};

export class UpdateRefusal extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const CHECK_TTL_MS = 4 * 3_600_000;
const FAILED_CHECK_TTL_MS = 5 * 60_000;
const exec = promisify(execFile);

/** What survives the restart, in `$MAGE_HOME/run`. */
type UpdateRecord = {
  from: string;
  to: string;
  phase: "preparing" | "restarting" | "updated" | "failed";
  error?: { code: string; message: string };
  time: string;
};

/** The result that a starting gateway shows for the last record. */
function settle(record: UpdateRecord | undefined, version: string): UpdateRecord | undefined {
  if (!record || record.phase === "preparing") return undefined;
  if (record.phase === "restarting" && version === record.to) return { ...record, phase: "updated" };
  if (record.phase === "restarting" && version === record.from) {
    return { ...record, phase: "failed", error: { code: "restart_failed", message: "The gateway started again on the old version." } };
  }
  return version === (record.phase === "updated" ? record.to : record.from) ? record : undefined;
}

function readRecord(file: string): UpdateRecord | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as UpdateRecord;
  } catch {
    return undefined;
  }
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The paths that the two builds write, relative to a checkout. */
function buildOutputs(root: string, dir = ""): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    if (entry.name === "dist" || entry.name === "tsconfig.tsbuildinfo") return [file];
    return entry.isDirectory() ? buildOutputs(root, file) : [];
  });
}

/** Makes each of `files` in `to` the same as in `from`. Other files of `to` stay. */
function copyOutputs(files: string[], from: string, to: string): void {
  for (const file of files) {
    fs.rmSync(path.join(to, file), { recursive: true, force: true });
    if (fs.existsSync(path.join(from, file))) {
      fs.cpSync(path.join(from, file), path.join(to, file), { recursive: true, verbatimSymlinks: true });
    }
  }
}

function isInside(dir: string, parent: string): boolean {
  const relative = path.relative(parent, dir);
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Runs one command in its own process group, so that a cancel also stops what it started. */
function run(command: string[], cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const [name, ...args] = command;
    const child = spawn(name, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const keep = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-2000); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const kill = () => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* The command already ended. */ }
    };
    signal?.addEventListener("abort", kill, { once: true });
    process.once("exit", kill);
    const done = (error?: Error) => {
      signal?.removeEventListener("abort", kill);
      process.off("exit", kill);
      if (error) reject(error); else resolve();
    };
    child.on("error", done);
    child.on("close", (code) => done(code === 0 ? undefined
      : new Error(`"${command.join(" ")}" failed: ${tail.trim().split("\n").slice(-20).join("\n")}`)));
  });
}

export function createUpdater(options: UpdaterOptions) {
  const { checkout, version } = options;
  type Found = Release & { repository: string };
  let check: { at: number; ttl: number; result: Promise<Found | undefined> } | undefined;

  const runDir = path.join(options.home, "run");
  const recordFile = path.join(runDir, "gateway-update.json");
  // Both folders stay outside the live checkout, also when the Mage home is inside it.
  const workDir = checkout && isInside(runDir, checkout)
    ? path.join(os.tmpdir(), `mage-update-${createHash("sha256").update(runDir).digest("hex").slice(0, 12)}`)
    : runDir;
  const buildDir = path.join(workDir, "update-build");
  const backupDir = path.join(workDir, "update-old");
  let job: { to: string; restarting: boolean; abort: AbortController; done: Promise<void> } | undefined;
  let starting: Promise<GatewayUpdateStatus> | undefined;

  function save(record: UpdateRecord | undefined): void {
    if (!record) return fs.rmSync(recordFile, { force: true });
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(recordFile, JSON.stringify(record));
  }
  const newRecord = (to: string, phase: UpdateRecord["phase"], error?: UpdateRecord["error"]): UpdateRecord =>
    ({ from: version, to, phase, ...(error ? { error } : {}), time: new Date().toISOString() });
  const clean = () => {
    for (const dir of [buildDir, backupDir]) fs.rmSync(dir, { recursive: true, force: true });
  };

  let result = settle(readRecord(recordFile), version);
  try {
    save(result);
  } catch (error) {
    options.log?.(`[update] The record could not be saved: ${reason(error)}`);
  }
  clean();

  const git = async (...args: string[]) =>
    (await exec("git", args, { cwd: checkout, env: options.env, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();
  const isAncestor = (commit: string, of: string) => git("merge-base", "--is-ancestor", commit, of).then(() => true, () => false);

  function latestRelease(): Promise<Found | undefined> {
    if (check && Date.now() - check.at < check.ttl) return check.result;
    const next = { at: Date.now(), ttl: CHECK_TTL_MS, result: Promise.resolve<Found | undefined>(undefined) };
    next.result = options.source.latest().catch((error: unknown) => {
      next.ttl = FAILED_CHECK_TTL_MS;
      options.log?.(`[update] The release check failed: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    });
    check = next;
    return next.result;
  }

  const newer = (release: Release | undefined) => !!release && compareVersions(release.version, version) > 0;

  const hasLocalChanges = async () => (await git("status", "--porcelain", "--untracked-files=no")) !== "";

  async function fetchTag(repository: string, tag: string, name: string): Promise<string> {
    const ref = `refs/mage-update/${name}`;
    await git("fetch", "--quiet", "--no-tags", repository, `+refs/tags/${tag}:${ref}`);
    return git("rev-parse", `${ref}^{commit}`);
  }

  /** Fetches the release and returns its commit, or throws why the checkout cannot move to it. */
  async function checkStart(release: Found): Promise<string> {
    if (!checkout) {
      throw new UpdateRefusal("not_a_checkout", "This gateway does not run from a Git checkout, so it cannot update itself.");
    }
    if (await hasLocalChanges()) {
      throw new UpdateRefusal("local_changes", "The checkout has local changes. Mage keeps them and does not update.");
    }
    const target = await fetchTag(release.repository, `v${release.version}`, "target");
    const head = await git("rev-parse", "HEAD");
    const released = await isAncestor(head, target);
    const tagged = !released && await fetchTag(release.repository, `v${version}`, "current").then((sha) => sha === head, () => false);
    if (!released && !tagged) {
      throw new UpdateRefusal("local_commits", "The checkout has local commits. Mage keeps them and does not update.");
    }
    return target;
  }

  async function status(): Promise<GatewayUpdateStatus> {
    const selfUpdate = options.selfUpdate();
    const found = selfUpdate ? await latestRelease() : undefined;
    const latest = found && { version: found.version, notesUrl: found.notesUrl };
    const { busy, workingAgents } = options.work();
    const phase = job ? (job.restarting ? "restarting" : busy ? "waiting" : "preparing") : result?.phase ?? "idle";
    const target = job?.to ?? result?.to;
    return {
      current: version, selfUpdate, ...(latest ? { latest } : {}), available: newer(latest), phase,
      ...(target ? { target } : {}), workingAgents, busy, ...(!job && result?.error ? { error: result.error } : {}),
    };
  }

  function finish(to: string, code: string, error: unknown): void {
    result = newRecord(to, "failed", { code, message: reason(error) });
    options.log?.(`[update] ${result.error!.message}`);
    try {
      save(result);
    } catch (saveError) {
      options.log?.(`[update] The result could not be saved: ${reason(saveError)}`);
    }
    job = undefined;
  }

  async function prepare({ version: to, repository }: Found, target: string, signal: AbortSignal): Promise<void> {
    await run(["git", "clone", "--quiet", "--depth", "1", "--branch", `v${to}`, repository, buildDir],
      options.home, options.env, signal);
    await run(["git", "checkout", "--quiet", "--detach", target], buildDir, options.env, signal);
    const store = options.commands.store;
    const storeFlags = store
      ? ["--store-dir", (await exec(store[0], store.slice(1), { cwd: checkout, env: options.env })).stdout.trim()]
      : [];
    for (const command of [[...options.commands.install, ...storeFlags], ...options.commands.build]) {
      await run(command, buildDir, options.env, signal);
    }
  }

  /** Runs after the gateway shut down. It moves the live checkout, or puts the old version back. */
  async function swap(to: string, target: string): Promise<void> {
    const head = await git("rev-parse", "HEAD");
    const branch = await git("symbolic-ref", "--quiet", "--short", "HEAD").catch(() => undefined);
    const install = (...flags: string[]) => run([...options.commands.install, ...flags], checkout!, options.env);
    let moved = false;
    let replaced: string[] | undefined;
    const note = (step: string) => options.log?.(`[update] ${step}`);
    try {
      note("The gateway is down. Saving the old build outputs.");
      const outputs = buildOutputs(buildDir);
      copyOutputs(outputs, checkout!, backupDir);
      note("Moving the checkout.");
      if (await isAncestor(head, target)) await git("merge", "--quiet", "--ff-only", "--no-overwrite-ignore", target);
      else await git("checkout", "--quiet", "--detach", "--no-overwrite-ignore", target);
      moved = true;
      note("Installing the dependencies.");
      await install("--offline");
      note("Putting the new build outputs in place.");
      replaced = outputs;
      copyOutputs(outputs, buildDir, checkout!);
      note("Swap done. Starting the new version.");
    } catch (error) {
      // Put the old version back before the result: a full disk must not stop it.
      if (moved) {
        try {
          await git("checkout", "--quiet", "--detach", "--no-overwrite-ignore", head);
          if (branch) {
            await git("branch", "--force", branch, head);
            await git("checkout", "--quiet", "--no-overwrite-ignore", branch);
          }
          await install("--offline").catch(() => install());
          if (replaced) copyOutputs(replaced, backupDir, checkout!);
        } catch (restoreError) {
          options.log?.(`[update] The old version could not be put back: ${reason(restoreError)}`);
        }
      }
      finish(to, "swap_failed", error);
    }
  }

  async function update(release: Found, target: string, head: string, signal: AbortSignal): Promise<void> {
    const to = release.version;
    try {
      await prepare(release, target, signal);
    } catch (error) {
      if (signal.aborted) return;
      clean();
      return finish(to, "build_failed", error);
    }
    for (;;) {
      while (options.work().busy) {
        await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 1000));
        if (signal.aborted) return;
      }
      const changed = await hasLocalChanges();
      const committed = await git("rev-parse", "HEAD") !== head;
      if (signal.aborted) return;
      if (changed || committed) {
        clean();
        return finish(to, changed ? "local_changes" : "local_commits", new Error("The checkout changed during the update."));
      }
      // Work can start while the checkout is read.
      if (!options.work().busy) break;
    }
    job!.restarting = true;
    save(newRecord(to, "restarting"));
    options.restart(() => swap(to, target));
  }

  async function begin(): Promise<GatewayUpdateStatus> {
    if (!options.selfUpdate()) {
      throw new UpdateRefusal("managed_by_host", "The host of this gateway manages its updates.");
    }
    const release = await latestRelease();
    if (!release || !newer(release)) throw new UpdateRefusal("no_update", "There is no newer Mage release.");
    const target = await checkStart(release);
    const head = await git("rev-parse", "HEAD");
    clean();
    result = undefined;
    save(newRecord(release.version, "preparing"));
    const abort = new AbortController();
    job = { to: release.version, restarting: false, abort, done: Promise.resolve() };
    job.done = update(release, target, head, abort.signal)
      .catch((error: unknown) => finish(release.version, "update_failed", error));
    return status();
  }

  /** A second start during an update returns the current status. */
  function start(): Promise<GatewayUpdateStatus> {
    if (job) return status();
    return starting ??= begin().finally(() => { starting = undefined; });
  }

  /** Ends the preparation. A restart that started runs to its end. */
  async function stop(): Promise<void> {
    const current = job;
    if (!current || current.restarting) return;
    current.abort.abort();
    await current.done;
    job = undefined;
  }

  async function cancel(): Promise<GatewayUpdateStatus> {
    await starting?.catch(() => undefined);
    if (job?.restarting) throw new UpdateRefusal("restarting", "The restart already started.");
    if (job) {
      await stop();
      save(undefined);
      clean();
    }
    return status();
  }

  return { status, start, cancel, stop };
}

export type GatewayUpdater = ReturnType<typeof createUpdater>;
