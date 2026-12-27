import { type Accessor, createComputed, createEffect, createMemo, createResource, createSignal, on, onCleanup, Show } from "solid-js";
import {
  disconnectMcpServer,
  fetchMcpServer,
  fetchMcpServersFast,
  type McpServerList,
  mcpDisplayName,
  removeMcpServer,
  iconRefreshOutcome,
  refreshMcpServerIcon,
  type McpScope,
  type McpServer,
} from "../api/mcp-servers";
import { preferredScope, STATUS_CONNECTED, STATUS_NOT_SET_UP, STATUS_RECONNECT, type ScopeStatus } from "../components/CredentialScopeTabs";
import { McpIcon } from "../components/McpExtensionCard";
import { OAUTH_CONNECT_CARD_STYLES } from "../components/OAuthConnectCard";
import { EXTENSION_DETAILS_STYLES } from "./ExtensionDetails";
import { onOAuthReturn } from "../lib/oauth-popup";
import { showToast } from "../lib/toast";
import { isSingleUser, type Requester } from "../lib/requester";
import { createOAuthPopupFlow, type OAuthVerdict } from "../lib/oauth-popup-flow";
import { fetchMcpStatus, type McpServerStatus } from "../api/connections";
import { startRemoteOAuth } from "../api/oauth";
import { gatewayKey, type GatewayName } from "../api/gateway";
import { ActionMenu, type ActionMenuItem } from "../components/ui/ActionMenu";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { Icon } from "../components/ui/Icon";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Switch } from "../components/ui/Switch";
import { Tooltip } from "../components/ui/Tooltip";
import type { ExtensionsView } from "../components/chat/extensions-view";
import { Portal } from "solid-js/web";
import { McpSettingsForm } from "./McpSettingsForm";
import { ScopeUsageNote, TEAM_MANAGED_NOTE } from "../components/ScopedConnectionNotes";

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/**
 * The settings of one MCP server, in the Extensions panel. OAuth servers get the same
 * Just me / Whole team connect UX as OAuth extensions; other HTTP servers get
 * a JSON editor for their mcp.json entry (shared by the whole team).
 */
export function McpServerDetails(props: {
  panel: {
    id: string;
    gateway: GatewayName;
    name: string;
    agentName: string;
    requester: Accessor<Requester>;
    view: ExtensionsView;
    /** The switch of a shared server, with the state and the write queue of the list. */
    toggle: () => { checked: boolean; disabled?: string; busy?: boolean; error?: string; change: (next: boolean) => void } | undefined;
    /** Something was saved, so the list is stale. */
    onChanged: () => void;
  };
}) {
  const params = {
    get agentId() { return props.panel.id; },
    get serverName() { return props.panel.name; },
  };
  const gateway = () => props.panel.gateway;
  const requester = props.panel.requester;
  const flow = createOAuthPopupFlow();
  // The host of the panel reads the result of a link and removes it from the address.
  const oauthResult = props.panel.view.takeResult();
  const [servers, { refetch: refetchFast }] = createResource(
    () => ({ agent: params.agentId, name: params.serverName, gateway: gateway() }),
    async (key) => ({ ...key, list: await fetchMcpServersFast(key.agent, key.name, key.gateway) })
  );
  const fastStatus = createMemo<McpServerList | undefined>((previous) => {
    // A failed second read keeps the view, and with it the edits.
    if (servers.error) return previous;
    const loaded = ["ready", "refreshing"].includes(servers.state) ? servers.latest : undefined;
    return loaded?.agent === params.agentId && loaded?.name === params.serverName && loaded?.gateway === gateway() ? loaded.list : undefined;
  });
  const [live, setLive] = createSignal<{ agent: string; name: string; gateway: string | undefined; list: McpServerList }>();
  const [checking, setChecking] = createSignal(false);
  const [statusFailed, setStatusFailed] = createSignal(false);
  let request = 0;
  const refetch = async () => {
    const agent = params.agentId;
    const name = params.serverName;
    const host = gateway();
    const configured = fastStatus()?.servers.find((server) => server.name === name);
    if (!configured || (configured.shared && !configured.enabled)) return;
    const currentRequest = ++request;
    setChecking(true);
    setStatusFailed(false);
    const current = () => request === currentRequest && params.agentId === agent && params.serverName === name && gateway() === host;
    try {
      const list = await fetchMcpServer(agent, name, host);
      if (current()) setLive({ agent, name, gateway: host, list });
    } catch {
      if (current()) setStatusFailed(true);
    } finally {
      if (current()) setChecking(false);
    }
  };
  onCleanup(() => { request++; });
  createEffect(() => {
    const list = fastStatus();
    const configured = list?.servers.find((server) => server.name === params.serverName);
    const active = configured && (!configured.shared || configured.enabled);
    request++;
    // Later checks are silent: the last answer stays until the next one.
    if (!active) setLive(undefined);
    setChecking(false);
    setStatusFailed(false);
    if (active) void refetch();
  });
  const status = () => {
    const latest = live();
    return latest?.agent === params.agentId && latest.name === params.serverName && latest.gateway === gateway() ? latest.list : fastStatus();
  };
  const server = createMemo<McpServer | undefined>(() => status()?.servers.find((item) => item.name === params.serverName));
  if (oauthResult?.status === "connected") showToast(`Connected to ${mcpDisplayName(params.serverName, server()?.title)}`, "success");
  const canConfigureTeam = () => status()?.canConfigureTeam !== false;
  const canEditLabels = () => status()?.canEditLabels === true;
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  // The identity of these settings: gateway, agent, and server. Each change starts a new generation, so a late
  // result of an older identity changes no state, starts no navigation, and refreshes no other target.
  const identity = createMemo(() => gatewayKey(gateway(), params.agentId, params.serverName));
  let generation = 0;
  createComputed(() => {
    void identity();
    generation++;
    setBusy(false);
    setError(undefined);
  });
  // The page ends all mutation authority when it closes: no navigation, error, or refresh follows.
  onCleanup(() => { generation++; });
  /** The target of one mutation. Its result counts only while the settings show the same server. */
  const mutation = () => {
    const key = identity();
    const mine = generation;
    return { agentId: params.agentId, gateway: gateway(), name: params.serverName, live: () => generation === mine && identity() === key };
  };
  const [pickedScope, setScope] = createSignal<McpScope>(oauthResult?.scope ?? "personal");
  const singleUser = () => isSingleUser(requester());
  const scope = () => singleUser() ? "team" : pickedScope();
  let scopePicked = !!oauthResult;
  let scopeKey = JSON.stringify([params.agentId, params.serverName, gateway()]);
  createEffect(() => {
    const key = JSON.stringify([params.agentId, params.serverName, gateway()]);
    if (key !== scopeKey) {
      scopeKey = key;
      scopePicked = false;
      setScope("personal");
    }
  });
  // A new agent, gateway, server, or tab ends the sign-in of the old one.
  createEffect(() => {
    void [params.agentId, params.serverName, gateway(), scope()];
    flow.cancel();
  });

  createEffect(() => {
    onCleanup(onOAuthReturn(() => void refetch(), { extension: "mcp" }));
  });

  const tabStatus = (target: McpScope): ScopeStatus | undefined => {
    const state = target === "personal" ? server()?.personalState : server()?.teamState;
    if (!server()) return oauthResult?.scope === target && oauthResult.status === "connected" ? STATUS_CONNECTED : undefined;
    if (state === "needs_reconnect") return STATUS_RECONNECT;
    return state === "connected" ? STATUS_CONNECTED : STATUS_NOT_SET_UP;
  };

  createEffect(() => {
    if (!server() || scopePicked || !requester().ready) return;
    scopePicked = true;
    setScope(preferredScope({ personal: tabStatus("personal"), team: tabStatus("team") }, !!requester().user));
  });

  const scopedState = () => (scope() === "personal" ? server()?.personalState : server()?.teamState);
  const teamReadOnly = () => scope() === "team" && !canConfigureTeam();

  const flowBusy = () => flow.state().phase === "preparing" || flow.state().phase === "waiting";
  /** Sign-in in the panel never leaves the chat: a popup, for local and linked agents. */
  const connect = () => {
    const host = gateway();
    const agent = params.agentId;
    const name = params.serverName;
    const credentialScope = scope();
    setError(undefined);
    const stateOf = (statuses: McpServerStatus[]) => statuses.find((item) => item.name === name)?.state;
    void flow.begin<McpServerStatus[]>({
      read: (signal) => fetchMcpStatus(agent, credentialScope, host, signal),
      start: async (signal) => host === undefined
        ? new URL(`/api/mcp/oauth/authorize?${new URLSearchParams({ agent, server: name, scope: credentialScope })}`, window.location.origin).href
        : startRemoteOAuth(host, agent, credentialScope, { kind: "mcp", server: name }, signal),
      verdict: (before, now): OAuthVerdict => stateOf(now) === "connected" && stateOf(before) !== "connected" ? "connected" : "pending",
      canProve: (before) => stateOf(before) !== "connected",
      onConnected: async () => { await refetch(); props.panel.onChanged(); },
    });
  };

  const disconnect = async () => {
    const run = mutation();
    setBusy(true);
    setError(undefined);
    // A sign-in that still runs must not connect the account again.
    flow.cancel();
    try {
      await disconnectMcpServer(run.agentId, run.name, scope(), run.gateway);
      if (run.live()) { await refetch(); props.panel.onChanged(); }
    } catch (cause) {
      if (run.live()) setError(errorMessage(cause, "Failed to disconnect MCP server."));
    } finally { if (run.live()) setBusy(false); }
  };

  const [iconOverride, setIconOverride] = createSignal<{ agent: string; name: string; gateway: string | undefined; iconUrl?: string }>();
  const [refreshingIcon, setRefreshingIcon] = createSignal(false);
  const [iconMessage, setIconMessage] = createSignal<string>();
  const [iconError, setIconError] = createSignal<string>();
  let iconRequest = 0;
  createEffect(() => {
    void params.agentId; void params.serverName; void gateway();
    iconRequest++;
    setIconOverride(undefined);
    setRefreshingIcon(false);
    setIconMessage(undefined);
    setIconError(undefined);
  });
  onCleanup(() => { iconRequest++; });
  const refreshIcon = async () => {
    const agent = params.agentId;
    const name = params.serverName;
    const host = gateway();
    const currentRequest = ++iconRequest;
    const current = () => iconRequest === currentRequest && params.agentId === agent && params.serverName === name && gateway() === host;
    setRefreshingIcon(true);
    setIconMessage(undefined);
    setIconError(undefined);
    try {
      const result = await refreshMcpServerIcon(agent, name, host);
      if (!current()) return;
      setIconOverride({ agent, name, gateway: host, iconUrl: result.server.iconUrl });
      const outcome = iconRefreshOutcome(result, "Connect this server first, then refresh the icon");
      const list = live()?.agent === agent && live()?.name === name && live()?.gateway === host ? live()!.list : fastStatus();
      if (list) setLive({ agent, name, gateway: host, list: { ...list, servers: list.servers.map((item) => item.name === name ? { ...item, error: undefined, ...result.server } : item) } });
      if ("error" in outcome) setIconError(outcome.error);
      else setIconMessage(outcome.message);
    } catch (cause) {
      if (current()) setIconError(errorMessage(cause, "Failed to refresh MCP server icon."));
    } finally { if (current()) setRefreshingIcon(false); }
  };
  const iconUrl = () => {
    const saved = iconOverride();
    return saved?.agent === params.agentId && saved.name === params.serverName && saved.gateway === gateway() ? saved.iconUrl : server()?.iconUrl;
  };

  const [footer, setFooter] = createSignal<HTMLElement>();
  const displayName = () => mcpDisplayName(params.serverName, server()?.title);
  // The list switch writes through its own queue. Read the server again after that write.
  createEffect(on(() => props.panel.toggle()?.busy, (now, was) => { if (was && !now) void refetchFast(); }, { defer: true }));
  const [removing, setRemoving] = createSignal(false);
  const [removeError, setRemoveError] = createSignal<string>();
  const confirmRemoval = async () => {
    const run = mutation();
    const panel = props.panel;
    setRemoveError(undefined);
    try {
      await removeMcpServer(run.agentId, run.name, run.gateway);
      if (!run.live()) return;
      panel.onChanged();
      panel.view.removed();
    } catch (cause) {
      if (run.live()) setRemoveError(errorMessage(cause, "Failed to remove MCP server."));
    }
  };
  const refreshPanelIcon = async () => {
    await refreshIcon();
    const failure = iconError();
    const message = failure ?? iconMessage();
    if (message) showToast(message, failure ? "error" : "success");
    if (!failure) props.panel.onChanged();
  };
  const menuItems = (current: McpServer): ActionMenuItem[] => canConfigureTeam() && !current.shared ? [
    ...(current.type === "http" ? [{ label: "Refresh icon", icon: "rotate-cw" as const, disabled: refreshingIcon(), onSelect: () => void refreshPanelIcon() }] : []),
    { label: `Remove from ${props.panel.agentName}…`, icon: "trash-2" as const, danger: true, onSelect: () => { setRemoveError(undefined); setRemoving(true); } },
  ] : [];

  const panel = props.panel;
  const unreachable = () => (statusFailed() ? "Failed to check status." : server()?.state === "unreachable" ? "Unreachable" : undefined);
  const firstCheck = () => checking() && !live();
  const account = () => (scope() === "personal" ? server()?.personalAccount : server()?.teamAccount);
  const connected = () => scopedState() === "connected";
  const reconnect = () => scopedState() === "needs_reconnect";
  const troubleInRow = () => connected() && !!unreachable();
  const retryButton = () => <Button size="md" onClick={() => void refetch()}>Retry</Button>;
  const troubleLine = () => <div class="ext-status-line" role="status">
    <Icon name="triangle-alert" aria-hidden="true" /><span>{unreachable()}</span>
    <Button size="sm" onClick={() => void refetch()}>Retry</Button>
  </div>;
  const flowFailure = () => { const current = flow.state(); return current.phase === "failed" ? current.message : undefined; };
  return (
    <div class="ext-settings">
      <div class="ext-settings-scroll">
        <Show when={oauthResult?.status === "error" && oauthResult}>
          {(result) => <p class="ext-details-error" role="alert">{result().error}</p>}
        </Show>
        <Show when={servers.loading && !server()}><p class="ext-details-status" role="status">Loading settings…</p></Show>
        <Show when={servers.error}>
          <div class="ext-details-status ext-details-error" role="alert">Failed to load extension.{" "}<Button size="sm" onClick={() => void refetchFast()}>Try again</Button></div>
        </Show>
        <Show when={!servers.loading && !servers.error && !server()}>
          <div class="ext-details-status ext-details-error">Extension not found.</div>
        </Show>
        <Show when={server()}>
          {(current) => (
            <>
              <div class="ext-settings-top">
                <span class="ext-settings-logo" aria-hidden="true"><McpIcon src={iconUrl()} /></span>
                <div class="ext-settings-title">
                  <h3 tabIndex={-1} ref={(element) => queueMicrotask(() => element.focus())}>{displayName()}</h3>
                  <p>{current().description ?? current().url ?? "Local MCP server"}</p>
                </div>
                <Show when={current().shared && panel.toggle()}>
                  <Tooltip label={panel.toggle()?.disabled ?? ""} disabled={() => !panel.toggle()?.disabled}>
                    <span tabIndex={panel.toggle()?.disabled ? 0 : undefined} aria-label={panel.toggle()?.disabled || undefined}>
                      <Switch aria-label={displayName()} checked={!!panel.toggle()?.checked} disabled={panel.toggle()?.disabled !== undefined}
                        busy={panel.toggle()?.busy} onChange={(next) => panel.toggle()?.change(next)} />
                    </span>
                  </Tooltip>
                </Show>
                <Show when={menuItems(current()).length}>
                  <ActionMenu label={`More for ${displayName()}`} class="ext-settings-more" fitViewport separateDanger
                    trigger={<Icon name="ellipsis" aria-hidden="true" />} items={menuItems(current())}
                    appearance="batch" menuClass="ext-settings-menu" />
                </Show>
              </div>
              <Show when={panel.toggle()?.error}>{(message) => <p class="ext-details-error" role="alert">{message()}</p>}</Show>

              <Show when={current().shared && !current().enabled}>
                <p class="ext-settings-note">{singleUser() ? "From Settings › MCP servers." : "Shared by your admins."}{canConfigureTeam() ? " Enable it to use its tools in this agent." : ""}</p>
              </Show>

              <Show when={(!current().shared || current().enabled) && current().auth === "oauth"}>
                <section class="ext-account" aria-label="Account">
                  <h4>Account</h4>
                  <Show when={!singleUser()}>
                    <SegmentedControl label="Credentials for" value={scope()}
                      options={[{ value: "personal", label: "Just me", disabled: !requester().user }, { value: "team", label: "Whole team" }]}
                      onChange={(next) => { scopePicked = true; setScope(next); }} />
                  </Show>
                  <div class="ext-account-row">
                    <div class="ext-account-copy">
                      <Show when={connected() || reconnect()} fallback={<div class="ext-account-name">No account connected</div>}>
                        <div class="ext-account-name">{account() ?? `${displayName()} account`}</div>
                        <div class="ext-account-state" classList={{ "ext-account-state-warn": reconnect() || troubleInRow() }}>
                          <Icon name={connected() && !troubleInRow() ? "circle-check" : "triangle-alert"} aria-hidden="true" />
                          {troubleInRow() ? unreachable() : connected() ? "Connected" : "Needs reconnecting"}
                        </div>
                      </Show>
                    </div>
                    <div class="ext-account-actions">
                      <Show when={troubleInRow()}>{retryButton()}</Show>
                      <Show when={!teamReadOnly()}>
                        <Show when={connected() || reconnect()}>
                          <Button size="md" disabled={busy()} onClick={() => void disconnect()}>Disconnect</Button>
                        </Show>
                        <Show when={!connected()}>
                          <Button size="md" variant="primary" disabled={busy() || flowBusy()} onClick={connect}>
                            {flowBusy() ? "Waiting for sign-in…" : reconnect() ? "Reconnect" : `Connect ${displayName()}`}
                          </Button>
                        </Show>
                      </Show>
                    </div>
                  </div>
                  <Show when={unreachable() && !connected()}>{troubleLine()}</Show>
                  <Show when={flowBusy()}>
                    <p class="ext-account-note" role="status">
                      Finish the sign-in in the new window. This page confirms the connection.{" "}
                      <Button size="sm" variant="ghost" onClick={() => flow.cancel()}>Cancel</Button>
                    </p>
                  </Show>
                  <Show when={flowFailure() ?? error()}>{(message) => <p class="ext-account-error" role="alert">{message()}</p>}</Show>
                  <Show when={teamReadOnly() && !singleUser()}><p class="ext-account-note">{TEAM_MANAGED_NOTE}</p></Show>
                  <Show when={!singleUser() && (connected() || reconnect())}><ScopeUsageNote scope={scope()} /></Show>
                </section>
              </Show>

              <Show when={(!current().shared || current().enabled) && current().auth !== "oauth"}>
                <Show when={firstCheck()}><p class="ext-settings-note" role="status">Checking…</p></Show>
                <Show when={unreachable()}>{troubleLine()}</Show>
                <Show when={current().shared}>
                  <p class="ext-settings-note">{singleUser() ? "This server is managed in Settings › MCP servers." : "This shared server has no sign-in or configuration here; a superadmin manages it."}</p>
                </Show>
              </Show>

              <Show when={identity()} keyed>
                {(_id) => <McpSettingsForm agentId={params.agentId} gateway={gateway()} name={params.serverName}
                  displayName={displayName()} singleUser={singleUser()} // The fast read is current after a write. A status check can still hold the old label.
                  manualLabel={fastStatus()?.servers.find((item) => item.name === params.serverName)?.manualLabel}
                  jsonEditor={!!server() && !server()?.shared && server()?.auth !== "oauth"}
                  oauthApp={status()?.canConfigureTeam === true && server()?.type === "http" && !server()?.shared}
                  labels={!!server() && canEditLabels() && !server()?.shared}
                  footer={footer} onDirtyChange={panel.view.setDirty}
                  onSaved={async () => { panel.onChanged(); await refetchFast(); }} />}
              </Show>
            </>
          )}
        </Show>
      </div>
      <div class="ext-settings-footer" ref={setFooter} />
      <Show when={removing()}>
        <Portal>
          <ConfirmDialog title={`Remove ${displayName()} from ${panel.agentName}?`} confirmLabel="Remove" loadingLabel="Removing…" danger
            description={`${singleUser() ? "This deletes the extension from this agent." : "This deletes the extension from this agent for all users, not just your connection."}${server()?.auth === "oauth" ? " To keep it, use Disconnect instead." : ""}`}
            error={removeError()} onCancel={() => setRemoving(false)} onConfirm={confirmRemoval} />
        </Portal>
      </Show>
      <style>{OAUTH_CONNECT_CARD_STYLES + EXTENSION_DETAILS_STYLES}</style>
    </div>
  );
}
