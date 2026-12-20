import { For, Show, batch, createComputed, createMemo, createResource, createSignal, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import { releaseCatalogChanged } from "../../api/release-catalog";
import { gatewayKey, type GatewayName } from "../../api/gateway";
import { fetchAdminTopExtensions, saveTopExtensions, type AdminTopExtensions, type TopExtensions } from "../../api/top-extensions";
import { ListGroupLabel, ListRow, ListRows } from "../../components/settings";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { SegmentedControl, type SegmentedOption } from "../../components/ui/SegmentedControl";
import { Skeleton } from "../../components/ui/Skeleton";
import { createResourceKey } from "../../lib/resource-key";

export type VisibilityKind = "extensions" | "mcp";
type VisibilityOption = "Standard" | "Featured" | "Hidden";
const visibilityOptions: readonly SegmentedOption<VisibilityOption>[] = [
  { value: "Standard", label: "Standard" },
  { value: "Featured", label: "Featured", icon: "star" },
  { value: "Hidden", label: "Hidden", icon: "eye-off" },
];
type Scope = { kind: VisibilityKind; gateway: GatewayName; visitKey: GatewayName; allowed: boolean; enabled: boolean };

// A PUT replaces both flag lists. A second page must read only after the first page's write settles.
const [activeWrites, setActiveWrite] = createStore<Record<string, symbol | undefined>>({});

function useVisibility(scope: Scope) {
  const [ownWrite, setOwnWrite] = createSignal<symbol>();
  const write = () => activeWrites[gatewayKey(scope.gateway)];
  const ownsWrite = () => write() !== undefined && write() === ownWrite();
  const otherWrite = () => write() !== undefined && !ownsWrite();
  const [catalogRevision, setCatalogRevision] = createSignal(0);
  const revision = createMemo((last: number) => write() ? last : catalogRevision(), 0);
  const catalogChanged = (event: Event) => {
    if (scope.enabled && event instanceof CustomEvent && (event.detail ?? undefined) === scope.gateway) {
      setCatalogRevision((value) => value + 1);
    }
  };
  window.addEventListener(releaseCatalogChanged, catalogChanged);
  onCleanup(() => window.removeEventListener(releaseCatalogChanged, catalogChanged));
  const [loaded, { mutate, refetch }] = createResource(
    createResourceKey(() => scope.allowed && !otherWrite() && (scope.enabled || ownsWrite())
      ? { gateway: scope.gateway, revision: String(revision()) } : null),
    async ({ gateway }) => ({ key: gatewayKey(gateway), data: await fetchAdminTopExtensions(gateway) })
  );
  const data = createMemo(() => {
    if (loaded.error || !scope.enabled || loaded.state === "unresolved" || loaded.state === "pending") return undefined;
    const value = loaded.latest;
    return value?.key === gatewayKey(scope.gateway) ? value.data : undefined;
  });
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [unknown, setUnknown] = createSignal(false);
  let visit = 0;
  createComputed(() => {
    void scope.visitKey;
    void scope.gateway;
    visit++;
    setOwnWrite(undefined);
    setPending(false);
    setError(undefined);
    setUnknown(false);
  });
  onCleanup(() => { visit++; });
  const loading = () => otherWrite() || loaded.loading;
  const disabled = () => pending() || unknown() || loading() || !scope.enabled;
  const kind = () => scope.kind;
  const selected = (value: string): VisibilityOption =>
    data()?.system[kind()].includes(value) ? "Hidden" : data()?.[kind()].includes(value) ? "Featured" : "Standard";

  async function settleRead(live: () => boolean) {
    try { await refetch(); } catch { /* The resource exposes the read failure. */ }
    if (live()) setUnknown(Boolean(loaded.error));
  }

  async function save(value: string, option: VisibilityOption) {
    const current = data();
    if (!current || disabled() || selected(value) === option) return;
    const host = scope.gateway;
    const mine = visit;
    const live = () => visit === mine;
    const flags = (list: string[], include: boolean) => include
      ? list.includes(value) ? list : [...list, value]
      : list.filter((item) => item !== value);
    const next: TopExtensions = {
      extensions: current.extensions,
      mcp: current.mcp,
      [kind()]: flags(current[kind()], option === "Featured"),
      system: { ...current.system, [kind()]: flags(current.system[kind()], option === "Hidden") },
    };
    const lock = Symbol();
    const key = gatewayKey(host);
    batch(() => {
      setOwnWrite(lock);
      setActiveWrite(key, lock);
      setPending(true);
      setError(undefined);
    });
    try {
      const saved = await saveTopExtensions(next, host);
      if (live()) mutate({ key: gatewayKey(host), data: { ...current, ...saved } });
    } catch (cause) {
      // A write can commit before its reply fails. Read this visit's gateway before unlocking.
      if (live()) {
        setError(cause instanceof Error ? cause.message : "Save failed.");
        if (scope.allowed) await settleRead(live);
      }
    } finally {
      batch(() => {
        if (live()) {
          setOwnWrite(undefined);
          setPending(false);
        }
        setActiveWrite(key, undefined);
      });
    }
  }

  async function retryRead() {
    if (pending()) return;
    const mine = visit;
    setPending(true);
    await settleRead(() => visit === mine);
    if (visit === mine) setPending(false);
  }

  return { loaded, loading, data, error, unknown, pending, disabled, selected, save, retryRead };
}

function mcpSource(server: AdminTopExtensions["candidates"]["mcp"][number]) {
  const source = server.source;
  if (!source) return;
  const origin = source.shared ? "Shared"
    : source.agents.length === 1 ? `${source.agents[0]}’s mcp.json` : `${source.agents.length} agents’ mcp.json`;
  return `${origin} · used by ${server.agentCount} ${server.agentCount === 1 ? "agent" : "agents"}`;
}

export function Visibility(props: Scope) {
  const view = useVisibility(props);
  const extensions = createMemo(() => view.data()?.candidates.extensions ?? []);
  const control = (key: string, name: string) => (
    <SegmentedControl label={`Visibility of ${name}`} options={visibilityOptions}
      value={view.selected(key)} onChange={(option) => void view.save(key, option)}
      disabled={view.disabled()} stretch />
  );
  const extensionGroup = (title: string, builtIn: boolean) => {
    const rows = createMemo(() => extensions().filter((entry) => (entry.builtIn !== false) === builtIn));
    return (
      <Show when={rows().length}>
        <section aria-label={title}>
          <ListGroupLabel count={rows().length}>{title}</ListGroupLabel>
          <ListRows>
            <For each={rows()}>{(entry) => (
              <ListRow label={entry.displayName} name={entry.displayName} description={entry.description}
                logo={entry.iconDataUri} icon="puzzle"
                actions={control(entry.id, entry.displayName)} phoneActions />
            )}</For>
          </ListRows>
        </section>
      </Show>
    );
  };

  return (
    <Show when={props.enabled}>
      <Show when={view.error()}>{(error) => <Notice>{error()}</Notice>}</Show>
      <Show when={view.unknown()}>
        <Notice actionLabel="Read again" actionIcon={false} actionDisabled={view.pending()} actionWrap onAction={() => void view.retryRead()}>
          Couldn’t read the flags after the error. The change may have gone through. Read them again before you change anything.
        </Notice>
      </Show>
      <Show when={view.loaded.error}>
        {(error) => <Notice>{error() instanceof Error ? error().message : "Failed to load."}</Notice>}
      </Show>
      <Show when={view.data()} fallback={<Show when={view.loading()}><Skeleton rows={props.kind === "extensions" ? 4 : 3} /></Show>}>
        {(data) => (
          <Show when={props.kind === "extensions"} fallback={
            <Show when={data().candidates.mcp.length} fallback={<EmptyState title="No HTTP MCP servers configured." />}>
              <div class="visibility-mcp-list">
                <ListRows>
                  <For each={data().candidates.mcp}>{(server) => (
                    <ListRow label={server.displayName} name={server.displayName}
                      logo={server.iconUrl} icon="plug"
                      description={<code>{server.url}</code>}
                      meta={mcpSource(server)}
                      actions={control(server.url, server.displayName)} phoneActions />
                  )}</For>
                </ListRows>
              </div>
            </Show>
          }>
            <Show when={extensions().length} fallback={<EmptyState title="No extensions." />}>
              {extensionGroup("Built in", true)}
              {extensionGroup("Installed from the catalog", false)}
            </Show>
          </Show>
        )}
      </Show>
    </Show>
  );
}
