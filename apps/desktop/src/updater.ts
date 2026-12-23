import fs from "node:fs";
import path from "node:path";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "checkFailed"
  | "available"
  | "downloading"
  | "verifying"
  | "waiting"
  | "ready"
  | "updated"
  | "downloadFailed"
  | "damaged"
  | "installFailed"
  | "notInApplications";

export interface UpdateState {
  current: string;
  version?: string;
  phase: UpdatePhase;
  card: boolean;
  arrivalPending?: boolean;
  progress?: { done: number; total: number };
  waitingFor?: { agentIds: string[]; losesReply: boolean };
}

export interface ActiveWorkEntry {
  kind: "turn" | "subagent" | "worker" | "durable" | "script" | "extensionInstall";
  agentId?: string;
  sessionId?: string;
  id?: string;
  label?: string;
  startedAt: string;
  resumable?: boolean;
}

export interface SavedPageState {
  path: string;
  drafts: Record<string, string>;
}

export interface UpdateDriverEvents {
  progress?: (info: { transferred: number; total: number }) => void;
  downloaded?: (info: { version: string }) => void;
  nativeDownloaded?: (info: { version: string }) => void;
  error?: (error: Error) => void;
}

export interface UpdateDriver {
  on(handlers: UpdateDriverEvents): void;
  checkForUpdates(): Promise<{ version: string } | null>;
  downloadUpdate(): Promise<void>;
  cancelDownload(): void;
  quitAndInstall(): void;
}

interface PersistedUpdateMeta {
  laterVersion?: string;
  arrivalPlayedVersion?: string;
  pendingInstall?: { from: string; to: string };
  returnPath?: string;
}

const META_FILE = "desktop-update.json";
const DRAFTS_FILE = "desktop-update-drafts.json";
const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const DEFAULT_WAIT_POLL_MS = 1000;
const DEFAULT_CAPTURE_TIMEOUT_MS = 2000;
const RELEASES_BASE_URL = "https://github.com/algodynai/mage/releases/tag/v";
const DAMAGED_ERROR_PATTERN = /sha[-_ ]?512|checksum|integrity|signature|codesign|code signature|not signed|untrusted/i;

function compareSemver(a: string, b: string): number {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/, "").split("+", 1)[0];
    const [core, prerelease] = clean.split(/-(.*)/, 2);
    const parts = core.split(".").map((part) => Number.parseInt(part, 10));
    return {
      parts: [parts[0] || 0, parts[1] || 0, parts[2] || 0],
      prerelease: prerelease ?? "",
    };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < 3; i++) {
    if (left.parts[i] !== right.parts[i]) return left.parts[i] - right.parts[i];
  }
  if (left.prerelease === right.prerelease) return 0;
  if (!left.prerelease) return 1;
  if (!right.prerelease) return -1;
  return left.prerelease.localeCompare(right.prerelease);
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** True only for origin-relative paths with optional query and hash. */
export function isSafeReturnPath(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return false;
  if (value.includes("\\") || hasControlChar(value)) return false;
  try {
    const parsed = new URL(value, "http://127.0.0.1");
    return parsed.origin === "http://127.0.0.1";
  } catch {
    return false;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Reads running local work from `$MAGE_HOME/run/active-turns.json`. Never throws. */
export function readActiveTurnsFile(homeDir: string): ActiveWorkEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(homeDir, "run", "active-turns.json"), "utf8")) as {
      pid?: unknown;
      turns?: unknown;
    };
    if (!raw || !Number.isInteger(raw.pid) || !Array.isArray(raw.turns)) return [];
    if (!isPidAlive(raw.pid as number)) return [];
    return raw.turns as ActiveWorkEntry[];
  } catch {
    return [];
  }
}

function readMeta(userData: string): PersistedUpdateMeta {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(userData, META_FILE), "utf8")) as unknown;
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as PersistedUpdateMeta;
    }
  } catch {
    // Missing or unreadable metadata resets to defaults.
  }
  return {};
}

function writeMeta(userData: string, meta: PersistedUpdateMeta): void {
  fs.mkdirSync(userData, { recursive: true });
  const file = path.join(userData, META_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(meta)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readDrafts(userData: string): Record<string, string> {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(userData, DRAFTS_FILE), "utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const drafts: Record<string, string> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === "string" && entry.length > 0) drafts[key] = entry;
    }
    return drafts;
  } catch {
    return {};
  }
}

function writeDrafts(userData: string, drafts: Record<string, string>): void {
  const file = path.join(userData, DRAFTS_FILE);
  const clean: Record<string, string> = {};
  for (const [key, entry] of Object.entries(drafts)) {
    if (typeof entry === "string" && entry.length > 0) clean[key] = entry;
  }
  if (Object.keys(clean).length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(userData, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(clean)}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

function isDamagedError(error: Error): boolean {
  return DAMAGED_ERROR_PATTERN.test(error.message);
}

function summarizeWaiting(items: ActiveWorkEntry[]): { extensionOnly: boolean; agentIds: string[]; losesReply: boolean } {
  const extensionOnly = items.length > 0 && items.every((item) => item.kind === "extensionInstall");
  const agentIds = [...new Set(items.map((item) => item.agentId).filter((id): id is string => Boolean(id)))];
  const losesReply = items.some((item) => item.kind !== "durable" && !item.resumable);
  return { extensionOnly, agentIds, losesReply };
}

function normalizeDrafts(input: unknown): Record<string, string> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string" && value.length > 0) result[key] = value;
  }
  return result;
}

export interface DesktopUpdaterOptions {
  currentVersion: string;
  userData: string;
  enabled: boolean;
  localFeed: boolean;
  inApplications: boolean;
  driver: UpdateDriver;
  readActiveWork: () => ActiveWorkEntry[];
  stopStack: () => Promise<void>;
  restartStack: () => Promise<void>;
  saveBounds: () => void;
  moveToApplications: () => Promise<boolean>;
  capturePageState: () => Promise<{ path?: unknown; drafts?: unknown } | null>;
  openExternal: (url: string) => void;
  log?: (message: string) => void;
  checkIntervalMs?: number;
  waitPollMs?: number;
  captureTimeoutMs?: number;
}

export interface DesktopUpdater {
  getState(): UpdateState | null;
  subscribe(listener: (state: UpdateState | null) => void): () => void;
  start(): Promise<void>;
  stop(): void;
  check(): Promise<void>;
  update(): Promise<void>;
  cancel(): void;
  later(): void;
  openCard(): void;
  restartNow(): Promise<void>;
  moveToApplications(): Promise<void>;
  close(): void;
  markArrivalPlayed(): void;
  openReleaseNotes(): void;
  takeReturnPath(): string | null;
  takeDrafts(): Record<string, string>;
  prepareForQuit(): void;
  shouldNormalQuit(): boolean;
  isAllowingNormalQuit(): boolean;
}

export function createDesktopUpdater(options: DesktopUpdaterOptions): DesktopUpdater {
  const {
    currentVersion,
    userData,
    enabled,
    localFeed,
    inApplications,
    driver,
    readActiveWork,
    stopStack,
    restartStack,
    saveBounds,
    capturePageState,
    openExternal,
    log = (message: string) => console.log(message),
    checkIntervalMs = DEFAULT_CHECK_INTERVAL_MS,
    waitPollMs = DEFAULT_WAIT_POLL_MS,
    captureTimeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS,
  } = options;

  let state: UpdateState = { current: currentVersion, phase: "idle", card: false };
  let meta = readMeta(userData);
  let downloadedVersion: string | undefined;
  let downloadGeneration = 0;
  let activeDownloadGeneration = 0;
  let checking = false;
  let restarting = false;
  let pendingInstallVersion: string | undefined;
  let allowNormalQuit = false;
  let autoRestart = true;
  let checkTimer: ReturnType<typeof setInterval> | undefined;
  let waitTimer: ReturnType<typeof setInterval> | undefined;
  let movingWaitTimer: ReturnType<typeof setInterval> | undefined;
  const listeners = new Set<(next: UpdateState | null) => void>();

  function isArrivalPending(next: UpdateState): boolean {
    return Boolean(next.version)
      && (next.phase === "available" || next.phase === "notInApplications")
      && next.version !== meta.arrivalPlayedVersion;
  }

  function snapshotState(): UpdateState | null {
    if (!enabled) return null;
    return {
      ...state,
      arrivalPending: isArrivalPending(state),
      ...(state.progress ? { progress: { ...state.progress } } : {}),
      ...(state.waitingFor ? { waitingFor: { ...state.waitingFor, agentIds: [...state.waitingFor.agentIds] } } : {}),
    };
  }

  function emit(): void {
    const snapshot = snapshotState();
    for (const listener of listeners) listener(snapshot);
  }

  function setState(patch: Partial<UpdateState> & { phase: UpdatePhase }): void {
    state = {
      current: currentVersion,
      version: patch.version ?? state.version,
      phase: patch.phase,
      card: patch.card ?? state.card,
      ...(patch.progress ? { progress: patch.progress } : {}),
      ...(patch.waitingFor ? { waitingFor: patch.waitingFor } : {}),
    };
    if (!("progress" in patch)) delete state.progress;
    if (!("waitingFor" in patch)) delete state.waitingFor;
    if ("version" in patch && patch.version === undefined) delete state.version;
    emit();
  }

  function persistMeta(patch: Partial<PersistedUpdateMeta>): void {
    meta = { ...meta, ...patch };
    for (const key of Object.keys(patch) as (keyof PersistedUpdateMeta)[]) {
      if (patch[key] === undefined) delete meta[key];
    }
    try {
      writeMeta(userData, meta);
    } catch {
      log("[updater] failed to save update metadata");
    }
  }

  function clearWaitTimer(): void {
    if (waitTimer) {
      clearInterval(waitTimer);
      waitTimer = undefined;
    }
  }

  function clearMovingTimer(): void {
    if (movingWaitTimer) {
      clearInterval(movingWaitTimer);
      movingWaitTimer = undefined;
    }
  }

  async function captureStateSafely(): Promise<{ path: string; drafts: Record<string, string> } | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        capturePageState().catch(() => null),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), captureTimeoutMs);
        }),
      ]);
      if (!result) return null;
      const returnPath = isSafeReturnPath(result.path) ? result.path : "/";
      return { path: returnPath, drafts: normalizeDrafts(result.drafts) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function persistPageStateBeforeRestart(): Promise<void> {
    const captured = await captureStateSafely();
    if (captured) {
      persistMeta({ returnPath: captured.path });
      try {
        writeDrafts(userData, captured.drafts);
      } catch {
        log("[updater] failed to save unsent drafts");
      }
    }
    saveBounds();
  }

  async function recoverFromInstallFailure(targetVersion: string, err: unknown): Promise<void> {
    if (!restarting) return;
    allowNormalQuit = false;
    restarting = false;
    pendingInstallVersion = undefined;
    persistMeta({ pendingInstall: undefined });
    log(`[updater] quitAndInstall failed: ${err instanceof Error ? err.message : String(err)}`);
    await restartStack().catch(() => undefined);
    setState({ phase: "installFailed", version: targetVersion, card: true });
  }

  async function performRestart(): Promise<void> {
    if (restarting || !downloadedVersion) return;
    restarting = true;
    clearWaitTimer();
    const targetVersion = downloadedVersion;
    try {
      await persistPageStateBeforeRestart();
      persistMeta({ pendingInstall: { from: currentVersion, to: targetVersion } });
      await stopStack();
      allowNormalQuit = true;
      pendingInstallVersion = targetVersion;
      driver.quitAndInstall();
    } catch (err) {
      await recoverFromInstallFailure(targetVersion, err);
    }
  }

  function sameWaitingFor(
    a: UpdateState["waitingFor"],
    b: UpdateState["waitingFor"],
  ): boolean {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.losesReply === b.losesReply
      && a.agentIds.length === b.agentIds.length
      && a.agentIds.every((id, index) => id === b.agentIds[index]);
  }

  function evaluateWait(showCard: boolean): void {
    if (!downloadedVersion) return;
    const version = downloadedVersion;
    const items = readActiveWork();
    if (items.length === 0) {
      clearWaitTimer();
      setState({ phase: "ready", version, card: showCard || state.card });
      if (autoRestart) void performRestart();
      return;
    }
    const summary = summarizeWaiting(items);
    const nextCard = showCard || state.card;
    if (summary.extensionOnly) {
      if (state.phase !== "verifying" || state.version !== version || state.card !== nextCard || state.waitingFor) {
        setState({ phase: "verifying", version, card: nextCard });
      }
    } else {
      const nextWaiting = { agentIds: summary.agentIds, losesReply: summary.losesReply };
      if (state.phase !== "waiting" || state.version !== version || state.card !== nextCard || !sameWaitingFor(state.waitingFor, nextWaiting)) {
        setState({ phase: "waiting", version, card: nextCard, waitingFor: nextWaiting });
      }
    }
    if (!waitTimer) {
      waitTimer = setInterval(() => evaluateWait(false), waitPollMs);
      waitTimer.unref?.();
    }
  }

  function handleDownloadError(error: Error, generation = activeDownloadGeneration): void {
    if (generation !== downloadGeneration) return;
    if (state.phase !== "downloading" && state.phase !== "verifying") return;
    const version = state.version;
    const damaged = state.phase === "verifying" || isDamagedError(error);
    log(`[updater] download error (${damaged ? "damaged" : "failed"}): ${error.message}`);
    setState({ phase: damaged ? "damaged" : "downloadFailed", version, card: true });
  }

  if (enabled) {
    driver.on({
      progress: ({ transferred, total }) => {
        if (activeDownloadGeneration !== downloadGeneration || state.phase !== "downloading") return;
        setState({ phase: "downloading", version: state.version, card: true, progress: { done: transferred, total } });
      },
      downloaded: ({ version }) => {
        if (activeDownloadGeneration !== downloadGeneration) return;
        if (localFeed) {
          downloadedVersion = version;
          autoRestart = true;
          evaluateWait(true);
        } else {
          setState({ phase: "verifying", version, card: true });
        }
      },
      nativeDownloaded: ({ version }) => {
        if (activeDownloadGeneration !== downloadGeneration || localFeed) return;
        const resolved = version || state.version;
        if (!resolved) return;
        downloadedVersion = resolved;
        autoRestart = true;
        evaluateWait(true);
      },
      error: (error) => {
        if (pendingInstallVersion) {
          void recoverFromInstallFailure(pendingInstallVersion, error);
        } else if (state.phase === "downloading" || state.phase === "verifying") {
          handleDownloadError(error, activeDownloadGeneration);
        } else if (state.phase === "ready" || state.phase === "waiting") {
          log(`[updater] error while ready: ${error.message}`);
        }
      },
    });
  }

  async function runCheck(manual: boolean): Promise<void> {
    if (!enabled || checking || restarting) return;
    // Do not interrupt an in-flight download, verification, or wait.
    if (!manual && (state.phase === "downloading" || state.phase === "verifying" || state.phase === "waiting" || state.phase === "ready")) {
      return;
    }
    if (manual && (state.phase === "downloading" || state.phase === "verifying" || state.phase === "waiting" || state.phase === "ready")) {
      return;
    }
    checking = true;
    const previousState = state;
    if (manual) setState({ phase: "checking", card: state.card });
    try {
      const result = await driver.checkForUpdates();
      const found = result?.version?.trim();
      if (!found || compareSemver(found, currentVersion) <= 0) {
        if (manual) {
          setState({ phase: "upToDate", version: undefined, card: false });
        } else if (previousState.phase === "updated" || previousState.phase === "installFailed") {
          // Keep the post-restart result card visible.
        } else if (state.phase !== "idle") {
          setState({ phase: "idle", version: undefined, card: false });
        }
        return;
      }
      if (downloadedVersion === found) {
        if (manual) {
          autoRestart = true;
          evaluateWait(true);
        }
        return;
      }
      if (!manual && previousState.phase === "installFailed" && previousState.version && compareSemver(found, previousState.version) <= 0) {
        // Keep the post-restart failure card visible when the feed still offers that version.
        return;
      }
      const openCard = manual || found !== meta.laterVersion;
      setState({
        phase: inApplications ? "available" : "notInApplications",
        version: found,
        card: openCard,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (manual) {
        setState({ phase: "checkFailed", version: undefined, card: false });
      } else {
        log(`[updater] automatic check failed: ${message}`);
      }
    } finally {
      checking = false;
    }
  }

  async function performMoveToApplications(): Promise<void> {
    if (!enabled || state.phase !== "notInApplications" || restarting) return;
    const items = readActiveWork();
    if (items.length > 0) {
      const summary = summarizeWaiting(items);
      setState({
        phase: summary.extensionOnly ? "verifying" : "waiting",
        version: state.version,
        card: true,
        ...(summary.extensionOnly ? {} : { waitingFor: { agentIds: summary.agentIds, losesReply: summary.losesReply } }),
      });
      if (!movingWaitTimer) {
        movingWaitTimer = setInterval(() => {
          if (readActiveWork().length === 0) {
            clearMovingTimer();
            void executeMove();
          }
        }, waitPollMs);
        movingWaitTimer.unref?.();
      }
      return;
    }
    await executeMove();
  }

  async function executeMove(): Promise<void> {
    restarting = true;
    try {
      await persistPageStateBeforeRestart();
      await stopStack();
      allowNormalQuit = true;
      const moved = await options.moveToApplications();
      if (!moved) {
        allowNormalQuit = false;
        restarting = false;
        await restartStack().catch(() => undefined);
        setState({ phase: "notInApplications", version: state.version, card: true });
      }
    } catch (err) {
      allowNormalQuit = false;
      restarting = false;
      log(`[updater] moveToApplications failed: ${err instanceof Error ? err.message : String(err)}`);
      await restartStack().catch(() => undefined);
      setState({ phase: "notInApplications", version: state.version, card: true });
    }
  }

  return {
    getState: snapshotState,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async start() {
      if (!enabled) return;
      if (meta.pendingInstall) {
        const { from, to } = meta.pendingInstall;
        persistMeta({ pendingInstall: undefined });
        if (currentVersion === to) {
          setState({ phase: "updated", version: to, card: true });
        } else if (currentVersion === from) {
          setState({ phase: "installFailed", version: to, card: true });
        }
      }
      await runCheck(false);
      if (!checkTimer) {
        checkTimer = setInterval(() => void runCheck(false), checkIntervalMs);
        checkTimer.unref?.();
      }
    },
    stop() {
      clearWaitTimer();
      clearMovingTimer();
      if (checkTimer) {
        clearInterval(checkTimer);
        checkTimer = undefined;
      }
    },
    async check() {
      await runCheck(true);
    },
    async update() {
      if (!enabled || !state.version || restarting) return;
      if (state.phase === "notInApplications") return;
      if (downloadedVersion === state.version) {
        autoRestart = true;
        evaluateWait(true);
        return;
      }
      if (!["available", "downloadFailed", "damaged", "installFailed"].includes(state.phase)) return;
      const generation = ++downloadGeneration;
      activeDownloadGeneration = generation;
      setState({ phase: "downloading", version: state.version, card: true, progress: { done: 0, total: 0 } });
      try {
        await driver.downloadUpdate();
      } catch (err) {
        handleDownloadError(err instanceof Error ? err : new Error(String(err)), generation);
      }
    },
    cancel() {
      if (!enabled || state.phase !== "downloading") return;
      downloadGeneration++;
      driver.cancelDownload();
      if (state.version) persistMeta({ laterVersion: state.version });
      setState({ phase: "available", version: state.version, card: false });
    },
    later() {
      if (!enabled) return;
      if (state.version) persistMeta({ laterVersion: state.version });
      if (movingWaitTimer) {
        clearMovingTimer();
        setState({ phase: "notInApplications", version: state.version, card: false });
        return;
      }
      if (state.phase === "waiting" || state.phase === "ready") autoRestart = false;
      setState({ phase: state.phase, version: state.version, card: false, ...(state.waitingFor ? { waitingFor: state.waitingFor } : {}) });
    },
    openCard() {
      if (!enabled) return;
      if (downloadedVersion && downloadedVersion === state.version) {
        autoRestart = true;
        evaluateWait(true);
        return;
      }
      if (state.version) setState({ phase: state.phase, version: state.version, card: true });
    },
    async restartNow() {
      if (!enabled) return;
      if (state.phase !== "waiting" && state.phase !== "ready") return;
      if (movingWaitTimer) {
        clearMovingTimer();
        await executeMove();
        return;
      }
      if (!downloadedVersion) return;
      await performRestart();
    },
    async moveToApplications() {
      await performMoveToApplications();
    },
    close() {
      if (!enabled) return;
      if (state.phase === "updated") {
        setState({ phase: "idle", version: undefined, card: false });
      } else {
        setState({ phase: state.phase, version: state.version, card: false });
      }
    },
    markArrivalPlayed() {
      if (!enabled || !state.version) return;
      if (state.phase !== "available" && state.phase !== "notInApplications") return;
      if (meta.arrivalPlayedVersion === state.version) return;
      persistMeta({ arrivalPlayedVersion: state.version });
      emit();
    },
    openReleaseNotes() {
      if (!enabled || !state.version) return;
      openExternal(`${RELEASES_BASE_URL}${encodeURIComponent(state.version)}`);
    },
    takeReturnPath() {
      const returnPath = meta.returnPath;
      if (!returnPath) return null;
      persistMeta({ returnPath: undefined });
      return isSafeReturnPath(returnPath) ? returnPath : null;
    },
    takeDrafts() {
      const drafts = readDrafts(userData);
      fs.rmSync(path.join(userData, DRAFTS_FILE), { force: true });
      return drafts;
    },
    prepareForQuit() {
      if (!enabled || !downloadedVersion) return;
      persistMeta({ pendingInstall: { from: currentVersion, to: downloadedVersion } });
      allowNormalQuit = true;
    },
    shouldNormalQuit: () => allowNormalQuit || Boolean(downloadedVersion),
    isAllowingNormalQuit: () => allowNormalQuit,
  };
}

/** Loads the real driver at the first check, so the window does not wait for electron-updater. */
export function createLazyUpdateDriver(load: () => Promise<UpdateDriver>): UpdateDriver {
  const handlers: UpdateDriverEvents[] = [];
  let driver: UpdateDriver | undefined;
  let loading: Promise<UpdateDriver> | undefined;
  const ready = () => loading ??= load().then((loaded) => {
    for (const entry of handlers) loaded.on(entry);
    return driver = loaded;
  }).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return {
    on(entry) {
      handlers.push(entry);
      driver?.on(entry);
    },
    checkForUpdates: async () => (await ready()).checkForUpdates(),
    downloadUpdate: async () => (await ready()).downloadUpdate(),
    cancelDownload: () => driver?.cancelDownload(),
    quitAndInstall() {
      if (!driver) throw new Error("The updater is not loaded");
      driver.quitAndInstall();
    },
  };
}

/** Real electron-updater driver adapter. Only loaded when updater is enabled. */
export async function createElectronUpdateDriver(opts: {
  localFeedUrl?: string;
  userData?: string;
  nativeAutoUpdater: Pick<Electron.AutoUpdater, "on">;
  relaunchAndQuit: () => void;
  log?: (message: string) => void;
}): Promise<UpdateDriver> {
  const mod = await import("electron-updater");
  const resolved = ("autoUpdater" in mod ? mod : (mod as unknown as { default: typeof import("electron-updater") }).default);
  const { autoUpdater, CancellationToken } = resolved;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = !opts.localFeedUrl;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = opts.log ? {
    info: (m: unknown) => opts.log!(String(m)),
    warn: (m: unknown) => opts.log!(String(m)),
    error: (m: unknown) => opts.log!(String(m)),
    debug: () => {},
  } : null;

  if (opts.localFeedUrl) {
    autoUpdater.forceDevUpdateConfig = true;
    if (opts.userData) {
      fs.mkdirSync(opts.userData, { recursive: true });
      const configPath = path.join(opts.userData, "dev-app-update.yml");
      fs.writeFileSync(
        configPath,
        `provider: generic\nurl: ${JSON.stringify(opts.localFeedUrl)}\nupdaterCacheDirName: mage-dev-updater\n`,
        { mode: 0o600 },
      );
      autoUpdater.updateConfigPath = configPath;
    }
    autoUpdater.setFeedURL({ provider: "generic", url: opts.localFeedUrl });
  }

  let token: InstanceType<typeof CancellationToken> | undefined;
  let pendingVersion = "";

  return {
    on(handlers) {
      autoUpdater.on("download-progress", (progress) => {
        handlers.progress?.({ transferred: progress.transferred, total: progress.total });
      });
      autoUpdater.on("update-downloaded", (info) => {
        pendingVersion = info.version;
        handlers.downloaded?.({ version: info.version });
      });
      autoUpdater.on("error", (error) => {
        handlers.error?.(error instanceof Error ? error : new Error(String(error)));
      });
      if (!opts.localFeedUrl) {
        opts.nativeAutoUpdater.on("update-downloaded", () => {
          handlers.nativeDownloaded?.({ version: pendingVersion });
        });
        opts.nativeAutoUpdater.on("error", (error) => {
          handlers.error?.(error instanceof Error ? error : new Error(String(error)));
        });
      }
    },
    async checkForUpdates() {
      const result = await autoUpdater.checkForUpdates();
      const version = result?.updateInfo?.version;
      return version ? { version } : null;
    },
    async downloadUpdate() {
      token = new CancellationToken();
      await autoUpdater.downloadUpdate(token);
    },
    cancelDownload() {
      token?.cancel();
      token = undefined;
    },
    quitAndInstall() {
      if (opts.localFeedUrl) {
        opts.relaunchAndQuit();
      } else {
        autoUpdater.quitAndInstall(false, true);
      }
    },
  };
}
