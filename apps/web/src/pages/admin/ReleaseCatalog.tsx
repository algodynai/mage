import { Icon } from "../../components/ui/Icon";
import { configuredPlatformName } from "../../lib/capabilities";
import { For, Match, Show, Switch, createComputed, createMemo, createResource, createSignal, createUniqueId, onCleanup, type JSX } from "solid-js";
import type { ReleaseCatalogRow } from "@mage/shared";
import { compareVersions } from "@mage/shared/compare-versions";
import { changeReleaseCatalog, fetchCatalogRuntime, fetchReleaseCatalog, lostCatalogResponse, releaseCatalogChanged, saveCatalogRuntimePath } from "../../api/release-catalog";
import type { GatewayName } from "../../api/gateway";
import { clearUnknownExtensionUpdate, enqueueExtensionUpdate, extensionUpdateRow, formatWaitingMessage } from "../../lib/extension-updates";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { TextField } from "../../components/ui/Field";
import { createCachedRead } from "../../lib/cached-read";
import { releaseCatalogQuery } from "../../lib/page-reads";

import { ListGroupLabel, ListRow, ListRows } from "../../components/settings";
import { ActionMenu, type ActionMenuItem } from "../../components/ui/ActionMenu";
import { EmptyState } from "../../components/ui/EmptyState";
import { FilterChip, SearchField } from "../../components/ui/Filters";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/Skeleton";
import { StatusWord } from "../../components/ui/StatusWord";
import { useIsPhone } from "../../lib/viewport";
import "./ReleaseCatalog.css";

const isInstalled = (entry: ReleaseCatalogRow) => entry.state === "manual" || Boolean(entry.installedVersion);
const badge = (entry: ReleaseCatalogRow) => ({ available: "Available", installed: "Installed", update: "Update available",
  manual: "Managed by hand", incompatible: `Needs ${configuredPlatformName()} ${entry.minMage}` })[entry.state];
const label = (entry: ReleaseCatalogRow) => entry.name ?? entry.id;
const usage = (entry: ReleaseCatalogRow) => entry.usedByAgents === 0 ? "Not used by any agent" : `Used by ${entry.usedByAgents} ${entry.usedByAgents === 1 ? "agent" : "agents"}`;

let ownCatalogEventDepth = 0;
function emitCatalogChanged(gateway: GatewayName) {
  ownCatalogEventDepth++;
  try {
    window.dispatchEvent(new CustomEvent(releaseCatalogChanged, { detail: gateway }));
  } finally {
    ownCatalogEventDepth--;
  }
}

function RuntimePath(props: { gateway: GatewayName; id: string; canWrite: boolean }) {
  const [value, setValue] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string>();
  const [readError, setReadError] = createSignal<string>();
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const hintId = createUniqueId();
  const [details, { refetch }] = createResource(async () => {
    setReadError(undefined);
    try {
      const data = await fetchCatalogRuntime(props.gateway, props.id, controller.signal);
      setValue(data.override ?? "");
      return data;
    } catch (error) {
      setReadError(error instanceof Error ? error.message : "Could not read the binary path.");
      return undefined;
    }
  });
  const disabled = () => !props.canWrite || saving() || details.loading || !details();
  const dirty = () => value() !== (details()?.override ?? "");
  const statusMessages = () => {
    const runtimes = details()?.runtimes ?? [];
    return runtimes.flatMap(({ displayName, status }) => {
      const prefix = runtimes.length === 1 ? "" : displayName + " — ";
      if (status?.installed === false) return [<p>{prefix}Not found. Install the CLI or enter its path.</p>];
      if (!status?.installed || !status.binaryPath) return [];
      return [<p><Icon name="circle-check" aria-hidden="true" /><span>{prefix}Detected <code>{status.binaryPath}</code></span></p>];
    });
  };
  async function save(path: string | null) {
    if (disabled()) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      await saveCatalogRuntimePath(props.gateway, props.id, path);
      // A new path changes which CLI lists the models: model lists elsewhere must reread.
      emitCatalogChanged(props.gateway);
      if (controller.signal.aborted) return;
      setValue(path ?? "");
      await refetch();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save the binary path.");
    } finally {
      setSaving(false);
    }
  }

  return <div class="release-catalog-runtime">
    <form class="release-catalog-runtime-form" onSubmit={(event) => {
      event.preventDefault();
      if (dirty()) void save(value() || null);
    }}>
      <TextField label="Binary path" placeholder="Auto-detect" value={value()} maxLength={4096}
        disabled={disabled()} aria-describedby={hintId} onInput={(event) => setValue(event.currentTarget.value)} />
      <div class="release-catalog-actions">
        <Button type="submit" size="md" disabled={disabled() || !dirty()}>Save</Button>
        <Button size="md" disabled={disabled() || !details()?.override} onClick={() => void save(null)}>Clear</Button>
      </div>
    </form>
    <div id={hintId} role="status">
      <Show when={details.loading} fallback={statusMessages()}>
        <p>Checking for the CLI…</p>
      </Show>
    </div>
    <Show when={readError()}>{(error) => <>
      <p class="top-error" role="alert">{error()}</p>
      <Button onClick={() => void refetch()}>Retry</Button>
    </>}</Show>
    <Show when={saveError()}>{(error) => <p class="top-error" role="alert">{error()}</p>}</Show>
  </div>;
}

export function ReleaseCatalog(props: {
  gateway: GatewayName; ready: boolean; canWrite: boolean; icon: (url?: string) => JSX.Element; onChange?: () => void;
  frame?: (actions: JSX.Element, content: JSX.Element) => JSX.Element;
}) {
  const phone = useIsPhone();
  const catalog = createCachedRead(() => props.ready && releaseCatalogQuery(props.gateway));
  const { data, refetch, mutate } = catalog;
  /** Makes the gateway read its catalog source again. */
  const readAgain = () => fetchReleaseCatalog(props.gateway, true);
  const [search, setSearch] = createSignal("");
  const [category, setCategory] = createSignal<string>();
  const [selected, setSelected] = createSignal<string>();
  const [confirm, setConfirm] = createSignal<string>();
  const [pending, setPending] = createSignal<Record<string, boolean>>({});
  const [errors, setErrors] = createSignal<Record<string, string | undefined>>({});
  const [unknownRows, setUnknownRows] = createSignal<Record<string, boolean>>({});
  /** Rows updated in this page visit; they show "Updated" instead of "Installed" until a page reload. */
  const [updated, setUpdated] = createSignal<Record<string, boolean>>({});
  const justUpdated = (entry: ReleaseCatalogRow) => updated()[entry.id] && entry.state === "installed";
  let visit = 0;
  createComputed(() => {
    void [props.gateway, props.ready];
    visit++;
    setSelected(undefined);
    setConfirm(undefined);
    setCategory(undefined);
    setPending({});
    setErrors({});
    setUnknownRows({});
    setUpdated({});
  });
  onCleanup(() => { visit++; });
  createComputed(() => {
    const target = props.gateway;
    if (!props.ready) return;
    const onCatalogChange = (event: Event) => {
      if (!(event instanceof CustomEvent) || ownCatalogEventDepth > 0) return;
      const expected = target === undefined ? null : target;
      if (event.detail !== expected) return;
      props.onChange?.();
      void refetch();
    };
    window.addEventListener(releaseCatalogChanged, onCatalogChange);
    onCleanup(() => window.removeEventListener(releaseCatalogChanged, onCatalogChange));
  });
  const categories = createMemo(() => Array.from(new Set(data()?.entries.flatMap((entry) => entry.category ? [entry.category] : []))).sort());
  const entries = createMemo(() => data()?.entries.filter((entry) =>
    (!category() || entry.category === category()) &&
    [entry.id, entry.name, entry.tagline].some((text) => text?.toLowerCase().includes(search().trim().toLowerCase()))) ?? []);
  async function change(item: ReleaseCatalogRow, remove: boolean) {
    if (!props.ready || !props.canWrite || pending()[item.id]) return;
    const gateway = props.gateway;
    const mine = visit;
    setConfirm(undefined);
    setPending((all) => ({ ...all, [item.id]: true }));
    setErrors((all) => ({ ...all, [item.id]: undefined }));
    setUpdated((all) => ({ ...all, [item.id]: false }));
    try {
      if (unknownRows()[item.id] || extensionUpdateRow(gateway, item.id)?.status === "unknown") {
        const fresh = await fetchReleaseCatalog(gateway);
        if (mine !== visit) return;
        if (!fresh) throw new Error("Could not read the current catalog.");
        setUnknownRows((all) => ({ ...all, [item.id]: false }));
        clearUnknownExtensionUpdate(gateway, item.id);
        mutate(() => fresh);
        emitCatalogChanged(gateway);
        props.onChange?.();
        return;
      }
      const entry = await changeReleaseCatalog(gateway, item.id, remove);
      emitCatalogChanged(gateway);
      if (mine !== visit) return;
      if (!remove && item.state === "update") setUpdated((all) => ({ ...all, [item.id]: true }));
      const previous = data();
      if (previous && entry) {
        const entries = previous.entries.map((old) => old.id === entry.id ? {
          ...entry,
          iconDataUri: entry.iconDataUri ?? (old.iconUrl === entry.iconUrl ? old.iconDataUri : undefined),
        } : old);
        mutate(() => ({ ...previous, entries }));
      }
      props.onChange?.();
      await refetch();
    } catch (error) {
      if (mine !== visit) return;
      if (gateway !== undefined && !remove && lostCatalogResponse(error)) {
        setUnknownRows((all) => ({ ...all, [item.id]: true }));
      } else {
        setErrors((all) => ({ ...all, [item.id]: error instanceof Error ? error.message : "The extension operation failed." }));
      }
    } finally {
      if (mine === visit) setPending((all) => ({ ...all, [item.id]: false }));
    }
  }

  function renderRow(entry: ReleaseCatalogRow) {
    const docs = () => {
      const url = entry.docsUrl;
      return url && /^https?:\/\//i.test(url) && URL.canParse(url) ? url : undefined;
    };
    const canRemove = () => !!entry.installedVersion && entry.state !== "manual";
    const storeRow = () => extensionUpdateRow(props.gateway, entry.id);
    const waiting = () => pending()[entry.id] || storeRow()?.status === "updating" || storeRow()?.status === "queued";
    const waitingForAgents = () => storeRow()?.status === "waiting";
    const unknown = () => unknownRows()[entry.id] || storeRow()?.status === "unknown";
    const rowError = () => errors()[entry.id] ?? (storeRow()?.status === "failed" ? storeRow()?.failureMessage : undefined);
    const showUpdated = () => justUpdated(entry) || (storeRow()?.status === "updated" && entry.state === "installed");
    const rowMeta = () => [
      !entry.runtime && (isInstalled(entry) || entry.usedByAgents > 0) ? usage(entry) : undefined,
      entry.category?.replace(/^./, (letter) => letter.toUpperCase()),
      ...versionMeta(),
    ].filter(Boolean);
    /** A hand-installed row never shows the catalog version as the installed one. */
    const versionMeta = () => entry.state !== "manual" ? [entry.installedVersion ?? entry.version]
      : entry.installedVersion ? [entry.installedVersion]
      : ["Version unknown", entry.version && `${entry.version} in the catalog`];
    const outdatedByHand = () => entry.state === "manual" && !!entry.version && !!entry.installedVersion &&
      compareVersions(entry.version, entry.installedVersion) > 0;
    const warning = () => entry.state === "update" || outdatedByHand() ? `${entry.version} available`
      : entry.state === "incompatible" ? badge(entry) : undefined;
    const action = () => (
      <Button size="sm" variant={entry.state === "update" ? "primary" : "secondary"}
        disabled={waiting()} onClick={() => {
          if (entry.state === "update") {
            if (!props.ready || !props.canWrite || waiting()) return;
            setErrors((all) => ({ ...all, [entry.id]: undefined }));
            enqueueExtensionUpdate(props.gateway, entry.id, {
              entry,
              now: waitingForAgents(),
            });
            return;
          }
          void change(entry, false);
        }}>
        {entry.state === "update" ? (waitingForAgents() ? "Update now" : `Update to ${entry.version}`) : "Install"}
      </Button>
    );
    const menuItems = () => {
      const url = docs();
      const items: ActionMenuItem[] = [];
      if (url) items.push({ label: "Documentation", icon: "book-open", onSelect: () => { window.open(url, "_blank", "noopener,noreferrer"); } });
      if (canRemove()) items.push({ label: "Remove", icon: "trash-2", danger: true, onSelect: () => setConfirm(entry.id) });
      return items;
    };
    const hasExtra = () => selected() === entry.id || waiting() || waitingForAgents() || unknown() || !!rowError() || props.canWrite && entry.state === "update" && phone();
    return <ListRow label={label(entry)}
      name={<>
        <button type="button" class="release-catalog-title" aria-expanded={selected() === entry.id}
          onClick={() => setSelected(selected() === entry.id ? undefined : entry.id)}>{label(entry)}</button>
        <Show when={entry.state === "manual"}><span class="release-catalog-tag">Managed by hand</span></Show>
      </>}
      tile={props.icon(entry.iconDataUri)}
      description={entry.tagline}
      meta={rowMeta().length || warning() ? <>
        <span class="release-catalog-meta" classList={{ "release-catalog-meta--manual": entry.state === "manual" }}>{rowMeta().join(" · ")}</span>
        <Show when={warning()}>{(text) => <span class="release-catalog-warning">{rowMeta().length ? "· " : ""}<span>{text()}</span></span>}</Show>
      </> : undefined}
      actions={
        <Switch>
          <Match when={!props.canWrite}>
            <StatusWord tone="mute" icon={entry.state === "installed" ? "check" : undefined}>{badge(entry)}</StatusWord>
          </Match>
          <Match when={unknown()}>
            <StatusWord tone="warn">Outcome unknown</StatusWord>
            <Button size="sm" disabled={waiting()} onClick={() => void change(entry, false)}>Check current status</Button>
          </Match>
          <Match when={true}>
            <Show when={showUpdated()}><StatusWord tone="ok" icon="check">Updated</StatusWord></Show>
            <Show when={entry.state === "available" || entry.state === "update" && !phone()}>{action()}</Show>
            <Show when={isInstalled(entry) && menuItems().length}>
              <ActionMenu label={`Actions for ${label(entry)}`} class="settings-row-menu-trigger"
                trigger={<Icon name="ellipsis" aria-hidden="true" />} items={menuItems()} disabled={waiting()} fitViewport separateDanger />
            </Show>
          </Match>
        </Switch>
      }
      extra={hasExtra() ? <>
        <Show when={props.canWrite && !unknown() && entry.state === "update" && phone()}>{action()}</Show>
        <Show when={selected() === entry.id}>
          <div class="release-catalog-detail">
            <Show when={entry.description}><p>{entry.description}</p></Show>
            <Show when={entry.state === "manual"}>
              <p>Installed by hand, so {configuredPlatformName()} can’t update it.{entry.version
                ? " Update the files yourself, or remove the folder from the gateway’s extensions folder and install it from here." : ""}</p>
            </Show>
            <Show when={docs()}>{(url) => <a href={url()} target="_blank" rel="noreferrer">Documentation</a>}</Show>
            <Show when={entry.runtime && entry.installedVersion}>
              <RuntimePath gateway={props.gateway} id={entry.id} canWrite={props.canWrite && !waiting()} />
            </Show>
          </div>
        </Show>
        <Show when={waitingForAgents()}><div role="status">{formatWaitingMessage(storeRow()?.inUseBy)}</div></Show>
        <Show when={waiting()}><div role="status">{storeRow()?.status === "queued" ? "Next" : "Operation in progress."}</div></Show>
        <Show when={unknown()}><div role="alert" class="top-error">The result is unknown because the response was lost. Check the current status before retrying.</div></Show>
        <Show when={rowError()}>{(error) => <div role="alert" class="top-error">{error()}</div>}</Show>
      </> : undefined}
    />;
  }

  const installed = createMemo(() => entries().filter(isInstalled));
  const available = createMemo(() => entries().filter((entry) => !isInstalled(entry)));
  const updates = () => installed().filter((entry) => entry.state === "update").length;
  const staleNotice = () => {
    const cause = catalog.error();
    if (cause instanceof Error) return cause.message;
    const fetchedAt = data()?.fetchedAt;
    if (!fetchedAt) return "Couldn’t reach the catalog.";
    const date = new Date(fetchedAt);
    const shown = date.toLocaleDateString(undefined, {
      month: "short", day: "numeric", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    });
    return `Couldn’t reach the catalog. Showing the copy from ${shown}.`;
  };
  const refresh = <Show when={props.canWrite && data()}><Button size="md" icon="rotate-cw" disabled={catalog.loading()}
    onClick={() => void refetch(readAgain)}>Refresh</Button></Show>;
  const body = <Show when={props.ready}>
    <section aria-label="Catalog" class="release-catalog">
      <Show when={catalog.error() || data()?.stale}>
        <Notice busy={catalog.loading()} onAction={() => void refetch(props.canWrite ? readAgain : undefined)}>{staleNotice()}</Notice>
      </Show>
      <Show when={!data() && catalog.loading() && !catalog.error()}><Skeleton rows={5} label="Loading extensions" /></Show>
      <Show when={data()}>
        <div class="release-catalog-toolbar">
          <SearchField label="Search extensions" value={search()} onInput={setSearch} />
          <div class="release-catalog-filters" aria-label="Categories" role="group">
            <FilterChip pressed={!category()} onClick={() => setCategory(undefined)}>All</FilterChip>
            <For each={categories()}>{(name) => <FilterChip pressed={category() === name} onClick={() => setCategory(name)}>{name}</FilterChip>}</For>
          </div>
        </div>
        <Show when={installed().length}>
          <ListGroupLabel count={installed().length} right={updates() ? `${updates()} ${updates() === 1 ? "update" : "updates"}` : undefined}>Installed</ListGroupLabel>
          <ListRows label="Installed"><For each={installed()}>{renderRow}</For></ListRows>
        </Show>
        <Show when={available().length}>
          <ListGroupLabel count={available().length}>Available</ListGroupLabel>
          <ListRows label="Available"><For each={available()}>{renderRow}</For></ListRows>
        </Show>
        <Show when={!entries().length}>
          <Show when={search().trim() || category()} fallback={<EmptyState icon="blocks" title="No extensions are available.">Check the catalog source.</EmptyState>}>
            <div class="release-catalog-no-match">
              <p role="status">{search().trim() ? `No extensions match “${search().trim()}”.` : "No extensions match."}</p>
              <Button variant="ghost" onClick={() => { setSearch(""); setCategory(undefined); }}>Clear search</Button>
            </div>
          </Show>
        </Show>
      </Show>
      <Show when={props.canWrite && data()?.entries.find((entry) => entry.id === confirm())} keyed>
        {(entry) => <ConfirmDialog sheet title={`Remove ${label(entry)}?`}
          description={`${entry.runtime ? "This removes the runtime from the model picker" : usage(entry)}. You can install it again later.`}
          confirmLabel="Remove" danger onCancel={() => setConfirm(undefined)} onConfirm={() => change(entry, true)} />}
      </Show>
    </section>
  </Show>;
  return props.frame ? props.frame(refresh, body) : <>{refresh}{body}</>;
}
