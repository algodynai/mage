import { createSignal } from "solid-js";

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

export interface DesktopUpdateBridge {
  getState(): Promise<UpdateState | null>;
  subscribe(listener: (state: UpdateState | null) => void): () => void;
  check(): Promise<UpdateState | null>;
  update(): Promise<UpdateState | null>;
  cancel(): Promise<UpdateState | null>;
  later(): Promise<UpdateState | null>;
  openCard(): Promise<UpdateState | null>;
  restartNow(): Promise<UpdateState | null>;
  moveToApplications(): Promise<UpdateState | null>;
  close(): Promise<UpdateState | null>;
  markArrivalPlayed(): Promise<UpdateState | null>;
  openReleaseNotes(): Promise<null>;
  takeDrafts(): Promise<Record<string, string>>;
  onCaptureRequest(collector: () => unknown): () => void;
}

declare global {
  interface Window {
    mageDesktopUpdate?: DesktopUpdateBridge;
  }
}

const [updateState, setUpdateState] = createSignal<UpdateState | null>(null);
const [navRailCount, setNavRailCount] = createSignal(0);
const [accountMenuOpen, setAccountMenuOpen] = createSignal(false);
const [restoredDraftRevision, setRestoredDraftRevision] = createSignal(0);

const draftSources = new Map<string, () => string>();
const restoredDrafts = new Map<string, string>();

let initializedBridge: DesktopUpdateBridge | undefined;
let cleanupSubscription: (() => void) | undefined;
let cleanupCapture: (() => void) | undefined;

export { updateState, restoredDraftRevision, setAccountMenuOpen };

export function navRailVisible(): boolean {
  return navRailCount() > 0;
}

export function setNavRailMounted(mounted: boolean): void {
  setNavRailCount((count) => Math.max(0, count + (mounted ? 1 : -1)));
}

export function updateCardVisible(): boolean {
  return navRailVisible() && !accountMenuOpen() && Boolean(updateState()?.card);
}

export function hasUpdateDot(state: UpdateState | null): boolean {
  if (!state || !state.version || state.card) return false;
  return ["available", "downloadFailed", "damaged", "installFailed", "notInApplications", "waiting", "ready"].includes(state.phase);
}

export function isUpdateFailurePhase(phase: UpdatePhase): boolean {
  return phase === "downloadFailed" || phase === "damaged" || phase === "installFailed" || phase === "notInApplications";
}

export function registerDraftSource(key: string, getText: () => string): () => void {
  draftSources.set(key, getText);
  return () => {
    if (draftSources.get(key) === getText) draftSources.delete(key);
  };
}

export function collectUnsentDrafts(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, getText] of draftSources) {
    const value = getText();
    if (value && value.length > 0) result[key] = value;
  }
  return result;
}

export function seedRestoredDrafts(drafts: Record<string, string>): void {
  for (const [key, value] of Object.entries(drafts)) {
    if (typeof value === "string" && value.length > 0) restoredDrafts.set(key, value);
  }
  setRestoredDraftRevision((n) => n + 1);
}

export function hasRestoredDraft(key: string): boolean {
  return restoredDrafts.has(key);
}

export function takeRestoredDraft(key: string): string | undefined {
  const value = restoredDrafts.get(key);
  if (value !== undefined) restoredDrafts.delete(key);
  return value;
}

export function takeRestoredDraftsWithPrefix(prefix: string): Array<[string, string]> {
  const matched: Array<[string, string]> = [];
  for (const [key, value] of restoredDrafts) {
    if (!key.startsWith(prefix)) continue;
    matched.push([key, value]);
    restoredDrafts.delete(key);
  }
  return matched;
}

export function initDesktopUpdate(): void {
  const bridge = window.mageDesktopUpdate;
  if (!bridge) {
    setUpdateState(null);
    return;
  }
  if (initializedBridge === bridge) return;
  cleanupSubscription?.();
  cleanupCapture?.();
  initializedBridge = bridge;

  cleanupSubscription = bridge.subscribe((next) => {
    setUpdateState(next);
  });
  cleanupCapture = bridge.onCaptureRequest(() => ({
    path: `${window.location.pathname}${window.location.search}${window.location.hash}`,
    drafts: collectUnsentDrafts(),
  }));

  void bridge.getState().then((initial) => {
    if (initializedBridge === bridge) setUpdateState(initial);
  }).catch(() => undefined);

  void bridge.takeDrafts().then((drafts) => {
    if (initializedBridge !== bridge || !drafts) return;
    seedRestoredDrafts(drafts);
  }).catch(() => undefined);
}

async function runBridgeCommand(action: (bridge: DesktopUpdateBridge) => Promise<UpdateState | null>): Promise<void> {
  const bridge = window.mageDesktopUpdate;
  if (!bridge) return;
  try {
    const next = await action(bridge);
    setUpdateState(next);
  } catch {
    // Bridge errors leave the current state unchanged.
  }
}

export function checkForUpdates(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.check());
}

export function startAppUpdate(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.update());
}

export function cancelAppUpdate(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.cancel());
}

export function deferAppUpdate(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.later());
}

export function openUpdateCard(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.openCard());
}

export function restartNowForUpdate(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.restartNow());
}

export function moveAppToApplications(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.moveToApplications());
}

export function closeUpdateCard(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.close());
}

export function markUpdateArrivalPlayed(): Promise<void> {
  return runBridgeCommand((bridge) => bridge.markArrivalPlayed());
}

export function openUpdateReleaseNotes(): void {
  void window.mageDesktopUpdate?.openReleaseNotes().catch(() => undefined);
}

export function describeWaiting(
  waitingFor: { agentIds: string[]; losesReply: boolean } | undefined,
  agentName: (id: string) => string,
): { title: string; body: string } {
  const ids = waitingFor?.agentIds ?? [];
  const losesReply = waitingFor?.losesReply ?? true;
  if (ids.length === 0) {
    return {
      title: "Mage restarts when running work finishes",
      body: "If you restart now, that work stops.",
    };
  }
  if (ids.length === 1) {
    const name = agentName(ids[0]);
    return {
      title: `Mage restarts when ${name} finishes`,
      body: losesReply
        ? `If you restart now, ${name}'s current reply is lost.`
        : `If you restart now, ${name} drops its current step, then carries on.`,
    };
  }
  return {
    title: `Mage restarts when ${ids.length} agents finish`,
    body: losesReply
      ? "If you restart now, their current replies are lost."
      : "If you restart now, they drop their current step, then carry on.",
  };
}

export function formatMegabytes(bytes: number): number {
  return Math.max(0, Math.round(bytes / 1_000_000));
}

export function resetDesktopUpdateForTests(): void {
  cleanupSubscription?.();
  cleanupCapture?.();
  cleanupSubscription = undefined;
  cleanupCapture = undefined;
  initializedBridge = undefined;
  setUpdateState(null);
  setNavRailCount(0);
  setAccountMenuOpen(false);
  draftSources.clear();
  restoredDrafts.clear();
  setRestoredDraftRevision(0);
}
