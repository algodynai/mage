import { SearchPicker } from "../components/SearchPicker";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Switch } from "../components/ui/Switch";
import { Loading } from "../components/ui/Loading";
import { For, Show, createMemo, createResource, createSignal, onCleanup, splitProps, type JSX } from "solid-js";
import { fetchReleaseCatalog } from "../api/release-catalog";
import { errorText, readAccess, readModels, request, SetupError, type Attempt, type Model } from "./api";
import { ModelSourceIcon } from "./ModelSourceIcon";
import "./ModelPicker.css";

const oauth = [
  { id: "openai-codex", name: "ChatGPT subscription" },
  { id: "anthropic", name: "Claude subscription" },
];
// The built-in marks are keyed by the Device tab each CLI uses. The other CLIs draw their extension's icon.
const builtInMarks: Record<string, string> = { codex: "codex", "claude-code": "claude-code", opencode: "opencode", "pi-cli": "pi" };
const shortList = ["anthropic", "openai", "google", "openrouter", "zai", "opencode", "deepseek"];
const cliRuntimePath = (id: string) => `model-access/cli-runtimes/${encodeURIComponent(id)}`;
const attemptPath = (attempt: Attempt) => `model-access/oauth/attempts/${encodeURIComponent(attempt.handle)}`;

export function ReadyMark() { return <span class="setup-ready">Ready</span>; }

function AccessButton(props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { editing?: boolean; primary?: boolean }) {
  const [local, button] = splitProps(props, ["editing", "primary"]);
  return <Show when={local.editing} fallback={<button class="setup-outline" {...button} />}>
    <Button size="sm" variant={local.primary ? "primary" : "secondary"} {...button} />
  </Show>;
}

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
  const [codes, setCodes] = createSignal<Record<string, string>>({});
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
  const updateAttempt = (attempt: Attempt) => setAttempts((rows) => {
    const other = rows.filter((row) => row.provider !== attempt.provider);
    return attempt.state === "waiting-browser" || attempt.state === "waiting-code" ? [...other, attempt] : other;
  });
  const fail = (cause: unknown) => setError(errorText(cause));
  const perform = async (action: () => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    setError("");
    try { await action(); } catch (cause) { fail(cause); } finally {
      setBusy(false);
      if (disposed) props.onDetachedActionSettled?.();
    }
  };
  const finish = async (attempt: Attempt) => {
    updateAttempt(attempt);
    if (attempt.state === "failed") setError(attempt.message ?? "Sign-in failed. Try again.");
    if (attempt.state === "done") await reload();
  };
  let polling = false;
  const timer = setInterval(async () => {
    if (polling || busy() || !attempts().length) return;
    polling = true;
    try {
      await Promise.all(attempts().map(async (current) => {
        try {
          const next = await request<Attempt>(attemptPath(current));
          if (!disposed && !busy() && attempts().includes(current)) await finish(next);
        } catch (cause) {
          if (!disposed && !busy() && attempts().includes(current)) {
            fail(cause);
            if (cause instanceof SetupError && cause.code === "attempt_not_found") updateAttempt({ ...current, state: "failed" });
          }
        }
      }));
    } finally { polling = false; }
  }, 1000);
  onCleanup(() => clearInterval(timer));

  const confirmError = (row: string, cause: unknown, code: string, fallback: string, accept: () => Promise<void>) => {
    if (!(cause instanceof SetupError) || cause.code !== code) throw cause;
    setConfirm({ message: code === "replacement_required" ? fallback : cause.message, accept, row });
  };
  const signIn = async (id: string, warningAccepted = false, replace = false): Promise<void> => {
    try { await finish(await request<Attempt>(`model-access/oauth/${id}`, "POST", { warningAccepted, replace })); }
    catch (cause) {
      if (cause instanceof SetupError && cause.code === "warning_required") {
        confirmError(id, cause, "warning_required", "", () => signIn(id, true, replace));
      } else confirmError(id, cause, "replacement_required", "Replace the current credential for this provider?", () => signIn(id, warningAccepted, true));
    }
  };
  // Switching a CLI on installs its runtime extension; switching it off only hides its models.
  const [installing, setInstalling] = createSignal<string>();
  const [rowErrors, setRowErrors] = createSignal<Record<string, string>>({});
  const toggleRuntime = async (id: string, enabled: boolean) => {
    setRowErrors((all) => ({ ...all, [id]: "" }));
    setInstalling(enabled ? id : undefined);
    try { await request(cliRuntimePath(id), "POST", { enabled }); if (!disposed) await reload(); }
    catch (cause) { setRowErrors((all) => ({ ...all, [id]: errorText(cause) })); }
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
  };
  const saveKey = async (id: string, value: string, revision = keyRevision, replace = false): Promise<void> => {
    const current = () => !disposed && entry() && keyRevision === revision;
    if (!current()) return;
    try {
      await request("model-access/api-key", "POST", { provider: id, key: value, replace });
      if (current()) closeKey();
      if (!disposed) await reload();
    } catch (cause) {
      if (!current()) return;
      if (!(cause instanceof SetupError) || cause.code !== "replacement_required") throw cause;
      setConfirm({ row: "key", message: "Replace the current credential for this provider?", accept: () => saveKey(id, value, revision, true) });
    }
  };
  const modelList = () => data()?.models ?? [];
  const ownedReady = (type: string, provider?: string) => modelList().some((model) => model.source === "owned" &&
    (!provider || model.provider === provider) && data()?.access.owned.some((row) => row.providerId === model.provider && row.type === type));
  const cliRuntime = (id: string) => data()?.access.cliRuntimes.find((row) => row.id === id);
  const ready = (id: string) => id === "key" ? ownedReady("api_key") : oauth.some((row) => row.id === id)
    ? ownedReady("oauth", id) : modelList().some((model) => model.runtime === id);
  const rows = createMemo(() => [
    ...(data()?.access.cliRuntimes ?? []).filter((row) => row.detected).map(({ id, name }) => ({ id, name })),
    ...oauth, { id: "key", name: "API key" },
  ]);
  // Before an install, a CLI without a built-in mark shows its catalog icon, if the catalog can be read.
  const [catalogIcons] = createResource(async () => {
    try {
      return new Map((await fetchReleaseCatalog(undefined))?.entries.flatMap((entry) => entry.iconDataUri ? [[entry.id, entry.iconDataUri] as const] : []));
    } catch { return new Map<string, string>(); }
  });
  const markFor = (id: string) => builtInMarks[id] ?? `cli:${id}`;
  const imageFor = (id: string) => builtInMarks[id] ? undefined : modelList().find((model) => model.runtime === id)?.runtimeIcon ?? catalogIcons()?.get(id);

  const keyForm = () => <form class="setup-interaction setup-key-form" aria-label="Add an API key" onSubmit={(event) => {
    event.preventDefault();
    void perform(() => saveKey(provider(), key()));
  }}>
    <SearchPicker focusOnMount label="Provider" searchLabel="Search providers" placeholder="Select a provider"
      selected={provider()} summary={providerName()} selectionLabel={providerName()}
      groups={(query) => [{ id: "providers", rows: matchingProviders(query).map((row) => ({ id: row.id, value: row.id, content: row.name })) }]}
      onQuery={changeSearch} onSelect={(value) => {
        if (value !== provider()) invalidateKey();
        setProvider(value);
      }} />
    <label>API key<input type="password" name="api-key" autocomplete="off" required value={key()} onInput={(event) => { invalidateKey(); setKey(event.currentTarget.value); }} /></label>
    <div class="setup-actions">
      <AccessButton editing={props.editing} primary type="submit" disabled={busy() || !provider()}>Save key</AccessButton>
      <AccessButton editing={props.editing} type="button" onClick={closeKey}>Cancel</AccessButton>
    </div>
  </form>;
  const confirmBox = () => <Show when={confirm()}>{(choice) => <section class="setup-interaction" role="alertdialog" aria-label="Confirm model access">
    <p><Show when={props.editing}><Icon name="triangle-alert" aria-hidden="true" /></Show>{choice().message}</p>
    <div class="setup-actions">
      <AccessButton editing={props.editing} primary disabled={busy()} onClick={() => { const accept = choice().accept; setConfirm(undefined); void perform(accept); }}>Confirm</AccessButton>
      <AccessButton editing={props.editing} onClick={() => setConfirm(undefined)}>Cancel</AccessButton>
    </div>
  </section>}</Show>;
  const readFailed = () => !info.loading && !data();
  const retry = () => void perform(async () => { await reload(); });
  const doneDisabled = () => (props.editing ? info.loading : !modelList().length) || busy() || !!confirm();

  return <>
    <Show when={data() || !info.loading} fallback={<div class="setup-model-loading"><Loading label="Looking for models" /></div>}>
    <div class="setup-model-rows">
      <For each={rows()}>{(row) => {
        const attempt = () => attempts().find((active) => active.provider === row.id);
        const confirming = () => confirm()?.row === row.id;
        const subBlockOpen = () => props.editing && (!!attempt() || confirming() || (row.id === "key" && entry()));
        return <><section class="setup-model-row" aria-label={row.name} classList={{ "setup-row-ready": !props.editing && ready(row.id) }}>
          <div class="setup-model-line">
            <Show when={props.editing} fallback={
              <Show when={cliRuntime(row.id)}><ModelSourceIcon source={markFor(row.id)} image={imageFor(row.id)} /></Show>
            }>
              <div class="model-access-tile" classList={{ "model-access-brand-tile": row.id !== "key" }}>
                <ModelSourceIcon source={row.id === "openai-codex" ? "chatgpt" : row.id === "anthropic" ? "claude" : row.id === "key" ? "keys" : markFor(row.id)}
                  image={cliRuntime(row.id) ? imageFor(row.id) : undefined} />
              </div>
            </Show>
            <div class="setup-row-label"><Show when={props.editing} fallback={<><strong>{row.name}</strong>
              <Show when={cliRuntime(row.id)}><span>Found on this device</span></Show>
              <Show when={installing() === row.id}><span role="status">Installing…</span></Show>
              <Show when={row.id === "anthropic"}><small class="setup-tag">Experimental</small></Show></>}>{
              <><div class="setup-row-title"><strong>{row.name}</strong>
                <Show when={row.id === "anthropic"}><small class="setup-tag">Experimental</small></Show></div>
                <Show when={cliRuntime(row.id)}><span>Found on this device</span></Show>
                <Show when={installing() === row.id}><span role="status">Installing…</span></Show></>
            }</Show></div>
            <Show when={ready(row.id) && !subBlockOpen()}><ReadyMark /></Show>
            <Show when={cliRuntime(row.id)} fallback={
              <Show when={row.id === "key"} fallback={
                <Show when={!attempt() && !subBlockOpen()}><AccessButton editing={props.editing} disabled={busy() || info.loading} onClick={() => void perform(() => signIn(row.id))}>Sign in</AccessButton></Show>
              }><Show when={!subBlockOpen()}><AccessButton editing={props.editing} disabled={busy()} onClick={() => { setEntry(true); setError(""); }}>Add a key</AccessButton></Show></Show>
            }>{(runtime) =>
              <Show when={props.editing} fallback={
                <button type="button" role="switch" aria-label={row.name} aria-checked={runtime().enabled} class="setup-switch" disabled={busy()}
                  onClick={() => void perform(() => toggleRuntime(row.id, !runtime().enabled))}><span /></button>
              }>
                <Switch label={row.name} checked={runtime().enabled} disabled={busy()} onChange={(enabled) => void perform(() => toggleRuntime(row.id, enabled))} />
              </Show>
            }</Show>
          </div>
          <Show when={rowErrors()[row.id]}>{(message) => <p class="setup-row-note" role="alert">{message()}</p>}</Show>
          <Show when={attempt()}>{(active) => <div class="setup-row-detail">
            <p role="status"><Show when={props.editing}><Icon name="external-link" aria-hidden="true" /></Show>Finish the sign-in in your browser.</p>
            <Show when={active().state === "waiting-code"}>
              <form onSubmit={(event) => {
                event.preventDefault();
                void perform(async () => {
                  await finish(await request<Attempt>(`${attemptPath(active())}/answer`, "POST", { code: codes()[row.id] }));
                  setCodes((values) => ({ ...values, [row.id]: "" }));
                });
              }}>
                <label>Sign-in code<input autocomplete="off" value={codes()[row.id] ?? ""} onInput={(event) => setCodes((values) => ({ ...values, [row.id]: event.currentTarget.value }))} required /></label>
                <AccessButton editing={props.editing} primary disabled={busy()} type="submit">Submit code</AccessButton>
              </form>
            </Show>
            <AccessButton editing={props.editing} disabled={busy()} onClick={() => void perform(async () => {
              await finish(await request<Attempt>(`${attemptPath(active())}/cancel`, "POST"));
              setCodes((values) => ({ ...values, [row.id]: "" }));
            })}>Cancel</AccessButton>
          </div>}</Show>
          <Show when={props.editing && row.id === "key" && entry() && !confirming()}>{keyForm()}</Show>
          <Show when={props.editing && confirming()}>{confirmBox()}</Show>
        </section>
          <Show when={!props.editing && row.id === "key" && entry()}>
            {keyForm()}
          </Show>
        </>;
      }}</For>
    </div>
    </Show>
    <Show when={!props.editing}>{confirmBox()}</Show>
    <Show when={props.editing} fallback={<>
      <Show when={error()}><p role="alert">{error()}</p></Show>
      <Show when={readFailed()}><button class="setup-outline" onClick={retry}>Retry</button></Show>
      <button type="button" class="setup-primary" disabled={doneDisabled()} onClick={() => props.onContinue(modelList())}>Continue</button>
    </>}>
      <Show when={error()}>
        <p role="alert" class="model-access-error"><Icon name="circle-alert" aria-hidden="true" />
          <span>{error()}<Show when={readFailed()}> <button type="button" disabled={busy()} onClick={retry}>Try again</button></Show></span>
        </p>
      </Show>
      <footer><Button variant="primary" size="md" disabled={doneDisabled()} onClick={() => props.onContinue(modelList())}>Done</Button></footer>
    </Show>
  </>;
}
