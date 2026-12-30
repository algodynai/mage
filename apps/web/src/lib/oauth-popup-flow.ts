import { createSignal, getOwner, onCleanup } from "solid-js";
import { normalizeMcpServerUrl } from "@mage/shared/mcp-url";
import { fetchMcpOAuthStatus, type McpFailedAttempt, type McpOAuthServerStatus, type McpOAuthStatus } from "../api/mcp-oauth-client";
import type { GatewayName } from "../api/gateway";
import { isDesktopWindow } from "./desktop-window";
import { oauthAuthorizeUrl, readOAuthStatus, startLocalOAuth, startRemoteOAuth, type OAuthScope, type OAuthStatus } from "../api/oauth";

const POPUP_FEATURES = "width=520,height=640";
/** What a control shows in the desktop app while the sign-in runs in the default browser. */
export const DESKTOP_SIGN_IN_WAITING = "Finish sign-in in your browser…";
/** Total time of one flow, from the click to the verdict. */
export const OAUTH_FLOW_TIMEOUT_MS = 5 * 60_000;
export const OAUTH_POLL_INTERVAL_MS = 2_000;
/** Time for the baseline read and for the start request. Each one has its own deadline. */
export const OAUTH_PREPARE_TIMEOUT_MS = 30_000;
const MAX_POLL_FAILURES = 3;

export type OAuthFlowFailure = "popup_blocked" | "start_failed" | "status_failed" | "closed" | "timed_out" | "denied" | "unconfirmed" | "attempt_failed";

export type OAuthFlowState =
  | { phase: "idle" }
  | { phase: "preparing" }
  | { phase: "waiting" }
  | { phase: "connected" }
  | { phase: "failed"; reason: OAuthFlowFailure; message: string; /** What the page read for an `attempt_failed` ending. */ detail?: string };

/** What the page reads from the remote after each poll. */
export type OAuthVerdict = "connected" | "denied" | "pending" | { failed: string };

export type OAuthFlowRequest<Snapshot> = {
  /** Reads the remote status. A failed read must throw. */
  read: (signal: AbortSignal) => Promise<Snapshot>;
  /** Returns the provider URL. `undefined` means that the remote needs no authorization. */
  start: (signal: AbortSignal) => Promise<string | undefined>;
  /** Deadline of `start`. A slow call, such as an MCP add, can need more than the default. */
  startTimeoutMs?: number;
  /** Compares a fresh status with the status before the start. */
  verdict: (before: Snapshot, now: Snapshot) => OAuthVerdict;
  /** False when the status cannot tell a new grant from an old grant. */
  canProve: (before: Snapshot) => boolean;
  /** Runs once after a proven success. */
  onConnected: () => void | Promise<void>;
};

export function coreOAuthPopupRequest(
  agent: string, provider: string, scope: OAuthScope, gateway: GatewayName,
  withScopes: (authorize: (scopes: string[]) => string | Promise<string>) => Promise<string>,
  onConnected: OAuthFlowRequest<OAuthStatus>["onConnected"],
  connected = (status: OAuthStatus) => status.state === undefined ? status.connected : status.state === "connected",
): OAuthFlowRequest<OAuthStatus> {
  let required: string[] = [];
  return {
    read: (signal) => readOAuthStatus(agent, provider, scope, gateway, signal),
    start: (signal) => withScopes((scopes) => {
      required = scopes;
      if (gateway !== undefined) return startRemoteOAuth(gateway, agent, scope, { kind: "core", provider, scopes }, signal);
      if (isDesktopWindow()) return startLocalOAuth(agent, scope, { kind: "core", provider, scopes }, signal);
      return new URL(oauthAuthorizeUrl(agent, provider, scope, scopes), window.location.origin).href;
    }),
    verdict: (before, now) => {
      if (!connected(now) || (connected(before) && (before.connectedAt === undefined || before.connectedAt === now.connectedAt))) return "pending";
      return required.every((scopeName) => now.scopes?.includes(scopeName)) ? "connected" : "denied";
    },
    canProve: (before) => !connected(before) || before.connectedAt !== undefined,
    onConnected,
  };
}

/**
 * The failed sign-in of this server URL that is newer than the first read. Without a URL,
 * a first read, or a report from the gateway, there is none and the flow keeps waiting.
 */
export function newMcpFailedAttempt(url: string | undefined, before: McpOAuthStatus | undefined, now: McpOAuthStatus): McpFailedAttempt | undefined {
  const wanted = url ? normalizeMcpServerUrl(url) : null;
  if (wanted === null || !before) return undefined;
  const find = (status: McpOAuthStatus) => status.failedAttempts.find((item) => normalizeMcpServerUrl(item.url) === wanted);
  const failed = find(now);
  return failed && failed.at !== find(before)?.at ? failed : undefined;
}

export function mcpOAuthPopupRequest(
  gateway: GatewayName, agent: string, server: string, scope: OAuthScope,
  onConnected: OAuthFlowRequest<McpOAuthStatus>["onConnected"], { selectOnRead = false } = {},
): OAuthFlowRequest<McpOAuthStatus> {
  const findServer = (status: McpOAuthStatus): McpOAuthServerStatus | undefined => status.servers.find((item) => item.name === server);
  const read = (signal: AbortSignal) => fetchMcpOAuthStatus(agent, scope, gateway, signal);
  return {
    read: selectOnRead ? async (signal) => {
      const status = await read(signal);
      const selected = findServer(status);
      return { ...status, servers: selected ? [selected] : [] };
    } : read,
    start: async (signal) => {
      if (gateway !== undefined) return startRemoteOAuth(gateway, agent, scope, { kind: "mcp", server }, signal);
      // The default browser has no session here, so the desktop app asks for the provider URL itself.
      if (isDesktopWindow()) return startLocalOAuth(agent, scope, { kind: "mcp", server }, signal);
      return new URL(`/api/mcp/oauth/authorize?${new URLSearchParams({ agent, server, scope })}`, window.location.origin).href;
    },
    verdict: (before, now) => {
      const failed = newMcpFailedAttempt(findServer(now)?.url, before, now);
      if (failed) return { failed: failed.kind };
      return findServer(now)?.state === "connected" && findServer(before)?.state !== "connected" ? "connected" : "pending";
    },
    canProve: (before) => findServer(before)?.state !== "connected",
    onConnected,
  };
}

const MESSAGES: Record<OAuthFlowFailure, string> = {
  popup_blocked: "The browser blocked the sign-in window. Allow pop-ups for this page and try again.",
  start_failed: "Failed to start the connection.",
  status_failed: "Could not read the connection status. Check the gateway and try again.",
  closed: "The sign-in window closed before the connection finished.",
  timed_out: "The connection did not finish in time. Try again.",
  denied: "The provider did not grant the required access.",
  unconfirmed: "The gateway cannot confirm a new connection. Check the connection status.",
  attempt_failed: "Sign-in failed. Try again.",
};

/** The deadline rejects even when `run` ignores its signal. */
function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, parent: AbortSignal, ms: number): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    const forward = () => controller.abort(parent.reason);
    const stop = () => reject(controller.signal.reason ?? new DOMException("Aborted", "AbortError"));
    parent.addEventListener("abort", forward, { once: true });
    controller.signal.addEventListener("abort", stop, { once: true });
    run(controller.signal).then(resolve, reject).finally(() => {
      clearTimeout(timer);
      parent.removeEventListener("abort", forward);
    });
  });
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

let flowCounter = 0;

/**
 * One sign-in flow at a time for one control. Call `begin` from the click
 * handler: on the web it opens the blank popup before any asynchronous work.
 * The desktop app opens no popup, only the provider page in the default browser.
 * The flow trusts no message from the popup. It decides only from fresh remote status
 * that it reads through the relay. A newer `begin`, `cancel`, or disposal ends
 * the older flow, and the older flow changes nothing after that.
 */
export function createOAuthPopupFlow() {
  const [state, setState] = createSignal<OAuthFlowState>({ phase: "idle" });
  let generation = 0;
  let abort: AbortController | undefined;
  let popup: Window | null = null;

  const closePopup = () => {
    try { popup?.close(); } catch { /* A closed or foreign window needs no cleanup. */ }
    popup = null;
  };
  const cancel = () => {
    generation++;
    abort?.abort();
    abort = undefined;
    closePopup();
    setState({ phase: "idle" });
  };
  if (getOwner()) onCleanup(() => { generation++; abort?.abort(); closePopup(); });

  async function begin<Snapshot>(request: OAuthFlowRequest<Snapshot>): Promise<OAuthFlowState> {
    // One budget runs from the click. The first read, the start, every pause, and every poll share it.
    const deadline = Date.now() + OAUTH_FLOW_TIMEOUT_MS;
    const remaining = () => Math.max(0, deadline - Date.now());
    cancel();
    const mine = generation;
    const current = () => mine === generation;
    const controller = new AbortController();
    abort = controller;
    flowCounter += 1;
    // The desktop app signs in with the default browser, which has the sessions of the user.
    const desktop = isDesktopWindow();
    // On the web, the blank window opens inside the click event. Later steps only navigate it.
    const opened = desktop ? null : window.open("", `mage-oauth-${flowCounter}`, POPUP_FEATURES);
    if (!desktop && !opened) return finish({ phase: "failed", reason: "popup_blocked", message: MESSAGES.popup_blocked });
    popup = opened;
    setState({ phase: "preparing" });
    const fail = (reason: OAuthFlowFailure, message = MESSAGES[reason], detail?: string): OAuthFlowState => {
      closePopup();
      return finish({ phase: "failed", reason, message, ...(detail === undefined ? {} : { detail }) });
    };
    function finish(next: OAuthFlowState): OAuthFlowState {
      if (current()) setState(next);
      return next;
    }
    let before: Snapshot;
    try {
      before = await withDeadline(request.read, controller.signal, Math.min(OAUTH_PREPARE_TIMEOUT_MS, remaining()));
    } catch {
      if (!current()) return state();
      return fail(remaining() === 0 ? "timed_out" : "status_failed");
    }
    if (!current()) return state();
    if (remaining() === 0) return fail("timed_out");
    let url: string | undefined;
    try {
      url = await withDeadline(request.start, controller.signal, Math.min(request.startTimeoutMs ?? OAUTH_PREPARE_TIMEOUT_MS, remaining()));
    } catch (cause) {
      if (!current()) return state();
      return remaining() === 0 ? fail("timed_out") : fail("start_failed", cause instanceof Error && cause.message ? cause.message : MESSAGES.start_failed);
    }
    if (!current()) return state();
    if (remaining() === 0) return fail("timed_out");
    if (url === undefined) {
      closePopup();
      return finish({ phase: "idle" });
    }
    try {
      // The relay checks the URL. The popup still opens only a web address.
      if (!["http:", "https:"].includes(new URL(url).protocol)) return fail("start_failed", "The remote gateway returned an unsafe authorization address.");
    } catch {
      return fail("start_failed", "The remote gateway returned an unusable authorization address.");
    }
    try {
      // With `noopener` the answer is always `null`, so it says nothing about a blocked window.
      if (!opened) window.open(url, "_blank", "noopener,noreferrer");
      else if (opened.closed) return fail("closed");
      else opened.location.href = url;
    } catch {
      // The desktop app has no sign-in window, so none can be closed.
      return fail(desktop ? "start_failed" : "closed");
    }
    setState({ phase: "waiting" });
    let failures = 0;
    while (current()) {
      try {
        const now = await withDeadline((signal) => request.read(signal), controller.signal, Math.min(OAUTH_PREPARE_TIMEOUT_MS, remaining()));
        if (!current()) return state();
        // An answer that arrives after the budget ended must not report success.
        if (remaining() === 0) return fail(request.canProve(before) ? "timed_out" : "unconfirmed");
        failures = 0;
        const verdict = request.verdict(before, now);
        if (typeof verdict === "object") return fail("attempt_failed", MESSAGES.attempt_failed, verdict.failed);
        if (verdict === "connected") {
          closePopup();
          finish({ phase: "connected" });
          await request.onConnected();
          return state();
        }
        if (verdict === "denied") return fail("denied");
      } catch {
        if (!current()) return state();
        failures += 1;
        if (remaining() === 0) return fail(request.canProve(before) ? "timed_out" : "unconfirmed");
        if (failures >= MAX_POLL_FAILURES) return fail("status_failed");
      }
      if (remaining() === 0) return fail(request.canProve(before) ? "timed_out" : "unconfirmed");
      await pause(Math.min(OAUTH_POLL_INTERVAL_MS, remaining()), controller.signal);
    }
    return state();
  }

  return { state, begin, cancel };
}
