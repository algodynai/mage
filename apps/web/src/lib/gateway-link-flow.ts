import { createSignal, onCleanup, onMount } from "solid-js";
import {
  RelayLinkApiError,
  cancelLink,
  fetchLinkStatus,
  openConsentPage,
  startLink,
  type LinkAttemptView,
} from "../api/relay-link";

const POLL_MS = 1500;
const LEAVE_WAIT_MS = 25_000;

export type PendingSetupLink = { attemptId: string; controlToken: string; expiresAt: string };
export type PendingAttempt = PendingSetupLink & { consentUrl?: string };

const pendingSetupKey = "mage:desktop-setup-link";
const clearPendingSetupLink = () => sessionStorage.removeItem(pendingSetupKey);

export function readPendingSetupLink(): PendingSetupLink | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(pendingSetupKey) ?? "null") as PendingSetupLink | null;
    if (saved && typeof saved.attemptId === "string" && typeof saved.controlToken === "string" &&
      typeof saved.expiresAt === "string" && Number.isFinite(Date.parse(saved.expiresAt))) return saved;
  } catch { /* Ignore an invalid saved attempt. */ }
  clearPendingSetupLink();
}

export function relayLinkErrorText(cause: unknown): string {
  return cause instanceof RelayLinkApiError ? cause.message : "The request failed. Try again.";
}

export function attemptMessage(view: LinkAttemptView): string {
  if (view.status === "linked") return `Linked ${view.name}.`;
  if (view.status === "denied") return "The link was refused on the remote gateway.";
  if (view.status === "cancelled") return "The link was cancelled.";
  if (view.status === "expired") return "The link request expired. Start again.";
  return view.message ?? "The link did not finish. Start again.";
}

/** The host of a gateway address, or undefined when the address is not a URL. */
export function hostOf(address: string): string | undefined {
  try {
    return new URL(address).hostname || undefined;
  } catch {
    return undefined;
  }
}

const TERMINAL: LinkAttemptView["status"][] = ["linked", "denied", "cancelled", "expired", "failed", "uncertain"];

export type LinkFlowOptions = {
  /** Wizard: save the pending attempt in session storage and resume it after a reload. */
  persistPending?: boolean;
  /** Wizard: run after a linked result instead of showing the result message. */
  onLinked?: () => Promise<void>;
  /** Settings: run after a terminal result, once its message is set. */
  onTerminal?: (view: LinkAttemptView) => Promise<void> | void;
  /** Settings: run after an immediate open-gateway link. */
  onImmediateLinked?: (name: string) => Promise<void> | void;
  /** Settings: close the dialog after a result or a lost attempt. */
  onFinish?: () => void;
  registerLeave?: (leave: () => Promise<boolean>) => void;
};

export type LinkFlow = ReturnType<typeof createGatewayLinkFlow>;

/**
 * The one attempt flow of a gateway link: start, poll, cancel, resume after a pause and the wizard's leave hook.
 * The saved-links list, its refresh cycle and disconnect stay with the page that owns them.
 */
export function createGatewayLinkFlow(options: LinkFlowOptions = {}) {
  const [remote, setRemote] = createSignal("");
  const [name, setName] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [pending, setPending] = createSignal<PendingAttempt | undefined>(options.persistPending ? readPendingSetupLink() : undefined);
  const [host, setHost] = createSignal<string>();
  const [result, setResult] = createSignal<LinkAttemptView>();
  const [notice, setNotice] = createSignal<string>();
  const [error, setError] = createSignal<string>();
  const [paused, setPaused] = createSignal(false);
  const [leaving, setLeaving] = createSignal(false);
  let starting: Promise<BeginOutcome> | undefined;
  let cancelling: Promise<LinkAttemptView> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = 0;
  let unmounted = false;

  const stopPolling = () => {
    polling += 1;
    clearTimeout(timer);
  };
  onCleanup(() => {
    unmounted = true;
    stopPolling();
  });

  const clearPending = () => {
    setPending(undefined);
    if (options.persistPending) clearPendingSetupLink();
  };

  const unknownAttempt = (cause: unknown) => cause instanceof RelayLinkApiError && cause.code === "unknown_attempt";

  const poll = (attempt: PendingAttempt) => {
    setPaused(false);
    setError(undefined);
    const round = ++polling;
    const tick = async () => {
      try {
        const view = await fetchLinkStatus(attempt.attemptId, attempt.controlToken);
        if (round !== polling) return;
        if (!host() && view.remote) setHost(hostOf(view.remote));
        if (TERMINAL.includes(view.status)) {
          clearPending();
          setResult(view);
          options.onFinish?.();
          if (view.status === "linked" && options.onLinked) { await options.onLinked(); return; }
          await options.onTerminal?.(view);
          return;
        }
      } catch (cause) {
        if (round !== polling) return;
        if (unknownAttempt(cause)) {
          clearPending();
          options.onFinish?.();
        } else if (pending()) setPaused(true);
        setError(relayLinkErrorText(cause));
        return;
      }
      timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
  };

  onMount(() => { const saved = pending(); if (saved) poll(saved); });

  type BeginOutcome = "pending" | "linked" | "error" | "stale";

  const runBegin = async (remoteAddress: string, gatewayName?: string): Promise<BeginOutcome> => {
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    setNotice(undefined);
    stopPolling();
    const round = polling;
    setHost(hostOf(remoteAddress));
    try {
      const started = await startLink(remoteAddress, gatewayName);
      if (unmounted) return "stale";
      if (started.kind === "linked") {
        if (round !== polling) return "stale";
        if (options.onLinked) {
          setResult({ status: "linked", name: started.name, remote: remoteAddress });
          await options.onLinked();
          return "linked";
        }
        setNotice(`Linked ${started.name}. This gateway needs no sign-in.`);
        options.onFinish?.();
        await options.onImmediateLinked?.(started.name);
        return "linked";
      }
      const attempt: PendingSetupLink = { attemptId: started.attemptId, controlToken: started.controlToken, expiresAt: started.expiresAt };
      if (options.persistPending) sessionStorage.setItem(pendingSetupKey, JSON.stringify(attempt));
      const next: PendingAttempt = { ...attempt, consentUrl: started.consentUrl };
      if (round !== polling && !leaving()) setPaused(true);
      setPending(next);
      if (round !== polling) return "stale";
      if (started.recoveryNote) setNotice(started.recoveryNote);
      openConsentPage(started.consentUrl);
      poll(next);
      return "pending";
    } catch (cause) {
      if (!unmounted && round === polling) setError(relayLinkErrorText(cause));
      return "error";
    } finally {
      if (!unmounted) setBusy(false);
    }
  };

  const begin = (remoteAddress: string, gatewayName?: string): Promise<BeginOutcome> => {
    const promise: Promise<BeginOutcome> = runBegin(remoteAddress, gatewayName)
      .finally(() => { if (starting === promise) starting = undefined; });
    starting = promise;
    return promise;
  };

  const submitDisabled = () => busy() || leaving() || pending() !== undefined || remote().trim() === "";

  const submit = (): Promise<BeginOutcome> => {
    if (busy() || leaving() || pending() || remote().trim() === "") return Promise.resolve("stale");
    return begin(remote().trim(), name().trim() || undefined);
  };

  const cancelAttempt = (attempt: PendingAttempt) => {
    if (cancelling) return cancelling;
    const request = cancelLink(attempt.attemptId, attempt.controlToken).finally(() => {
      if (cancelling === request) cancelling = undefined;
    });
    cancelling = request;
    return request;
  };

  const cancel = async () => {
    const attempt = pending();
    if (!attempt || busy() || leaving()) return;
    setError(undefined);
    setBusy(true);
    stopPolling();
    const round = polling;
    try {
      const view = await cancelAttempt(attempt);
      if (unmounted || round !== polling) return;
      clearPending();
      setResult(view);
      options.onFinish?.();
      if (view.status === "linked") {
        if (options.onLinked) await options.onLinked();
        else await options.onTerminal?.(view);
      }
    } catch (cause) {
      if (unmounted || round !== polling) return;
      if (unknownAttempt(cause)) {
        clearPending();
        options.onFinish?.();
      } else if (pending()) setPaused(true);
      setError(relayLinkErrorText(cause));
    } finally {
      if (!unmounted && round === polling) setBusy(false);
    }
  };

  const resume = () => {
    const attempt = pending();
    if (attempt) poll(attempt);
  };

  const resetForm = () => {
    setRemote("");
    setName("");
    setError(undefined);
  };

  const retryLinked = () => {
    if (!options.onLinked) return;
    void options.onLinked().catch((cause) => setError(relayLinkErrorText(cause)));
  };

  options.registerLeave?.(async () => {
    setLeaving(true);
    if (cancelling) setBusy(false);
    setError(undefined);
    stopPolling();
    let cancellation: Promise<LinkAttemptView> | undefined;
    let deadline: ReturnType<typeof setTimeout>;
    const waitLimit = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new RelayLinkApiError("wait_timeout", 408, "The gateway did not reply. Try again.")), LEAVE_WAIT_MS);
    });
    try {
      // Keep the request alive so a late reply still gives us the attempt to cancel.
      await Promise.race([starting, waitLimit]);
      const attempt = pending();
      if (attempt) {
        cancellation = cancelAttempt(attempt);
        await Promise.race([cancellation, waitLimit]);
        clearPending();
      }
      return true;
    } catch (cause) {
      if (unknownAttempt(cause)) { clearPending(); return true; }
      setPaused(true);
      setError(relayLinkErrorText(cause));
      return false;
    } finally {
      if (cancelling === cancellation) cancelling = undefined;
      clearTimeout(deadline!);
      setLeaving(false);
    }
  });

  return {
    remote, setRemote,
    name, setName,
    busy,
    pending,
    host,
    result,
    notice,
    error,
    paused,
    leaving,
    submitDisabled,
    submit,
    begin,
    cancel,
    resume,
    resetForm,
    retryLinked,
  };
}
