import { A } from "@solidjs/router";
import { createSignal, For, Show } from "solid-js";
import type { AgentConnection } from "../../api/connections";
import type { ExtensionCatalogEntry } from "../../api/extensions";
import type { GatewayName } from "../../api/gateway";
import { isSingleUser, type Requester } from "../../lib/requester";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Tooltip } from "../ui/Tooltip";
import { agentExtensionHref } from "./agent-extensions";
import type { AgentConnectionsState } from "./agent-connections";

const KIND_LABELS: Record<AgentConnection["kind"], string> = {
  oauth: "Account sign-in",
  extension: "API credentials",
  mcp: "MCP server",
};

function matchingExtension(connection: AgentConnection, catalog: ExtensionCatalogEntry[]): ExtensionCatalogEntry | undefined {
  if (connection.kind === "mcp") return undefined;
  const matches = catalog.filter((extension) =>
    connection.kind === "extension" ? extension.id === connection.id : extension.oauth?.provider === connection.id
  );
  return matches.find((extension) => extension.enabled) ?? matches[0];
}

function iconFor(connection: AgentConnection, catalog: ExtensionCatalogEntry[]): string | undefined {
  if (connection.kind === "mcp") return connection.iconUrl;
  return matchingExtension(connection, catalog)?.iconDataUri;
}

function displayName(connection: AgentConnection): string {
  const name = connection.kind === "mcp" ? connection.name.replace(/\s*\(MCP\)$/, "") : connection.name;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function AgentConnectionsView(props: {
  agentName: string;
  agentId?: string;
  gateway?: GatewayName;
  state: AgentConnectionsState;
  catalog: ExtensionCatalogEntry[];
  requester: Requester;
  backState: { backTo: string };
  openSettings: (extensionId: string, row: string) => void;
}) {
  const singleUser = () => isSingleUser(props.requester);
  return <div class="connections-view">
    <Show when={props.state.mainState() === "loading"}>
      <p class="connections-loading" role="status">Loading connections…</p>
    </Show>
    <Show when={props.state.mainState() === "error"}>
      <div class="connections-error" role="alert">
        <Icon name="triangle-alert" aria-hidden="true" />
        <span>Couldn’t load connections.</span>
        <Button size="sm" class="connections-retry" icon="rotate-cw" onClick={() => void props.state.refresh()}>Retry</Button>
      </div>
    </Show>
    <Show when={props.state.mainState() === "ready"}>
      <Show when={props.state.actionError()}>{(message) =>
        <div class="connections-error" role="alert">
          <Icon name="triangle-alert" aria-hidden="true" />
          <span>{message()}</span>
        </div>}
      </Show>
      <Show when={props.state.mcpState() === "loading"}>
        <p class="connections-loading" role="status">Loading MCP connections…</p>
      </Show>
      <Show when={props.state.mcpState() === "error"}>
        <div class="connections-error" role="alert">
          <Icon name="triangle-alert" aria-hidden="true" />
          <span>MCP connections unavailable: {props.state.mcpError() ?? "Failed to load MCP connection status"}</span>
          <Button size="sm" class="connections-retry" icon="rotate-cw" onClick={() => void props.state.refresh()}>Retry</Button>
        </div>
      </Show>
      <Show when={props.state.mcpState() === "ready" && props.state.rows().length === 0}>
        <div class="connections-empty">
          <b>No accounts connected to {props.agentName}</b>
          <span>When an extension needs an account, {props.agentName} asks you to connect it in Extensions.</span>
        </div>
      </Show>
      <Show when={props.state.rows().length > 0}>
        <ul class="connections-list">
          <For each={props.state.rows()}>{(connection) => {
            const key = `${connection.kind}:${connection.id}`;
            const name = displayName(connection);
            const [broken, setBroken] = createSignal<string>();
            const icon = () => {
              const src = iconFor(connection, props.catalog);
              return src !== broken() ? src : undefined;
            };
            const extension = () => matchingExtension(connection, props.catalog);
            // Extension settings open in place. Its own page and MCP servers keep their link.
            const settingsId = () => {
              if (!props.agentId || connection.kind === "mcp") return undefined;
              const match = extension();
              return match && !(match.tier === "bespoke-route" && match.configRoutePath && props.requester.isExtensionEnabled(match.id))
                ? match.id : undefined;
            };
            const href = () => {
              if (!props.agentId) return undefined;
              if (connection.kind === "mcp") {
                return `/agents/${encodeURIComponent(props.agentId!)}/mcp-servers/${encodeURIComponent(connection.id)}`;
              }
              const match = extension();
              if (!match) return undefined;
              return agentExtensionHref(match, props.agentId, props.gateway, (id) => props.requester.isExtensionEnabled(id));
            };
            const teamReconnect = () => connection.needsReconnect?.team === true;
            const body = () => <>
              <span class="extensions-logo" aria-hidden="true">
                <Show when={icon()} fallback={name.charAt(0).toUpperCase()}>
                  {(src) => <img src={src()} alt="" onError={() => setBroken(src())} />}
                </Show>
              </span>
              <span class="connections-row-copy">
                <span class="connections-row-title">
                  <span class="connections-row-name">{name}</span>
                  <span class="connections-row-kind">{KIND_LABELS[connection.kind]}</span>
                </span>
                <span class="connections-statuses">
                  <Show when={!singleUser()} fallback={
                    teamReconnect()
                      ? <span class="connections-status connections-status-warn" role="img" aria-label="Needs reconnecting">
                        <Icon name="triangle-alert" aria-hidden="true" />Needs reconnecting
                      </span>
                      : <span class="connections-status connections-status-ok" role="img" aria-label="Connected: connected">
                        <Icon name="circle-check" aria-hidden="true" />Connected
                      </span>
                  }>
                    <ScopeStatus label="Just me" connected={connection.personal} reconnect={connection.needsReconnect?.personal === true} />
                    <ScopeStatus label="Whole team" connected={connection.team} reconnect={teamReconnect()} />
                  </Show>
                </span>
              </span>
            </>;
            const glyph = () => <span class="extensions-glyph" aria-hidden="true"><Icon name="settings-2" /></span>;
            return <li class="connections-row" data-row={key}>
              <div class="connections-row-main">{body()}</div>
              <Show when={settingsId()} fallback={
                <Show when={href()}>{(target) => <>
                  <A class="extensions-row-hit" href={target()} state={props.backState} aria-label={`Configure ${name}`} />
                </>}</Show>
              }>
                {(id) => <button type="button" class="extensions-row-hit" aria-label={`Configure ${name}`}
                  onClick={() => props.openSettings(id(), key)} />}
              </Show>
              <Show when={!singleUser() && connection.personal}>
                <div class="connections-row-end">
                  <Tooltip label="Remove your own connection"
                    detail={connection.team
                      ? "The team connection stays"
                      : `Your requests can’t use ${name} until you connect again`}>
                    <Button size="sm" class="connections-disconnect" aria-label={`Disconnect your own ${name} connection`}
                      disabled={props.state.pending() !== undefined}
                      onClick={() => void props.state.disconnect(connection)}>
                      {props.state.pending() === key ? "Disconnecting…" : "Disconnect"}
                    </Button>
                  </Tooltip>
                </div>
              </Show>
              <Show when={settingsId() || href()}>{glyph()}</Show>
            </li>;
          }}</For>
        </ul>
      </Show>
    </Show>
  </div>;
}

function ScopeStatus(props: { label: string; connected: boolean; reconnect: boolean }) {
  const tone = () => props.reconnect ? "needs reconnecting" : props.connected ? "connected" : "not connected";
  return <span class="connections-status" classList={{
    "connections-status-warn": props.reconnect,
    "connections-status-ok": !props.reconnect && props.connected,
  }} role="img" aria-label={`${props.label}: ${tone()}`}>
    <Icon name={props.reconnect ? "triangle-alert" : props.connected ? "circle-check" : "circle-dashed"} aria-hidden="true" />
    {props.label}
  </span>;
}
