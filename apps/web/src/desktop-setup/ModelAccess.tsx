import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Switch } from "../components/ui/Switch";
import { Loading } from "../components/ui/Loading";
import { For, Show, createResource, createSignal } from "solid-js";
import { fetchReleaseCatalog } from "../api/release-catalog";
import { errorText, readAccess, readModels, request, type Model } from "./api";
import { ApiKeyFields, createKeyForm, createModelSignIn, type Question } from "./model-sign-in";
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
const cliRuntimePath = (id: string) => `model-access/cli-runtimes/${encodeURIComponent(id)}`;

export function ReadyMark() { return <span class="setup-ready">Ready</span>; }

export function ModelAccess(props: { onContinue: (models: Model[]) => void; editing?: boolean; addKey?: boolean; onDetachedActionSettled?: () => void }) {
  const [confirm, setConfirm] = createSignal<Question>();
  let firstRead = true;
  const [info, { refetch: reload }] = createResource(async () => {
    try {
      const [access, models] = await Promise.all([readAccess(), readModels()]);
      if (firstRead) { signInFlow.resume(access.attempts ?? []); firstRead = false; }
      return { access, models };
    }
    catch (cause) { signInFlow.setError(errorText(cause)); return undefined; }
  });
  const signInFlow = createModelSignIn({
    reload: () => reload(),
    ask: setConfirm,
    onDetachedActionSettled: () => props.onDetachedActionSettled?.(),
  });
  const { attempts, busy, error, setError, perform, rowError, setRowError, clearRowErrors, signIn, disposed } = signInFlow;
  // Read the last result without suspending. A suspending read blanks the whole
  // setup window on the first load and again on every reload after a change.
  const data = () => info.state === "ready" || info.state === "refreshing" ? info.latest : undefined;
  const [entry, setEntry] = createSignal(props.addKey === true);
  const [codes, setCodes] = createSignal<Record<string, string>>({});
  const [subOpen, setSubOpen] = createSignal(true);
  const [cliOpen, setCliOpen] = createSignal(false);
  const [keyOpen, setKeyOpen] = createSignal(props.addKey === true);
  const keys = createKeyForm({
    providers: () => data()?.access.apiKeyProviders ?? [],
    ask: setConfirm,
    withdraw: () => { if (confirm()?.row === "key") setConfirm(undefined); },
    onSaved: () => closeKey(),
    reload: () => reload(),
  });
  const closeKey = () => { keys.close(); setEntry(false); };
  const answer = (attempt: Parameters<typeof signInFlow.answer>[0], row: string) => perform(async () => {
    if (await signInFlow.answer(attempt, codes()[row]!)) setCodes((values) => ({ ...values, [row]: "" }));
  });
  // Switching a CLI on installs its runtime extension; switching it off only hides its models.
  const [installing, setInstalling] = createSignal<string>();
  const toggleRuntime = async (id: string, enabled: boolean) => {
    clearRowErrors(id);
    setInstalling(enabled ? id : undefined);
    try { await request(cliRuntimePath(id), "POST", { enabled }); if (!disposed()) await reload(); }
    catch (cause) { setRowError(id, errorText(cause)); }
    finally { setInstalling(undefined); }
  };
  const modelList = () => data()?.models ?? [];
  const ownedReady = (type: string, provider?: string) => modelList().some((model) => model.source === "owned" &&
    (!provider || model.provider === provider) && data()?.access.owned.some((row) => row.providerId === model.provider && row.type === type && row.status !== "expired"));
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
    void perform(() => keys.submit());
  }}>
    <ApiKeyFields form={keys} />
    <div class="setup-actions">
      <Button size="sm" variant="primary" type="submit" disabled={busy() || !keys.provider()}>Save key</Button>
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
                keys.start();
                setEntry(true);
                setKeyOpen(true);
                setError("");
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
              void answer(active(), row.id);
            }}>
              <label>Sign-in code<input autocomplete="off" value={codes()[row.id] ?? ""} onInput={(event) => setCodes((values) => ({ ...values, [row.id]: event.currentTarget.value }))} required /></label>
              <Button size="sm" variant="primary" disabled={busy()} type="submit">Submit code</Button>
            </form>
          </Show>
          <Button size="sm" variant="secondary" disabled={busy()} onClick={() => void perform(async () => {
            if (await signInFlow.cancel(active())) setCodes((values) => ({ ...values, [row.id]: "" }));
          })}>Cancel</Button>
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
