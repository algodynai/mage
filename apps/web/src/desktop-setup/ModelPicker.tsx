import { Icon } from "../components/ui/Icon";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import { For, Show, createMemo, createSignal, createUniqueId } from "solid-js";
import type { ModelSource } from "@mage/shared/types";
import { Tooltip } from "../components/ui/Tooltip";
import { SearchPicker, type PickerPanelParts } from "../components/SearchPicker";
import { Button } from "../components/ui/Button";
import { isDesktopWindow } from "../lib/desktop-window";
import { Loading } from "../components/ui/Loading";
import { modelKey, type Access, type Model } from "./api";
import { ModelSourceIcon, providerMark } from "./ModelSourceIcon";
import "./ModelPicker.css";

const rail = [
  { group: "platform", ids: ["chatgpt", "claude", "keys"] },
  { group: "Device", ids: ["pi", "codex", "claude-code", "opencode"] },
  { group: "", ids: ["environment"] },
] as const;
type FixedTab = typeof rail[number]["ids"][number];
// Each other CLI runtime gets its own Device tab, named `cli:<runtime id>`.
type Tab = FixedTab | `cli:${string}`;
const labels: Record<FixedTab | "cli", string> = {
  chatgpt: "ChatGPT", claude: "Claude", keys: "API keys", pi: "Pi CLI",
  codex: "Codex CLI", "claude-code": "Claude Code", opencode: "OpenCode CLI", cli: "Local CLI", environment: "Environment",
};
// A runtime id is its own tab, except Pi CLI, which uses the Pi tab.
const runtimeTab = (runtime: string): Tab => runtime === "pi-cli" ? "pi" : ["codex", "claude-code", "opencode"].includes(runtime) ? runtime as FixedTab : `cli:${runtime}`;
const isCliTab = (tab: string): tab is `cli:${string}` => tab.startsWith("cli:");
const brands = new Map(Object.entries({
  openai: "OpenAI", "openai-codex": "ChatGPT", openrouter: "OpenRouter", anthropic: "Anthropic",
  google: "Google", "google-vertex": "Google", deepseek: "DeepSeek", xai: "xAI", zai: "Z.ai",
  opencode: "OpenCode", "opencode-go": "OpenCode Go", "github-copilot": "GitHub Copilot", "amazon-bedrock": "Amazon Bedrock",
}));
export const providerBrand = (id: string) => brands.get(id) ?? id.replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const searchText = (model: Model) => normalize(`${providerBrand(model.provider)} ${model.provider} ${model.name} ${model.model}`);
const matchesSearch = (text: string, tokens: string[]) => tokens.every((token) => text.includes(token) || text.replaceAll(" ", "").includes(token));

function tabFor(provider: string, source: ModelSource, credentialType: Model["credentialType"], runtime?: string): Tab | undefined {
  if (source === "cli") return runtime ? `cli:${runtime}` : undefined;
  // A Device tab exists only for a CLI runtime's rows. A login row for a removed source gets no tab.
  if (source === "pi" || source === "codex" || source === "claude-code" || source === "opencode") return runtime ? source : undefined;
  if (source !== "owned") return source;
  if (credentialType === "oauth" && provider === "openai-codex") return "chatgpt";
  if (credentialType === "oauth" && provider === "anthropic") return "claude";
  return "keys";
}

function displayName(model: Model) {
  const name = model.free ? model.name.replace(/\s+\(free\)$/i, "") : model.name;
  const prefix = `${providerBrand(model.provider)}: `;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

function accountType(model: Model) {
  if (model.runtime) return "Local CLI";
  if (model.credentialType === "api_key") return "API key";
  if (model.source === "owned") return "Subscription";
  return `${model.provider === "anthropic" ? "Claude" : providerBrand(model.provider)} subscription`;
}

function ModelSummary(props: { name: string; detail?: string; tab?: string; icon?: string; model?: Model; fieldTrigger?: boolean; gone?: boolean; isDefault?: boolean; hideReady?: boolean; inPanel?: boolean }) {
  return <>
    <Show when={props.fieldTrigger} fallback={<Show when={props.tab}>{(tab) => <ModelSourceIcon source={tab()} image={props.icon} />}</Show>}>
      <Show when={!props.gone && props.tab} fallback={<Icon name={props.gone ? "circle-alert" : "cpu"} class={props.gone ? "model-picker-warning" : undefined} aria-hidden="true" />}>
        {(tab) => <span class="model-picker-field-icon"><ModelSourceIcon source={tab()} image={props.icon} /></span>}
      </Show>
    </Show>
    <span class="model-picker-name" title={props.name}>
      <Show when={props.isDefault} fallback={<strong>{props.name}</strong>}>
        <span class="model-picker-title"><strong>{props.name}</strong><span class="model-picker-default">Default</span></span>
      </Show>
      <Show when={props.detail}><small classList={{ "model-picker-warning": props.gone && props.fieldTrigger }}>{props.detail}</small></Show>
    </span>
    <Show when={!props.fieldTrigger && props.model?.free}><span class="model-picker-tag model-picker-free">Free</span></Show>
    <Show when={!props.hideReady && !props.fieldTrigger && props.model?.ready}><Tooltip label="Ready: worked since the gateway started" topLayer={props.inPanel}><span class="model-picker-ready" role="img" aria-label="Ready" /></Tooltip></Show>
  </>;
}

type AccessActions = {
  data: Access;
  open: (addKey?: boolean) => void;
  signOut: (provider: string) => Promise<void>;
};

export function ModelPicker(props: {
  label?: string;
  invalid?: boolean;
  describedBy?: string;
  preferBelow?: boolean;
  models: Model[];
  selected?: Model;
  unavailable?: { model: string; provider?: string; source?: ModelSource; runtime?: string; credentialType?: Model["credentialType"] };
  disabled: boolean;
  /** The model list is still being read. Until then, a saved model cannot be named. */
  loading?: boolean;
  loadError?: boolean;
  /** Said under a saved model that has no source. Without it, the picker says "Source not set". */
  unavailableDetail?: string;
  nameIsLabel?: boolean;
  fallback?: boolean;
  fieldTrigger?: boolean;
  inlineSummary?: boolean;
  /** The key of the gateway's default row. When set, that row carries a "Default" tag, in the list and in the trigger. */
  defaultKey?: string;
  access?: AccessActions;
  onSelect: (value: string) => void;
}) {
  const id = createUniqueId();
  const [requestedTab, setRequestedTab] = createSignal<Tab>();
  const [error, setError] = createSignal("");
  const [signingOut, setSigningOut] = createSignal(false);
  const selectedTab = () => props.selected && tabFor(props.selected.provider, props.selected.source, props.selected.credentialType, props.selected.runtime);
  const catalog = createMemo(() => props.models
    .filter((model) => !props.fallback || !model.runtime)
    .flatMap((model) => {
      const tab = tabFor(model.provider, model.source, model.credentialType, model.runtime);
      return tab ? [{ model, tab, text: searchText(model) }] : [];
    }));
  // Name and icon of each other CLI's tab, from its rows, in display-name order after the fixed Device tabs.
  const cliTabs = createMemo(() => {
    const found = new Map<`cli:${string}`, { name: string; icon?: string }>();
    for (const { model, tab } of catalog()) {
      if (isCliTab(tab) && !found.has(tab)) found.set(tab, { name: model.runtimeName ?? model.runtime ?? labels.cli, icon: model.runtimeIcon });
    }
    return new Map([...found].sort(([, a], [, b]) => a.name.localeCompare(b.name)));
  });
  const label = (tab: Tab) => isCliTab(tab) ? cliTabs().get(tab)?.name ?? labels.cli : labels[tab];
  const icon = (tab?: string) => tab && isCliTab(tab) ? cliTabs().get(tab)?.icon : undefined;
  const groupTabs = (group: string, ids: readonly Tab[]): Tab[] => group === "Device" ? [...ids, ...cliTabs().keys()] : [...ids];
  const owned = (tab: Tab) => props.access?.data.owned.filter(({ providerId, type }) =>
    tabFor(providerId, "owned", type === "oauth" ? "oauth" : "api_key") === tab) ?? [];
  const runtimeTabs = createMemo(() => new Set(props.models.filter((model) => model.runtime)
    .map((model) => tabFor(model.provider, model.source, model.credentialType, model.runtime))));
  const tabs = createMemo(() => rail.flatMap(({ group, ids }) => groupTabs(group, ids)).filter((tab) =>
    catalog().some((row) => row.tab === tab) || owned(tab).length > 0));
  const tab = createMemo(() => {
    const requested = requestedTab();
    return requested && tabs().includes(requested) ? requested : tabs()[0];
  });
  const searchRows = (query: string) => {
    const tokens = normalize(query).split(" ").filter(Boolean);
    return catalog().filter(({ text }) => matchesSearch(text, tokens));
  };
  const tabModels = createMemo(() => catalog().filter((row) => row.tab === tab()));
  const detail = () => {
    const current = tab();
    if (current && runtimeTabs().has(current)) return "Local CLI · uses its own login";
    if (current === "chatgpt" || current === "claude") return props.access ? `Subscription · signed in with ${configuredPlatformName()}` : "Subscription";
    if (current === "keys" && props.access) {
      const count = owned("keys").filter(({ type }) => type === "api_key").length;
      if (count) return `${count} ${count === 1 ? "key" : "keys"} · added in ${configuredPlatformName()}`;
    }
    const types = [...new Set(tabModels().map(({ model }) => accountType(model)))];
    return types.join(" · ");
  };
  // The tab of a saved choice that has no row now: a hidden runtime has no source, a login source has no runtime.
  const unavailableTab = (): Tab | "owned" | "cli" | undefined => {
    const saved = props.unavailable;
    return saved?.runtime ? runtimeTab(saved.runtime) : saved?.source;
  };
  const selectedDetail = () => {
    const model = props.selected;
    const current = selectedTab();
    if (model && current) return `${current === "keys" ? providerBrand(model.provider) : label(current)} · ${accountType(model)}`;
    const saved = unavailableTab();
    return saved ? `${saved === "owned" ? configuredPlatformName() : saved === "cli" ? labels.cli : label(saved)} · Unavailable` : props.unavailableDetail ?? "Source not set";
  };
  const summaryDetail = () => {
    const model = props.selected;
    const current = selectedTab();
    if (props.inlineSummary && model && current) return current === "keys" ? providerBrand(model.provider) : label(current);
    return selectedDetail();
  };
  const gone = () => !props.selected && !props.loading ? props.unavailable : undefined;
  const name = () => props.selected ? displayName(props.selected) : props.unavailable?.model;
  const summaryTab = (): string | undefined => {
    const saved = props.unavailable;
    const source = unavailableTab();
    // Saved choices usually omit credential type. Treat known sign-in providers as subscriptions unless a key was specified.
    const ownedTab = source === "owned" && saved?.provider
      ? tabFor(saved.provider, source, saved.credentialType ?? "oauth") : undefined;
    return selectedTab() ?? ownedTab ?? (source === "owned" ? "keys" : source);
  };
  // The closed field names the provider by its logo, also for a key. The rail and the subtitle tell the access type.
  const fieldMark = () => {
    const model = props.selected;
    const current = selectedTab();
    if (!model || !current) return;
    return model.runtime ? current : providerMark(model.provider) ?? current;
  };
  const triggerTab = () => props.fieldTrigger ? fieldMark() : summaryTab();
  const openTab = () => {
    setError("");
    const saved = summaryTab();
    setRequestedTab(selectedTab() ?? (saved && tabs().includes(saved as Tab) ? saved as Tab : undefined));
  };
  const signOut = async (provider: string) => {
    if (signingOut() || !props.access) return;
    setSigningOut(true);
    setError("");
    try { await props.access.signOut(provider); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Sign-out failed. Try again."); }
    finally { setSigningOut(false); }
  };
  const selectTab = (value: Tab, reset: () => void) => {
    setRequestedTab(value);
    reset();
  };
  const tabKey = (event: KeyboardEvent, value: Tab, reset: () => void, phone: boolean) => {
    const items = tabs();
    const index = items.indexOf(value);
    const next = event.key === "Home" ? items[0] : event.key === "End" ? items.at(-1)
      : event.key === (phone ? "ArrowRight" : "ArrowDown") ? items[(index + 1) % items.length]
      : event.key === (phone ? "ArrowLeft" : "ArrowUp") ? items[(index - 1 + items.length) % items.length] : undefined;
    if (!next) return;
    event.preventDefault();
    selectTab(next, reset);
    document.getElementById(`${id}-${next}`)?.focus();
  };
  const missingLogin = () => {
    const saved = gone();
    if (!props.access || saved?.source !== "owned" || props.access.data.owned.some(({ providerId }) => providerId === saved.provider)) return;
    if (saved.provider === "anthropic") return "Claude";
    if (saved.provider === "openai-codex") return "ChatGPT";
  };
  const goneNote = (close: () => void) => <Show when={gone()}>{(saved) =>
    <div class="model-picker-gone">
      <Icon name="circle-alert" aria-hidden="true" />
      <p><strong>{saved().model}</strong>{" "}<Show when={missingLogin()} fallback="isn’t available anymore. Pick another model.">
        {(provider) => <>isn’t available: there is no {provider()} sign-in anymore. Pick another model, or{" "}
          <button type="button" class="model-picker-link" onClick={() => { close(); props.access?.open(); }}>sign in to {provider()}</button>.</>}
      </Show></p>
    </div>
  }</Show>;
  const renderPanel = ({ phone, search, results, reset, close }: PickerPanelParts) => <Show when={tabs().length} fallback={
    <div class="model-picker-no-models">
      <strong>No models yet</strong>
      {goneNote(close)}
      <Show when={props.access} fallback={<Show when={capabilities.multiUser} fallback={
        <Show when={!isDesktopWindow()}><p>Open the {configuredPlatformName()} app on this computer to sign in to a provider or add an API key.</p></Show>
      }><p>An admin adds model access on the gateway’s computer.</p></Show>}>
        {(access) => <Button variant="primary" size="md" icon="plus" onClick={() => { close(); access().open(); }}>Add model access</Button>}
      </Show>
    </div>
  }>
    <div class="model-picker-rail">
      <div role="tablist" aria-label="Model sources" aria-orientation={phone() ? "horizontal" : "vertical"}>
        <For each={rail}>{({ group, ids }) => <Show when={groupTabs(group, ids).some((source) => tabs().includes(source))}>
          <div class="model-picker-rail-group" role={group ? "group" : "presentation"} aria-label={group === "platform" ? configuredPlatformName() : group || undefined}>
            <Show when={group}><span aria-hidden="true">{group === "platform" ? configuredPlatformName() : group}</span></Show>
            <For each={groupTabs(group, ids).filter((source) => tabs().includes(source))}>{(source) => <Tooltip label={label(source)} placement="right" topLayer><button type="button" role="tab" id={`${id}-${source}`}
              aria-label={label(source)}
              aria-selected={tab() === source} aria-controls={`${id}-models`} tabindex={tab() === source ? 0 : -1}
              onClick={() => selectTab(source, reset)} onKeyDown={(event) => tabKey(event, source, reset, phone())}>
              <ModelSourceIcon source={source} image={icon(source)} />
              <Show when={phone()}><span>{label(source)}</span></Show>
            </button></Tooltip>}</For>
          </div>
        </Show>}</For>
      </div>
      <Show when={props.access}><Tooltip label="Add model access" placement="right" topLayer><button type="button" class="model-picker-add" aria-label="Add model access" onClick={() => { close(); props.access?.open(); }}>
        <Icon name="plus" aria-hidden="true" />
        <Show when={phone()}><span>Add</span></Show>
      </button></Tooltip></Show>
    </div>
    <div class="model-picker-pane" id={`${id}-models`} role={tab() ? "tabpanel" : undefined} aria-labelledby={tab() ? `${id}-${tab()}` : undefined}>
      <Show when={tab()}>{(current) => <>
        <header class="model-picker-header">
          <div>
            <div class="model-picker-heading"><strong>{label(current())}</strong>
              <Show when={current() === "claude"}><span class="model-picker-tag">Experimental</span></Show>
            </div>
            <Show when={detail()}><small>{detail()}</small></Show>
          </div>
          <Show when={current() === "chatgpt" || current() === "claude" ? owned(current())[0] : undefined}>{(credential) =>
            <button type="button" disabled={signingOut()} onClick={() => void signOut(credential().providerId)}>Sign out</button>
          }</Show>
          <Show when={current() === "keys" && props.access}><button type="button" onClick={() => { close(); props.access?.open(true); }}>Add a key</button></Show>
        </header>
      </>}</Show>
      <Show when={error()}><p class="model-picker-error" role="alert">{error()}</p></Show>
      {goneNote(close)}
      {search}
      {results}
    </div>
  </Show>;

  // While the list loads, a saved model has no name or source yet: show the wait, not the raw id.
  const waiting = () => props.loading === true && !props.selected;
  return <SearchPicker label={props.label ?? "Model"} invalid={props.invalid} describedBy={props.describedBy} nameIsLabel={props.nameIsLabel} searchLabel="Search models" placeholder="Select a model" disabled={props.disabled || props.loadError || waiting()}
    selected={props.selected && modelKey(props.selected)}
    selectionLabel={props.loadError ? "Couldn’t load models" : waiting() ? "Loading models" : name() ? `${name()}, ${selectedDetail()}` : undefined}
    summary={props.loadError ? <><Icon name="circle-alert" aria-hidden="true" /><span>Couldn’t load models</span></>
      : waiting() ? <Loading class="model-picker-loading" label="Loading models" announce={false} />
      : name() ? <ModelSummary name={name()!} detail={summaryDetail()} tab={triggerTab()} icon={icon(triggerTab())} model={props.selected} fieldTrigger={props.fieldTrigger} gone={!!gone()} hideReady={props.inlineSummary}
        isDefault={props.defaultKey !== undefined && !!props.selected && modelKey(props.selected) === props.defaultKey} />
      : props.fieldTrigger ? <><Icon name="cpu" aria-hidden="true" /><span class="search-picker-muted">Select a model</span></> : undefined}
    onOpen={openTab} onSelect={props.onSelect} panel={{ minWidth: props.preferBelow ? 0 : 380, preferBelow: props.preferBelow, class: "model-picker-panel", layout: renderPanel }}
    empty={(query, refresh) => {
      if (!normalize(query)) return;
      const counts = new Map<Tab, number>();
      for (const { tab: source } of searchRows(query)) counts.set(source, (counts.get(source) ?? 0) + 1);
      const others = tabs().filter((source) => source !== tab() && counts.has(source));
      const current = tab();
      if (!current || !others.length) return;
      return <div class="model-picker-matches">
        <p role="status">No match in {label(current)}.</p>
        <For each={others}>{(source) => <button type="button" aria-label={`${label(source)} ${counts.get(source)} ${counts.get(source) === 1 ? "match" : "matches"}`} onClick={() => selectTab(source, refresh)}>
          <ModelSourceIcon source={source} image={icon(source)} />
          <span>{label(source)}</span>
          <small>{counts.get(source)} {counts.get(source) === 1 ? "match" : "matches"}</small>
          <Icon name="arrow-right" aria-hidden="true" />
        </button>}</For>
      </div>;
    }}
    groups={(query) => {
      const visible = searchRows(query).filter((entry) => entry.tab === tab());
      const byProvider = tab() === "keys" || new Set(tabModels().map(({ model }) => model.provider)).size > 1;
      const groups = new Map<string, Model[]>();
      for (const { model } of visible) {
        const provider = byProvider ? model.provider : "";
        const rows = groups.get(provider) ?? [];
        rows.push(model);
        groups.set(provider, rows);
      }
      return [...groups].map(([provider, models]) => ({
        id: provider, label: provider ? providerBrand(provider) : undefined,
        rows: models.map((model) => ({ id: modelKey(model), value: modelKey(model), content: <ModelSummary name={displayName(model)} model={model} inPanel isDefault={props.defaultKey !== undefined && modelKey(model) === props.defaultKey} /> })),
      }));
    }} />;
}
