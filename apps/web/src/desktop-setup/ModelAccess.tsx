import { SearchPicker } from "../components/SearchPicker";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Switch } from "../components/ui/Switch";
import { Loading } from "../components/ui/Loading";
import { For, Show, createMemo, createResource, createSignal, createUniqueId, onCleanup } from "solid-js";
import { fetchReleaseCatalog } from "../api/release-catalog";
import { errorText, readAccess, readModels, request, SetupError, type Attempt, type Model } from "./api";
import { ModelSourceIcon } from "./ModelSourceIcon";
import "./ModelPicker.css";
import "./ModelAccess.css";
import "./ModelAccessPage.css";

const oauth = [
  { id: "openai-codex", name: "ChatGPT subscription" },
  { id: "anthropic", name: "Claude subscription" },
];
// The built-in marks are keyed by the Device tab each CLI uses. The other CLIs draw their extension's icon.
const builtInMarks: Record<string, string> = { codex: "codex", "claude-code": "claude-code", opencode: "opencode", "pi-cli": "pi" };
const cliOrder = ["codex", "claude-code", "opencode", "pi-cli", "grok", "antigravity"];
const shortList = ["anthropic", "openai", "google", "openrouter", "zai", "opencode", "deepseek"];
const cliRuntimePath = (id: string) => `model-access/cli-runtimes/${encodeURIComponent(id)}`;
const attemptPath = (attempt: Attempt) => `model-access/oauth/attempts/${encodeURIComponent(attempt.handle)}`;
const POLL_TIMEOUT_MS = 8_000;

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.finally(() => signal.removeEventListener("abort", onAbort)).then(resolve, reject);
  });
}

export function ReadyMark() { return <span class="setup-ready">Ready</span>; }

export function ModelAccess(props: { onContinue: (models: Model[]) => void; editing?: boolean; addKey?: boolean; onDetachedActionSettled?: () => void }) {
  const [error, setError] = createSignal("");
  const [attempts, setAttempts] = createSignal<Attempt[]>([]);
  let firstRead = true;
  const [info, { refetch: reload }] = createResource(async () => {
    try {
      const [access, models] = await Promise.all([readAccess(), readModels()]);
      if (firstRead) { setAttempts(access.attempts ?? []); firstRead = false; }
      return { access, models };
    }
    catch (cause) { setError(errorText(cause)); return undefined; }
  });
  // Read the last result without suspending. A suspending read blanks the whole
  // setup window on the first load and again on every reload after a change.
  const data = () => info.state === "ready" || info.state === "refreshing" ? info.latest : undefined;
  const [busy, setBusy] = createSignal(false);
  const [confirm, setConfirm] = createSignal<{ message: string; accept: () => Promise<void>; row: string }>();
  const [entry, setEntry] = createSignal(props.addKey === true);
  const [provider, setProvider] = createSignal("");
  const [key, setKey] = createSignal("");
  const [keyError, setKeyError] = createSignal("");
  const keyErrorId = createUniqueId();
  const [codes, setCodes] = createSignal<Record<string, string>>({});
  const [subOpen, setSubOpen] = createSignal(true);
  const [cliOpen, setCliOpen] = createSignal(false);
  const [keyOpen, setKeyOpen] = createSignal(props.addKey === true);
  const providers = createMemo(() => [...(data()?.access.apiKeyProviders ?? [])].sort((a, b) => {
    const order = (id: string) => shortList.includes(id) ? shortList.indexOf(id) : shortList.length;
    return order(a.id) - order(b.id) || a.name.localeCompare(b.name);
  }));
  const providerName = () => providers().find((row) => row.id === provider())?.name;
  const matchingProviders = (search: string) => {
    const query = search.trim().toLowerCase();
    return providers().filter((row) => `${row.id} ${row.name}`.toLowerCase().includes(query));
  };
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const isWaiting = (state: Attempt["state"]) => state === "waiting-browser" || state === "waiting-code";
  const updateAttempt = (attempt: Attempt) => setAttempts((rows) => {
    const other = rows.filter((row) => row.provider !== attempt.provider);
    return isWaiting(attempt.state) ? [...other, attempt] : other;
  });
  const fail = (cause: unknown) => setError(errorText(cause));
  const [rowErrors, setRowErrors] = createSignal<Record<string, string>>({});
  const [pollErrors, setPollErrors] = createSignal<Record<string, string>>({});
  const setRowError = (id: string, message: string) => setRowErrors((all) => ({ ...all, [id]: message }));
  const setPollError = (id: string, message: string) => setPollErrors((all) => ({ ...all, [id]: message }));
  // Rows whose alert came from Submit code. It goes stale once the code prompt closes.
  const codeErrors = new Set<string>();
  const clearRowErrors = (id: string) => { codeErrors.delete(id); setRowError(id, ""); setPollError(id, ""); };
  const rowError = (id: string) => rowErrors()[id] || pollErrors()[id];
  const perform = async (action: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    setError("");
    try { await action(); } catch (cause) { fail(cause); } finally {
      setBusy(false);
      if (disposed) props.onDetachedActionSettled?.();
    }
  };
  const finish = async (attempt: Attempt, fromPoll = false) => {
    updateAttempt(attempt);
    setPollError(attempt.provider, "");
    if (attempt.state === "failed") {
      setRowError(attempt.provider, attempt.message ?? "Sign-in failed. Try again.");
    } else if (!fromPoll || !isWaiting(attempt.state) || (codeErrors.has(attempt.provider) && attempt.state !== "waiting-code")) {
      setRowError(attempt.provider, "");
    }
    if (attempt.state === "done") await reload();
  };
  const activePolls = new Map<string, AbortController>();
  const abortPoll = (provider?: string) => {
    if (provider === undefined) {
      for (const controller of activePolls.values()) controller.abort();
      activePolls.clear();
      return;
    }
    const controller = activePolls.get(provider);
    if (controller) {
      controller.abort();
      activePolls.delete(provider);
    }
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
  onCleanup(() => { clearInterval(timer); abortPoll(); });

  const confirmError = (row: string, cause: unknown, code: string, fallback: string, accept: () => Promise<void>) => {
    if (!(cause instanceof SetupError) || cause.code !== code) throw cause;
    setConfirm({ message: code === "replacement_required" ? fallback : cause.message, accept, row });
  };
  const signIn = async (id: string, warningAccepted = false, replace = false): Promise<void> => {
    abortPoll(id);
    clearRowErrors(id);
    try { await finish(await request<Attempt>(`model-access/oauth/${id}`, "POST", { warningAccepted, replace })); }
    catch (cause) {
      if (cause instanceof SetupError && cause.code === "warning_required") {
        confirmError(id, cause, "warning_required", "", () => signIn(id, true, replace));
      } else if (cause instanceof SetupError && cause.code === "replacement_required") {
        confirmError(id, cause, "replacement_required", "Replace the current credential for this provider?", () => signIn(id, warningAccepted, true));
      } else {
        setRowError(id, errorText(cause));
      }
    }
  };
  const updateAttemptAction = (attempt: Attempt, suffix: "answer" | "cancel", body?: unknown) => perform(async () => {
    abortPoll(attempt.provider);
    clearRowErrors(attempt.provider);
    try {
      await finish(await request<Attempt>(`${attemptPath(attempt)}/${suffix}`, "POST", body));
      setCodes((values) => ({ ...values, [attempt.provider]: "" }));
    } catch (cause) {
      if (suffix === "answer") codeErrors.add(attempt.provider);
      setRowError(attempt.provider, errorText(cause));
    }
  });
  // Switching a CLI on installs its runtime extension; switching it off only hides its models.
  const [installing, setInstalling] = createSignal<string>();
  const toggleRuntime = async (id: string, enabled: boolean) => {
    clearRowErrors(id);
    setInstalling(enabled ? id : undefined);
    try { await request(cliRuntimePath(id), "POST", { enabled }); if (!disposed) await reload(); }
    catch (cause) { setRowError(id, errorText(cause)); }
    finally { setInstalling(undefined); }
  };
  let keyRevision = 0;
  const invalidateKey = () => {
    keyRevision += 1;
    if (confirm()?.row === "key") setConfirm(undefined);
  };
  const changeSearch = (query: string) => {
    if (provider() && !matchingProviders(query).some((row) => row.id === provider())) {
      invalidateKey();
      setProvider("");
    }
  };
  const closeKey = () => {
    invalidateKey();
    setEntry(false);
    setKey("");
    setProvider("");
    setKeyError("");
  };
  const saveKey = async (id: string, value: string, revision = keyRevision, replace = false): Promise<void> => {
    const current = () => !disposed && entry() && keyRevision === revision;
    if (!current()) return;
    setKeyError("");
    try {
      await request("model-access/api-key", "POST", { provider: id, key: value, replace });
      if (current()) closeKey();
      if (!disposed) await reload();
    } catch (cause) {
      if (!current()) return;
      if (cause instanceof SetupError && cause.code === "replacement_required") {
        setConfirm({ row: "key", message: "Replace the current credential for this provider?", accept: () => saveKey(id, value, revision, true) });
        return;
      }
      setKeyError(errorText(cause));
    }
  };
  const modelList = () => data()?.models ?? [];
  const ownedReady = (type: string, provider?: string) => modelList().some((model) => model.source === "owned" &&
    (!provider || model.provider === provider) && data()?.access.owned.some((row) => row.providerId === model.provider && row.type === type));
  const savedKeys = () => data()?.access.owned.filter((row) => row.type === "api_key") ?? [];
  const cliRuntimes = () => data()?.access.cliRuntimes ?? [];
  const cliRuntime = (id: string) => cliRuntimes().find((row) => row.id === id);
  const pageClis = () => [...cliRuntimes()].sort((a, b) => {
    const order = (id: string) => {
      const index = cliOrder.indexOf(id);
      return index === -1 ? cliOrder.length : index;
    };
    return order(a.id) - order(b.id);
  });
  const ready = (id: string) => id === "key" ? ownedReady("api_key") : oauth.some((row) => row.id === id)
    ? ownedReady("oauth", id) : modelList().some((model) => model.runtime === id);
  const dialogRows = () => [
    ...cliRuntimes().filter((row) => row.detected).map(({ id, name }) => ({ id, name })),
    ...oauth, { id: "key", name: "API key" },
  ];
  const readyCount = (ids: string[]) => ids.filter((id) => ready(id)).length;
  // Before an install, a CLI without a built-in mark shows its catalog icon, if the catalog can be read.
  const [catalogIcons] = createResource(async () => {
    try {
      return new Map((await fetchReleaseCatalog(undefined))?.entries.flatMap((entry) => entry.iconDataUri ? [[entry.id, entry.iconDataUri] as const] : []));
    } catch { return new Map<string, string>(); }
  });
  const markFor = (id: string) => builtInMarks[id] ?? `cli:${id}`;
  const imageFor = (id: string) => builtInMarks[id] ? undefined : modelList().find((model) => model.runtime === id)?.runtimeIcon ?? catalogIcons()?.get(id);
  const sourceFor = (id: string) => id === "openai-codex" ? "chatgpt" : id === "anthropic" ? "claude" : id === "key" ? "keys" : markFor(id);

  const keyForm = () => <form class="setup-interaction setup-key-form" aria-label="Add an API key" onSubmit={(event) => {
    event.preventDefault();
    void perform(() => saveKey(provider(), key()));
  }}>
    <SearchPicker focusOnMount label="Provider" searchLabel="Search providers" placeholder="Select a provider"
      selected={provider()} summary={providerName()} selectionLabel={providerName()}
      groups={(query) => [{ id: "providers", rows: matchingProviders(query).map((row) => ({ id: row.id, value: row.id, content: row.name })) }]}
      onQuery={changeSearch} onSelect={(value) => {
        if (value !== provider()) { invalidateKey(); setKeyError(""); }
        setProvider(value);
      }} />
    <label class="fl">API key<input type="password" name="api-key" autocomplete="off" required value={key()}
      aria-invalid={keyError() ? "true" : undefined}
      aria-describedby={keyError() ? `${keyErrorId}-error` : undefined}
      onInput={(event) => { invalidateKey(); setKeyError(""); setKey(event.currentTarget.value); }} /></label>
    <Show when={keyError()}>
      {(message) => <p id={`${keyErrorId}-error`} class="setup-key-error" role="alert">
        <Icon name="circle-alert" aria-hidden="true" />{message()}
      </p>}
    </Show>
    <div class="setup-actions">
      <Button size="sm" variant="primary" type="submit" disabled={busy() || !provider()}>Save key</Button>
      <Button size="sm" variant="secondary" type="button" onClick={closeKey}>Cancel</Button>
    </div>
  </form>;
  const confirmBox = () => <Show when={confirm()}>{(choice) => <section class="setup-interaction" role="alertdialog" aria-label="Confirm model access">
    <p><Icon name="triangle-alert" aria-hidden="true" />{choice().message}</p>
    <div class="setup-actions">
      <Button size="sm" variant="primary" disabled={busy()} onClick={() => { const accept = choice().accept; setConfirm(undefined); void perform(accept); }}>Confirm</Button>
      <Button size="sm" variant="secondary" onClick={() => setConfirm(undefined)}>Cancel</Button>
    </div>
  </section>}</Show>;

  const subBlockOpen = (id: string) => !!attempts().find((active) => active.provider === id) || confirm()?.row === id || (id === "key" && entry());

  const renderRow = (row: { id: string; name: string }) => {
    const runtime = () => cliRuntime(row.id);
    const attempt = () => attempts().find((active) => active.provider === row.id);
    const confirming = () => confirm()?.row === row.id;
    const openBlock = () => subBlockOpen(row.id);
    return <section class="setup-model-row" aria-label={row.name}>
      <div class="setup-model-line">
        <div class="model-access-tile" classList={{ "model-access-brand-tile": row.id !== "key" }}>
          <ModelSourceIcon source={sourceFor(row.id)} image={runtime() ? imageFor(row.id) : undefined} />
        </div>
        <div class="setup-row-label">
          <div class="setup-row-title"><strong>{row.name}</strong>
            <Show when={row.id === "anthropic"}><small class="setup-tag">Experimental</small></Show>
          </div>
          <Show when={runtime()}>
            <span role={installing() === row.id ? "status" : undefined}>
              {installing() === row.id ? "Installing…" : runtime()!.detected ? "Found on this device" : "Not found on this device"}
            </span>
          </Show>
        </div>
        <Show when={ready(row.id) && !openBlock()}><ReadyMark /></Show>
        <Show when={runtime()} fallback={
          <Show when={row.id === "key"} fallback={
            <Show when={!attempt() && !openBlock()}>
              <Button size="sm" variant="secondary" disabled={busy() || info.loading} onClick={() => {
                clearRowErrors(row.id);
                void perform(() => signIn(row.id));
              }}>Sign in</Button>
            </Show>
          }>
            <Show when={!openBlock()}>
              <Button size="sm" variant="secondary" disabled={busy()} onClick={() => {
                setEntry(true);
                setKeyOpen(true);
                setError("");
                setKeyError("");
              }}>Add a key</Button>
            </Show>
          </Show>
        }>
          <Switch label={row.name} checked={runtime()!.enabled} disabled={busy()} onChange={(enabled) => void perform(() => toggleRuntime(row.id, enabled))} />
        </Show>
      </div>
      <Show when={rowError(row.id)}>
        {(message) => <p class="setup-row-note" role="alert"><Icon name="circle-alert" aria-hidden="true" />{message()}</p>}
      </Show>
      <Show when={row.id === "key" && savedKeys().length > 0}>
        <ul class="setup-saved-keys" aria-label="Saved API keys">
          <For each={savedKeys()}>{(saved) => <li><span>{saved.name}</span><Show when={saved.keyHint}><code>{saved.keyHint}</code></Show></li>}</For>
        </ul>
      </Show>
      <Show when={attempt()}>
        {(active) => <div class="setup-row-detail">
          <p role="status"><Icon name="external-link" aria-hidden="true" />Finish the sign-in in your browser.</p>
          <Show when={active().state === "waiting-code"}>
            <form onSubmit={(event) => {
              event.preventDefault();
              void updateAttemptAction(active(), "answer", { code: codes()[row.id] });
            }}>
              <label>Sign-in code<input autocomplete="off" value={codes()[row.id] ?? ""} onInput={(event) => setCodes((values) => ({ ...values, [row.id]: event.currentTarget.value }))} required /></label>
              <Button size="sm" variant="primary" disabled={busy()} type="submit">Submit code</Button>
            </form>
          </Show>
          <Button size="sm" variant="secondary" disabled={busy()} onClick={() => void updateAttemptAction(active(), "cancel")}>Cancel</Button>
        </div>}
      </Show>
      <Show when={row.id === "key" && entry() && (!confirming() || !props.editing)}>{keyForm()}</Show>
      <Show when={confirming()}>{confirmBox()}</Show>
    </section>;
  };

  const readFailed = () => !info.loading && !data();
  const retry = () => { setError(""); void perform(async () => { await reload(); }); };
  const doneDisabled = () => (props.editing ? info.loading : !modelList().length) || busy() || !!confirm();

  const pageView = () => <div class="model-access-page">
    <Show when={data() || !info.loading} fallback={<div class="model-access-loading"><Loading label="Looking for models" /></div>}>
      <Show when={!readFailed()} fallback={
        <p class="ferr" role="alert">
          <Icon name="circle-alert" aria-hidden="true" />
          <span>{error()}{" "}<button type="button" class="mlink" disabled={busy()} onClick={retry}>Try again</button></span>
        </p>
      }>
        <div class="model-access-groups">
          <details class="wzfold" open={subOpen()} onToggle={(event) => setSubOpen(event.currentTarget.open)}>
            <summary>
              <span>Use a subscription</span>
              <Show when={readyCount(oauth.map((row) => row.id)) > 0}>
                <span class="wzfold-s">{readyCount(oauth.map((row) => row.id))} ready</span>
              </Show>
              <Icon name="chevron-down" aria-hidden="true" />
            </summary>
            <div class="malist"><For each={oauth}>{(row) => renderRow(row)}</For></div>
          </details>
          <details class="wzfold" open={cliOpen()} onToggle={(event) => setCliOpen(event.currentTarget.open)}>
            <summary>
              <span>Use a CLI on this device</span>
              <Show when={readyCount(pageClis().map((row) => row.id)) > 0}>
                <span class="wzfold-s">{readyCount(pageClis().map((row) => row.id))} ready</span>
              </Show>
              <Icon name="chevron-down" aria-hidden="true" />
            </summary>
            <div class="malist"><For each={pageClis()}>{(row) => renderRow({ id: row.id, name: row.name })}</For></div>
          </details>
          <details class="wzfold" open={keyOpen()} onToggle={(event) => setKeyOpen(event.currentTarget.open)}>
            <summary>
              <span>Add an API key</span>
              <Show when={savedKeys().length > 0}><span class="wzfold-s">{savedKeys().length} saved</span></Show>
              <Icon name="chevron-down" aria-hidden="true" />
            </summary>
            <div class="malist">{renderRow({ id: "key", name: "A key from any provider" })}</div>
          </details>
        </div>
        <Show when={!modelList().length}>
          <p class="wizard-help model-access-hint">Turn on one source to continue.</p>
        </Show>
        <Show when={error()}>
          <p class="ferr" role="alert"><Icon name="circle-alert" aria-hidden="true" /><span>{error()}</span></p>
        </Show>
      </Show>
    </Show>
    <Button variant="primary" size="lg" class="wizard-cta model-access-continue" disabled={doneDisabled()} onClick={() => props.onContinue(modelList())}>Continue</Button>
  </div>;

  return <Show when={props.editing} fallback={pageView()}>
    <Show when={data() || !info.loading} fallback={<div class="model-access-loading"><Loading label="Looking for models" /></div>}>
      <div class="setup-model-rows">
        <For each={dialogRows()}>{(row) => renderRow(row)}</For>
      </div>
    </Show>
    <Show when={error()}>
      <p role="alert" class="model-access-error"><Icon name="circle-alert" aria-hidden="true" />
        <span>{error()}<Show when={readFailed()}> <button type="button" disabled={busy()} onClick={retry}>Try again</button></Show></span>
      </p>
    </Show>
    <footer><Button variant="primary" size="md" disabled={doneDisabled()} onClick={() => props.onContinue(modelList())}>Done</Button></footer>
  </Show>;
}
