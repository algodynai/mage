import { For, Show, createComputed, createMemo, createResource, createSignal, onCleanup } from "solid-js";
import {
  addMcpCatalogServer,
  fetchMcpCatalog,
  mcpDisplayName,
  removeMcpCatalogServer,
  iconRefreshOutcome,
  refreshMcpCatalogIcon,
  updateMcpCatalogServer,
  type McpCatalogServer,
} from "../../api/mcp-servers";
import { McpIcon } from "../../components/McpExtensionCard";
import { Button } from "../../components/ui/Button";
import { gatewayKey } from "../../api/gateway";
import { McpServerDialog, unknownServerList, type McpServerDraft } from "./McpServerDialog";
import { ListGroupLabel, ListRow, ListRows } from "../../components/settings";
import { ActionMenu } from "../../components/ui/ActionMenu";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Icon } from "../../components/ui/Icon";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/Skeleton";
import { adminHref } from "../../lib/settings-nav";
import { ExtensionSettings, useExtensionSettings } from "./ExtensionSettings";
import { createResourceKey } from "../../lib/resource-key";

const message = (cause: unknown, fallback: string) => (cause instanceof Error && cause.message ? cause.message : fallback);

export default function AdminMcpServersPage() {
  const settings = useExtensionSettings();
  const { choice, gateway, requester, canWrite, known: capabilityKnown } = settings;
  const mcpOn = () => capabilityKnown() && requester().isExtensionEnabled("mcp");
  const mcpOff = () => capabilityKnown() && !requester().isExtensionEnabled("mcp");
  const [busy, setBusy] = createSignal(false);
  const [result, { mutate, refetch }] = createResource(
    createResourceKey(() => mcpOn() && (!settings.visibility() || busy()) ? { gateway: gateway() } : null),
    async (key): Promise<{ key: string; servers: McpCatalogServer[] }> => ({ key: gatewayKey(key.gateway), servers: await fetchMcpCatalog(key.gateway) })
  );
  // The catalog of another gateway is never current data. Server names repeat across gateways.
  const servers = createMemo<McpCatalogServer[] | undefined>(() => {
    if (!choice.ready() || !mcpOn() || result.state === "unresolved" || result.state === "pending" || result.error) return undefined;
    // `latest` keeps the last data while a read runs, and it does not suspend the page.
    const value = result.latest;
    return value?.key === gatewayKey(gateway()) ? value.servers : undefined;
  });
  const [error, setError] = createSignal<string>();
  const [addOpen, setAddOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<McpCatalogServer>();
  const [confirming, setConfirming] = createSignal<string>();
  const [iconResults, setIconResults] = createSignal<Record<string, { busy?: boolean; message?: string; error?: string }>>({});
  // After an uncertain write error the list read failed too. Another write stays off until a read works.
  const [listUnknown, setListUnknown] = createSignal(false);
  // Each visit to a gateway has its own number. An answer of an older visit, also one of the same gateway,
  // changes nothing. The page closing ends the visit too. A visit change also drops the forms and the open
  // dialogs, so no draft or confirmation reaches another gateway.
  let visit = 0;
  const iconAttempts = new Map<string, number>();
  createComputed(() => {
    void choice.chosen();
    void gateway();
    visit++;
    iconAttempts.clear();
    setError(undefined);
    setBusy(false);
    setAddOpen(false);
    setEditing(undefined);
    setConfirming(undefined);
    setIconResults({});
    setListUnknown(false);
  });
  createComputed(() => {
    if (!mcpOn() || settings.visibility()) {
      setAddOpen(false);
      setEditing(undefined);
      setConfirming(undefined);
    }
  });
  onCleanup(() => { visit++; });

  /** Reads the list of the exact gateway again. A failed read keeps the unknown state. */
  const settleList = async (live: () => boolean) => {
    if (!live()) return;
    try { await refetch(); } catch { /* The error state of the resource tells the result. */ }
    if (live()) setListUnknown(Boolean(result.error));
  };
  const retryRead = async () => {
    const mine = visit;
    const live = () => visit === mine;
    setBusy(true);
    await settleList(live);
    if (live()) setBusy(false);
  };

  const refreshIcon = async (server: McpCatalogServer) => {
    if (writeOff() || !choice.ready() || iconResults()[server.name]?.busy) return;
    const host = gateway();
    const mine = visit;
    const key = server.name;
    const attempt = (iconAttempts.get(key) ?? 0) + 1;
    iconAttempts.set(key, attempt);
    const live = () => visit === mine && iconAttempts.get(key) === attempt;
    setIconResults((results) => ({ ...results, [key]: { busy: true } }));
    try {
      const outcome = await refreshMcpCatalogIcon(key, host);
      if (!live()) return;
      mutate((value) => value && value.key === gatewayKey(host) ? { ...value, servers: value.servers.map((item) => item.name === key ? { ...item, iconUrl: outcome.server.iconUrl } : item) } : value);
      setIconResults((results) => ({ ...results, [key]: iconRefreshOutcome(outcome, "This server needs sign-in; its own icon is captured the next time an agent connects.") }));
    } catch (cause) {
      // Any failed answer leaves the outcome uncertain: the browser deadline, the relay answer
      // `502 gateway_offline` after its own 30 second deadline, and a refusal that follows a commit all look alike.
      // The page reads the same catalog before another change, and keeps the catalog controls off during that read.
      if (attempt === iconAttempts.get(key) && visit === mine) setIconResults((results) => ({ ...results, [key]: { error: message(cause, "Failed to refresh MCP server icon.") } }));
      if (visit !== mine) return;
      setBusy(true);
      await settleList(() => visit === mine);
      if (visit === mine) setBusy(false);
    }
  };

  /** Runs one write for the gateway that is shown now. `uncertain` writes read the list again after an error. */
  async function run(action: (host: string | undefined, live: () => boolean) => Promise<void>, fallback: string, uncertain = true) {
    if (!choice.ready() || !canWrite() || listUnknown() || busy()) return;
    const host = gateway();
    const mine = visit;
    const live = () => visit === mine;
    setBusy(true);
    setError(undefined);
    let failed = false;
    try { await action(host, live); }
    catch (cause) { failed = true; if (live()) setError(message(cause, fallback)); }
    // The remote can apply a write before its answer fails, so the list settles before another write.
    if (failed && uncertain) await settleList(live);
    if (live()) setBusy(false);
  }

  const add = (draft: McpServerDraft) => {
    void run(async (host, live) => {
      await addMcpCatalogServer(draft, host);
      if (!live()) return;
      setAddOpen(false);
      await settleList(live);
    }, "Failed to add MCP server.");
  };
  const saveEdit = (server: McpCatalogServer, draft: McpServerDraft) => run(async (host, live) => {
    const saved = await updateMcpCatalogServer(server.name, { displayName: draft.displayName, description: draft.description }, host);
    if (!live()) return;
    mutate((value) => value && value.key === gatewayKey(host) ? { ...value, servers: value.servers.map((item) => (item.name === server.name ? { ...item, displayName: saved.displayName, description: saved.description } : item)) } : value);
    setEditing(undefined);
  }, "Failed to save MCP server.");
  const remove = (server: McpCatalogServer) => run(async (host, live) => {
    await removeMcpCatalogServer(server.name, host);
    if (!live()) return;
    mutate((value) => value && value.key === gatewayKey(host) ? { ...value, servers: value.servers.filter((item) => item.name !== server.name) } : value);
    setConfirming(undefined);
  }, "Failed to remove MCP server.");

  const writeOff = () => busy() || !canWrite() || listUnknown();
  const dialogOpen = () => (addOpen() || Boolean(editing())) && mcpOn() && !settings.visibility();
  const openAdd = () => { setError(undefined); setAddOpen(true); };
  const closeDialog = () => { setAddOpen(false); setEditing(undefined); setError(undefined); };
  const removeTarget = () => !listUnknown() && servers()?.find((server) => server.name === confirming());
  const serverLabel = (server: McpCatalogServer) => mcpDisplayName(server.name, server.displayName);

  return (
    <ExtensionSettings kind="mcp" settings={settings} actions={<Show when={mcpOn()}>
      <Button variant="primary" size="md" icon="plus" disabled={writeOff()} onClick={openAdd}>Add server</Button>
    </Show>}>
      <Show when={!settings.visibility()}>
        <Show when={mcpOff()}>
          <EmptyState title="Install the MCP extension first" icon="blocks" action={{
            label: "Open Extensions", icon: "blocks",
            href: gateway() !== undefined || requester().multiUser ? adminHref("extensions", gateway()) : "/settings/extensions",
          }}>
            Shared MCP servers need the MCP extension on {settings.where()}.
          </EmptyState>
        </Show>
        <Show when={!dialogOpen()}>
          <Show when={!removeTarget() && error()}>{(errorText) => <Notice>{errorText()}</Notice>}</Show>
          <Show when={listUnknown()} fallback={<Show when={choice.ready() && result.error}>
            <Notice onAction={() => void retryRead()} busy={busy()}>{message(result.error, "Failed to load MCP servers.")}</Notice>
          </Show>}>
            <Notice actionLabel="Read list" busy={busy()} onAction={() => void retryRead()}>{unknownServerList}</Notice>
          </Show>
        </Show>
        <Show when={!listUnknown() && servers()} fallback={
          <Show when={!listUnknown() && (choice.selection().state === "loading" || choice.ready() && result.loading)}>
            <Skeleton rows={2} label="Loading MCP servers" />
          </Show>
        }>
          {(list) => (
            <Show when={list().length} fallback={
              <EmptyState title="No MCP servers yet" icon="plug" action={{ label: "Add server", icon: "plus", onClick: openAdd, disabled: writeOff() }}>
                Add a server by its URL, like Linear or Notion. Every agent can then turn it on and connect its own account.
              </EmptyState>
            }>
              <ListGroupLabel count={list().length}>Shared servers</ListGroupLabel>
              <ListRows label="Shared servers" busy={result.loading}>
                <For each={list()}>{(server) => {
                  const feedback = () => iconResults()[server.name];
                  return <ListRow label={serverLabel(server)} name={serverLabel(server)} tile={<McpIcon src={server.iconUrl} plug />}
                    description={server.description} meta={<code class="mcps-url" title={server.url}>{server.url}</code>}
                    actions={<ActionMenu label={`Actions for ${serverLabel(server)}`} class="settings-row-menu-trigger"
                      trigger={<Icon name="ellipsis" aria-hidden="true" />} disabled={writeOff()} fitViewport separateDanger
                      items={[
                        { label: "Edit", icon: "pencil", onSelect: () => { setError(undefined); setEditing(server); } },
                        { label: feedback()?.busy ? "Refreshing…" : "Refresh icon", icon: "image", detail: "Fetch the server’s icon again",
                          disabled: feedback()?.busy, onSelect: () => void refreshIcon(server) },
                        { label: "Remove", icon: "trash-2", danger: true, onSelect: () => { setError(undefined); setConfirming(server.name); } },
                      ]} />}
                    extra={feedback()?.message ? <span class="mcps-sub" role="status">{feedback()?.message}</span>
                      : feedback()?.error ? <span class="top-error" role="alert">{feedback()?.error}</span> : undefined} />;
                }}</For>
              </ListRows>
            </Show>
          )}
        </Show>
        <Show when={dialogOpen()}>
          <McpServerDialog server={editing()} singleUser={settings.singleUser()} where={settings.where()} busy={busy()}
            disabled={writeOff()} error={error()} listUnknown={listUnknown()} recovery={() => void retryRead()}
            onClose={closeDialog} onSave={(draft) => {
              const server = editing();
              if (server) void saveEdit(server, draft);
              else add(draft);
            }} />
        </Show>
        <Show when={removeTarget()} keyed>
          {(server) => <ConfirmDialog sheet danger title={`Remove ${serverLabel(server)} for every agent?`}
            description={`It stops on every agent on ${settings.where()}, and their connections to it end.`}
            confirmLabel="Remove" error={error()} disabled={writeOff()} onCancel={() => { setConfirming(undefined); setError(undefined); }}
            onConfirm={() => remove(server)} />}
        </Show>
      </Show>
    </ExtensionSettings>
  );
}
