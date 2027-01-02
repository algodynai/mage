import { For, Show, createMemo, createSignal, createUniqueId, onCleanup, type JSX } from "solid-js";
import { SearchPicker } from "../components/SearchPicker";
import { Icon } from "../components/ui/Icon";
import type { GatewayName } from "../api/gateway";
import { errorText, modelAccessPath, request, SetupError, type Access, type Attempt } from "./api";

// The sign-in and key logic that the Model access dialog, onboarding and Settings > Providers share.

const shortList = ["anthropic", "openai", "google", "openrouter", "zai", "opencode", "deepseek"];
const POLL_TIMEOUT_MS = 8_000;
const REPLACE_QUESTION = "Replace the current credential for this provider?";

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.finally(() => signal.removeEventListener("abort", onAbort)).then(resolve, reject);
  });
}

/** A question that the gateway asks before it goes on. `row` is the provider, or "key" for the key form. */
export type Question = { row: string; code: "warning_required" | "replacement_required"; message: string; accept: () => Promise<void> };

/**
 * The browser sign-ins: start, poll, sign-in code and cancel, with one error line for each row.
 * `reload` reads the logins again after each ended attempt.
 */
export function createModelSignIn(options: {
  /** The linked gateway whose logins change. Unset: the gateway that serves the page. */
  gateway?: GatewayName;
  reload: () => unknown;
  ask: (question: Question) => void;
  onDetachedActionSettled?: () => void;
}) {
  const path = (rest: string) => modelAccessPath(options.gateway, `model-access/${rest}`);
  const attemptPath = (attempt: Attempt) => path(`oauth/attempts/${encodeURIComponent(attempt.handle)}`);
  const [attempts, setAttempts] = createSignal<Attempt[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [rowErrors, setRowErrors] = createSignal<Record<string, string>>({});
  const [pollErrors, setPollErrors] = createSignal<Record<string, string>>({});
  const setRowError = (id: string, message: string) => setRowErrors((all) => ({ ...all, [id]: message }));
  const setPollError = (id: string, message: string) => setPollErrors((all) => ({ ...all, [id]: message }));
  // Rows whose alert came from Submit code. It goes stale once the code prompt closes.
  const codeErrors = new Set<string>();
  const clearRowErrors = (id: string) => { codeErrors.delete(id); setRowError(id, ""); setPollError(id, ""); };
  const rowError = (id: string) => rowErrors()[id] || pollErrors()[id];
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const isWaiting = (state: Attempt["state"]) => state === "waiting-browser" || state === "waiting-code";
  const updateAttempt = (attempt: Attempt) => setAttempts((rows) => {
    const other = rows.filter((row) => row.provider !== attempt.provider);
    return isWaiting(attempt.state) ? [...other, attempt] : other;
  });
  const perform = async (action: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    setError("");
    try { await action(); } catch (cause) { setError(errorText(cause)); } finally {
      setBusy(false);
      if (disposed) options.onDetachedActionSettled?.();
    }
  };
  const finish = async (attempt: Attempt, fromPoll = false) => {
    // A completed sign-in keeps its row waiting until the new login is read, so the old state does not flash.
    if (attempt.state === "done") await options.reload();
    updateAttempt(attempt);
    setPollError(attempt.provider, "");
    if (attempt.state === "failed") {
      setRowError(attempt.provider, attempt.message ?? "Sign-in failed. Try again.");
    } else if (!fromPoll || !isWaiting(attempt.state) || (codeErrors.has(attempt.provider) && attempt.state !== "waiting-code")) {
      setRowError(attempt.provider, "");
    }
    // Pi can save the new login even when the attempt ends in another way.
    if (attempt.state === "failed" || attempt.state === "cancelled") await options.reload();
  };
  const activePolls = new Map<string, AbortController>();
  const abortPoll = (provider: string) => {
    activePolls.get(provider)?.abort();
    activePolls.delete(provider);
  };
  const pollAttempt = async (current: Attempt) => {
    if (activePolls.has(current.provider)) return;
    const controller = new AbortController();
    activePolls.set(current.provider, controller);
    const timeoutId = setTimeout(() => controller.abort(), POLL_TIMEOUT_MS);
    const isCurrent = () => !disposed && !controller.signal.aborted && activePolls.get(current.provider) === controller
      && !busy() && attempts().some((row) => row.handle === current.handle);
    try {
      const next = await raceAbort(
        request<Attempt>(attemptPath(current), "GET", undefined, controller.signal),
        controller.signal,
      );
      if (isCurrent()) await finish(next, true);
    } catch (cause) {
      if (!isCurrent()) return;
      if (cause instanceof SetupError && cause.code === "attempt_not_found") {
        setPollError(current.provider, "");
        setRowError(current.provider, errorText(cause));
        updateAttempt({ ...current, state: "failed" });
        await options.reload();
      } else {
        setPollError(current.provider, errorText(cause));
      }
    } finally {
      clearTimeout(timeoutId);
      if (activePolls.get(current.provider) === controller) activePolls.delete(current.provider);
    }
  };
  const timer = setInterval(() => {
    if (disposed || busy() || !attempts().length) return;
    for (const current of attempts()) void pollAttempt(current);
  }, 1000);
  onCleanup(() => {
    clearInterval(timer);
    for (const controller of activePolls.values()) controller.abort();
    activePolls.clear();
  });

  const signIn = async (id: string, warningAccepted = false, replace = false): Promise<void> => {
    abortPoll(id);
    clearRowErrors(id);
    try { await finish(await request<Attempt>(path(`oauth/${id}`), "POST", { warningAccepted, replace })); }
    catch (cause) {
      if (cause instanceof SetupError && cause.code === "warning_required") {
        options.ask({ row: id, code: "warning_required", message: cause.message, accept: () => signIn(id, true, replace) });
      } else if (cause instanceof SetupError && cause.code === "replacement_required") {
        options.ask({ row: id, code: "replacement_required", message: REPLACE_QUESTION, accept: () => signIn(id, warningAccepted, true) });
      } else {
        setRowError(id, errorText(cause));
      }
    }
  };
  const updateAttemptAction = async (attempt: Attempt, suffix: "answer" | "cancel", body?: unknown) => {
    abortPoll(attempt.provider);
    clearRowErrors(attempt.provider);
    try {
      await finish(await request<Attempt>(`${attemptPath(attempt)}/${suffix}`, "POST", body));
      return true;
    } catch (cause) {
      if (suffix === "answer") codeErrors.add(attempt.provider);
      setRowError(attempt.provider, errorText(cause));
      return false;
    }
  };

  return {
    attempts,
    /** Puts the open attempts of the first read back on their rows. */
    resume: (open: Attempt[]) => { setAttempts(open); },
    busy, error, setError, perform,
    disposed: () => disposed,
    rowError, setRowError, clearRowErrors,
    signIn,
    answer: (attempt: Attempt, code: string) => updateAttemptAction(attempt, "answer", { code }),
    cancel: (attempt: Attempt) => updateAttemptAction(attempt, "cancel"),
  };
}

/**
 * The API key form: every provider that onboarding offers, in its order, with search, and the save.
 * `withdraw` drops a replacement question that no longer matches what is typed.
 */
export function createKeyForm(options: {
  /** As in `createModelSignIn`. */
  gateway?: GatewayName;
  providers: () => Access["apiKeyProviders"];
  ask: (question: Question) => void;
  withdraw: () => void;
  onSaved: () => unknown;
  /** Called after the save, also when the form closed meanwhile. */
  reload: () => unknown;
}) {
  const [provider, setProvider] = createSignal("");
  const [key, setKey] = createSignal("");
  const [error, setError] = createSignal("");
  const [open, setOpen] = createSignal(true);
  const providers = createMemo(() => [...options.providers()].sort((a, b) => {
    const order = (id: string) => shortList.includes(id) ? shortList.indexOf(id) : shortList.length;
    return order(a.id) - order(b.id) || a.name.localeCompare(b.name);
  }));
  const matching = (search: string) => {
    const query = search.trim().toLowerCase();
    return providers().filter((row) => `${row.id} ${row.name}`.toLowerCase().includes(query));
  };
  let revision = 0;
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const invalidate = () => {
    revision += 1;
    options.withdraw();
  };
  const save = async (id: string, value: string, at: number, replace: boolean): Promise<void> => {
    const current = () => !disposed && open() && revision === at;
    if (!current()) return;
    setError("");
    try {
      await request(modelAccessPath(options.gateway, "model-access/api-key"), "POST", { provider: id, key: value, replace });
      if (current()) options.onSaved();
      if (!disposed) await options.reload();
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof SetupError && cause.code === "replacement_required") {
        options.ask({ row: "key", code: "replacement_required", message: REPLACE_QUESTION, accept: () => save(id, value, at, true) });
        return;
      }
      setError(errorText(cause));
    }
  };
  return {
    provider, key, error, providers, matching,
    providerName: () => providers().find((row) => row.id === provider())?.name,
    selectProvider(value: string) {
      if (value !== provider()) { invalidate(); setError(""); }
      setProvider(value);
    },
    search(query: string) {
      if (provider() && !matching(query).some((row) => row.id === provider())) {
        invalidate();
        setProvider("");
      }
    },
    type(value: string) { invalidate(); setError(""); setKey(value); },
    submit: (replace = false) => save(provider(), key(), revision, replace),
    start(id = "") { invalidate(); setProvider(id); setKey(""); setError(""); setOpen(true); },
    close() { invalidate(); setOpen(false); setKey(""); setProvider(""); setError(""); },
  };
}

export type KeyForm = ReturnType<typeof createKeyForm>;

/** The provider picker, then the key field. `between` sits between them. Without `picker`, only the key field. */
export function ApiKeyFields(props: { form: KeyForm; picker?: boolean; between?: JSX.Element }) {
  const errorId = `${createUniqueId()}-error`;
  return <>
    <Show when={props.picker !== false}>
      <SearchPicker focusOnMount label="Provider" searchLabel="Search providers" placeholder="Select a provider"
        selected={props.form.provider()} summary={props.form.providerName()} selectionLabel={props.form.providerName()}
        groups={(query) => [{ id: "providers", rows: props.form.matching(query).map((row) => ({ id: row.id, value: row.id, content: row.name })) }]}
        onQuery={props.form.search} onSelect={props.form.selectProvider} />
    </Show>
    {props.between}
    <label class="fl">API key<input type="password" name="api-key" autocomplete="off" required value={props.form.key()}
      aria-invalid={props.form.error() ? "true" : undefined}
      aria-describedby={props.form.error() ? errorId : undefined}
      onInput={(event) => props.form.type(event.currentTarget.value)} /></label>
    <For each={props.form.error() ? [props.form.error()] : []}>{(message) => <p id={errorId} class="setup-key-error" role="alert">
      <Icon name="circle-alert" aria-hidden="true" />{message}
    </p>}</For>
  </>;
}
