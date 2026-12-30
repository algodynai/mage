import { A } from "@solidjs/router";
import { createEffect, createSignal, createUniqueId, For, Match, on, onCleanup, Show, Switch as Choose, untrack } from "solid-js";
import { AddCustomExtension } from "../AddCustomExtension";
import { fetchMcpServer, type McpServer } from "../../api/mcp-servers";
import { onOAuthReturn } from "../../lib/oauth-popup";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { PanelViewSwitch } from "../ui/PanelViewSwitch";
import { Switch } from "../ui/Switch";
import { Tooltip } from "../ui/Tooltip";
import { extensionRowKey, type createAgentExtensions, type ExtensionRow } from "./agent-extensions";
import { createExtensionsView, type ExtensionsTab, type ExtensionsView, type SettingsKind } from "./extensions-view";
import { createAgentConnections } from "./agent-connections";
import { AgentConnectionsView } from "./AgentConnectionsView";
import { DESKTOP_SIGN_IN_WAITING } from "../../lib/oauth-popup-flow";
import { isDesktopWindow } from "../../lib/desktop-window";
import { ExtensionLogo } from "./ExtensionLogo";
import { ExtensionDetails } from "../../pages/ExtensionDetails";
import { ReleaseCatalog } from "../../pages/admin/ReleaseCatalog";
import { ExtensionIcon } from "../../pages/admin/ExtensionIcon";
import { McpServerDetails } from "../../pages/McpServerDetails";
import { isSingleUser } from "../../lib/requester";
import "./ExtensionsPanel.css";

export type { ExtensionsTab };

type LiveServer = { state?: McpServer["state"]; failed: boolean; checking: boolean };

export function ExtensionsPanel(props: {
  agentName: string;
  extensions: ReturnType<typeof createAgentExtensions>;
  hasPanel?: (id: string) => boolean;
  openPanel: (id: string) => void;
  /** Tab, open settings and unsaved edits, when the panel host reads them too. */
  view?: ExtensionsView;
}) {
  onCleanup(props.extensions.cancelConnect);
  const requester = props.extensions.requester;
  const gateway = () => props.extensions.target()?.gateway;
  const target = props.extensions.target;
  const canAddCustom = () => requester().isExtensionEnabled("mcp") && props.extensions.mcp()?.canConfigureTeam !== false;

  const panelId = createUniqueId();

  const connections = createAgentConnections(
    () => target()?.id,
    () => target()?.gateway,
    requester,
    () => true,
    () => ({ extensions: props.extensions.catalog()[0]?.canConfigureTeam, mcp: props.extensions.mcp()?.canConfigureTeam }),
    () => void props.extensions.refresh(),
  );
  const views = [
    { id: "extensions" as const, label: "Extensions" },
    {
      id: "connections" as const, label: "Connections",
      extra: <Show when={connections.dotCount() > 0}>
        <span class="panel-connections-dot" aria-hidden="true" />{" "}
        <span class="panel-connections-vh">({connections.dotCount()} needs reconnecting)</span>
      </Show>,
    },
  ];

  const [liveServers, setLiveServers] = createSignal<Record<string, LiveServer>>({});
  let checkGeneration = 0;
  const requests = new Map<string, number>();
  createEffect(() => {
    void target()?.id;
    void target()?.gateway;
    checkGeneration++;
    requests.clear();
    setLiveServers({});
  });
  onCleanup(() => { checkGeneration++; });
  const checkServer = async (name: string, quiet = false) => {
    const current = target();
    if (!current) return;
    const generation = checkGeneration;
    const request = (requests.get(name) ?? 0) + 1;
    requests.set(name, request);
    const currentRequest = () => checkGeneration === generation && target() === current && requests.get(name) === request;
    const previous = liveServers()[name];
    if (!quiet || (previous?.state === undefined && !previous?.failed)) {
      setLiveServers((servers) => ({ ...servers, [name]: { ...servers[name], checking: true, failed: false } }));
    }
    try {
      const list = await fetchMcpServer(current.id, name, current.gateway);
      if (!currentRequest()) return;
      const state = list.servers.find((server) => server.name === name)?.state;
      setLiveServers((servers) => ({ ...servers, [name]: { state: state ?? servers[name]?.state, checking: false, failed: false } }));
    } catch {
      if (!currentRequest()) return;
      setLiveServers((servers) => ({ ...servers, [name]: { ...servers[name], checking: false, failed: true } }));
    }
  };
  const refreshMcpStatus = () => {
    if (props.extensions.state() !== "ready") return;
    for (const server of props.extensions.mcp()?.servers ?? []) {
      if (!server.shared || server.enabled) void checkServer(server.name, true);
    }
  };
  onCleanup(onOAuthReturn(refreshMcpStatus, { extension: "mcp" }));
  createEffect(() => {
    const extensionState = props.extensions.state();
    const mcp = props.extensions.mcp();
    const current = target();
    if (extensionState !== "ready" || !current || !mcp) return;
    const active = mcp.servers.filter((server) => !server.shared || server.enabled).map((server) => server.name);
    untrack(() => {
      const existing = liveServers();
      for (const name of active) {
        if (existing[name]?.checking) continue;
        void checkServer(name, true);
      }
    });
  });

  const view = props.view ?? createExtensionsView();
  const currentTab = view.tab;
  /** The open settings or page, in place of the list. */
  const nested = () => view.settings() ?? view.page();
  const canBrowse = () => isSingleUser(requester()) || requester().isSuperadmin;
  // A lost access closes the catalog, as the button that opens it goes away.
  createEffect(() => { if (view.page() === "catalog" && requester().ready && !canBrowse()) view.close(); });
  let scroller: HTMLDivElement | undefined;
  let list: HTMLDivElement | undefined;
  /** Opens the settings in place. Back returns to `row`. */
  const openSettings = (kind: SettingsKind, id: string, row?: string, adding?: string) =>
    view.open(id, { kind, row, adding, scrollTop: scroller?.scrollTop });
  // Back to the list: read it again, so that it shows what changed in the settings.
  createEffect(on(nested, (open, was) => {
    if (open || !was) return;
    void props.extensions.refresh();
    if (typeof was === "object" && was.adding) void connections.refresh();
  }, { defer: true }));
  // Return to the scroll position and the row that was opened, as soon as the list is on screen.
  createEffect(() => {
    if (nested()) return;
    const ready = currentTab() === "connections" ? connections.mainState() !== "loading" : props.extensions.state() !== "loading";
    if (!ready) return;
    queueMicrotask(() => {
      const place = list?.isConnected ? view.takePlace() : undefined;
      if (!place) return;
      if (scroller) scroller.scrollTop = place.scrollTop;
      const row = [...list!.querySelectorAll<HTMLElement>("[data-row]")].find((item) => item.dataset.row === place.row);
      (row?.querySelector<HTMLElement>(".extensions-row-hit, button, a")
        ?? list!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus({ preventScroll: true });
    });
  });
  // Another agent or gateway: its list, not the settings of the old one.
  createEffect(on(() => target()?.id, (id, previous) => { if (previous && id !== previous) view.close(); }, { defer: true }));
  const changed = () => { void props.extensions.refresh(); void connections.refresh(); };
  const notAdded = (id: string) => props.extensions.addable().some((item) => item.kind === "extension" && item.id === id);
  const rowSwitch = (id: string) => {
    const row = () => props.extensions.rows().find((item) => item.kind === "extension" && item.id === id);
    return () => {
      const current = row();
      const toggle = current?.toggle;
      return current && toggle
        ? { checked: current.on, disabled: toggle.disabled, busy: toggle.busy, error: toggle.error, change: (next: boolean) => props.extensions.toggle(current, next) }
        : undefined;
    };
  };
  const sharedSwitch = (name: string) => () => {
    const current = props.extensions.sharedSwitch(name);
    return current && { checked: current.on, disabled: current.disabled, busy: current.busy, error: current.error,
      change: (next: boolean) => props.extensions.setShared(name, next) };
  };
  const control = (row: ExtensionRow) => row.panel ? `Open ${row.name}` : `Configure ${row.name}`;

  const mainContent = () => <Choose>
    <Match when={props.extensions.state() === "loading"}>
      <p role="status">Loading extensions…</p>
    </Match>
    <Match when={props.extensions.state() === "error"}>
      <p role="alert">Could not load extensions.</p>
      <Button size="sm" onClick={() => void props.extensions.refresh()}>Try again</Button>
    </Match>
    <Match when={props.extensions.state() === "ready"}>
      <Show when={props.extensions.notices().length}>
        <div class="extensions-notices">
          <For each={props.extensions.notices().map((notice) => notice.key)}>{(key) => {
            const notice = () => props.extensions.notices().find((item) => item.key === key);
            return <Show when={notice()}>{(entry) => {
              const state = () => props.extensions.connectStatus(entry());
              const waiting = () => state()?.phase === "preparing" || state()?.phase === "waiting";
              const error = () => {
                const value = state();
                return value?.phase === "failed" ? value.message : undefined;
              };
              return <div class="extensions-notice">
                <ExtensionLogo logo={entry().logo} />
                <div class="extensions-notice-copy">
                  <strong>{entry().message}</strong><br />
                  <Show when={isDesktopWindow() && waiting()} fallback={<>{props.agentName} can use it once you connect.</>}>
                    <span role="status">{DESKTOP_SIGN_IN_WAITING}</span>
                  </Show>
                  <Show when={error()}>{(message) => <div class="extensions-error" role="alert">{message()}</div>}</Show>
                </div>
                <div class="extensions-notice-actions">
                  <Button size="sm" variant="primary" classList={{ "extensions-connect": true }}
                    aria-busy={waiting()} disabled={!props.extensions.canConnect() || props.extensions.connecting()}
                    onClick={() => props.extensions.connect(entry())}>
                    {waiting() ? "Waiting for sign-in…" : entry().label}
                  </Button>
                  <Show when={waiting()}>
                    <Button size="sm" variant="ghost" onClick={props.extensions.cancelConnect}>Cancel</Button>
                  </Show>
                </div>
              </div>;
            }}</Show>;
          }}</For>
        </div>
      </Show>
      <h3>On for {props.agentName}</h3>
      <Show when={props.extensions.rows().length} fallback={<p>No extensions are on for {props.agentName} yet.</p>}>
        <ul class="extensions-rows">
          <For each={props.extensions.rows().map(extensionRowKey)}>{(key) => {
            const row = () => props.extensions.rows().find((item) => extensionRowKey(item) === key);
            return <Show when={row()}>{(entry) => {
              const tab = () => entry().panel;
              const glyph = () => tab() ? "chevron-right" : "settings-2";
              const label = () => control(entry());
              const live = () => liveServers()[entry().id];
              const mcpTrouble = () => entry().kind === "mcp" && entry().on
                && (live()?.failed === true || live()?.state === "unreachable");
              const status = () => mcpTrouble()
                ? (live()?.failed ? "Failed to check status." : "Unreachable")
                : entry().status;
              const inPlace = () => (entry().kind === "extension" || entry().kind === "mcp") && !tab();
              return <li class="extensions-row" data-row={extensionRowKey(entry())}>
                <ExtensionLogo logo={entry().logo} />
                <div class="extensions-row-copy">
                  <div class="extensions-name">
                    <span class="extensions-name-text">{entry().name}</span>
                    <Show when={entry().system}><span class="extensions-system">System</span></Show>
                  </div>
                  <div class="extensions-status">
                    <span class="extensions-status-text">{status()}</span>
                    <Show when={mcpTrouble()}>
                      <button type="button" class="extensions-retry" aria-label={`Retry ${entry().id}`}
                        onClick={() => void checkServer(entry().id)}>Retry</button>
                    </Show>
                  </div>
                </div>
                <Show when={inPlace()} fallback={
                  <Show when={tab() && props.hasPanel?.(tab()!)} fallback={
                    <A class="extensions-row-hit" href={entry().href!} aria-label={label()} />
                  }>
                    <button type="button" class="extensions-row-hit" aria-label={label()} onClick={() => props.openPanel(tab()!)} />
                  </Show>
                }>
                  <button type="button" class="extensions-row-hit" aria-label={label()}
                    onClick={() => openSettings(entry().kind === "mcp" ? "mcp" : "extension", entry().id, extensionRowKey(entry()))} />
                </Show>
                <div class="extensions-actions">
                  <span class="extensions-glyph" aria-hidden="true"><Icon name={glyph()} /></span>
                  <Show when={entry().toggle}>{(toggle) =>
                    <Tooltip label={toggle().disabled ?? ""} disabled={() => !toggle().disabled}>
                      <span class="extensions-switch" tabIndex={toggle().disabled ? 0 : undefined}
                        aria-label={toggle().disabled}>
                        <Switch aria-label={entry().name} checked={entry().on} disabled={!!toggle().disabled}
                          busy={toggle().busy} onChange={(next) => props.extensions.toggle(entry(), next)} />
                      </span>
                    </Tooltip>
                  }</Show>
                </div>
                <Show when={entry().toggle?.error}>{(error) =>
                  <div class="extensions-error" role="alert">{error()}</div>
                }</Show>
              </li>;
            }}</Show>;
          }}</For>
        </ul>
      </Show>
      <section class="extensions-add">
        <div class="extensions-add-heading">
          <h3>Add to {props.agentName}</h3>
          <div class="extensions-heading-actions">
            <Show when={canBrowse()}>
              <span class="extensions-view-opener" data-row="view:catalog">
                <button type="button" class="extensions-heading-button" onClick={() => view.openPage("catalog", scroller?.scrollTop)}>
                  <Icon name="layout-grid" aria-hidden="true" />Browse the catalog
                </button>
              </span>
            </Show>
            <Show when={canAddCustom()}>
              <span class="extensions-view-opener" data-row="view:add">
                <button type="button" class="extensions-heading-button" onClick={() => view.openPage("add", scroller?.scrollTop)}>
                  <Icon name="plus" aria-hidden="true" />Add custom extension
                </button>
              </span>
            </Show>
          </div>
        </div>
        <Show when={props.extensions.addable().length} fallback={<p>Nothing else to add to {props.agentName}.</p>}>
          <ul class="extensions-rows">
            <For each={props.extensions.addable().map(extensionRowKey)}>{(key) => {
              const item = () => props.extensions.addable().find((entry) => extensionRowKey(entry) === key);
              return <Show when={item()}>{(entry) => <li class="extensions-row extensions-row-addable" data-row={extensionRowKey(entry())}>
                <ExtensionLogo logo={entry().logo} />
                <div class="extensions-row-copy">
                  <div class="extensions-name"><span class="extensions-name-text">{entry().name}</span></div>
                  <div class="extensions-status"><span class="extensions-status-text">{entry().description}</span></div>
                </div>
                <Tooltip label={entry().disabled ?? ""} disabled={() => !entry().disabled}>
                  <span tabIndex={entry().disabled ? 0 : undefined} aria-label={entry().disabled}>
                    <Button size="sm" classList={{ "extensions-add-button": true }} disabled={!!entry().disabled || entry().busy}
                      aria-busy={entry().busy} aria-label={entry().busy ? `Adding ${entry().name}…` : `Add ${entry().name}`}
                      onClick={() => {
                        const item = entry();
                        if (item.mode === "setup") openSettings("extension", item.id, extensionRowKey(item), item.name);
                        else props.extensions.add(item);
                      }}>{entry().busy ? "Adding…" : "Add"}</Button>
                  </span>
                </Tooltip>
                <Show when={entry().error}>{(error) => <div class="extensions-error" role="alert">{error()}</div>}</Show>
              </li>}</Show>;
            }}</For>
          </ul>
        </Show>
      </section>
    </Match>
  </Choose>;

  const catalogView = () => <ReleaseCatalog gateway={gateway()} ready={!!target() && canBrowse()} canWrite={canBrowse()}
    icon={(src) => <ExtensionIcon src={src} />}
    frame={(actions, content) => <div class="ext-settings extensions-catalog">
      <div class="ext-settings-scroll">
        <div class="ext-settings-top">
          <div class="ext-settings-title">
            <h3 tabIndex={-1} ref={(element) => queueMicrotask(() => element.focus())}>Catalog</h3>
            <p>Installed extensions are available to every agent. Add them to {props.agentName} from the list.</p>
          </div>
          {actions}
        </div>
        {content}
      </div>
    </div>} />;

  return <div class="extensions-panel">
    <Show when={view.settings()} keyed fallback={<Choose>
      <Match when={view.page() === "catalog"}>{catalogView()}</Match>
      <Match when={!view.page()}><div class="extensions-list" ref={list}>
        <PanelViewSwitch label="Show" views={views} value={currentTab()} onChange={view.setTab} panelId={panelId} />
        <div class="extensions-panel-view" id={panelId} role="tabpanel" aria-labelledby={`${panelId}-tab-${currentTab()}`}>
          <div class="extensions-panel-scroll" ref={scroller}>
            <Choose>
              <Match when={currentTab() === "connections"}>
                <AgentConnectionsView agentName={props.agentName} agentId={target()?.id}
                  state={connections} catalog={props.extensions.catalog()} requester={requester()}
                  openSettings={openSettings} />
              </Match>
              <Match when={currentTab() === "extensions"}>
                {mainContent()}
              </Match>
            </Choose>
          </div>
        </div>
      </div></Match>
    </Choose>}>
      {(open) => <Show when={target()} fallback={<p class="extensions-panel-scroll" role="status">Loading extension…</p>}>
        {(current) => open.kind === "mcp" ? <McpServerDetails
          panel={{
            id: current().id, gateway: current().gateway, name: open.id, agentName: props.agentName, requester, view,
            toggle: sharedSwitch(open.id), onChanged: changed,
          }} /> : <ExtensionDetails extensionId={open.id} requester={requester}
          panel={{
            id: current().id, gateway: current().gateway, view,
            notAdded: () => notAdded(open.id), toggle: rowSwitch(open.id), onChanged: changed,
            adding: open.adding, onDone: open.adding ? view.close : undefined,
          }} />}
      </Show>}
    </Show>
    <AddCustomExtension agentId={canAddCustom() ? target()?.id : undefined} agentName={props.agentName}
      gateway={gateway()} singleUser={isSingleUser(requester())} user={requester().user}
      list={props.extensions.mcp()} open={view.page() === "add"} listShown={!nested()}
      onClose={() => { if (view.page() === "add") view.close(); }}
      onDirtyChange={view.setDirty} reload={props.extensions.refresh}
      onOpenCatalog={canBrowse() ? () => view.openPage("catalog") : undefined} />
  </div>;
}
