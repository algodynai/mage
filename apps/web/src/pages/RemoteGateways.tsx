import { For, Match, Show, Switch, createEffect, createSignal, createUniqueId, onCleanup } from "solid-js";
import {
  disconnectLink,
  openConsentPage,
  type LinkConnectionState,
  type LinkKeyState,
  type LinkRow,
} from "../api/relay-link";
import { ListRow, ListRows, SettingsPage } from "../components/settings";
import { GatewayLinkBody, GatewayLinkResult } from "../components/GatewayLinkFlow";
import { ActionMenu, type ActionMenuItem } from "../components/ui/ActionMenu";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { Icon } from "../components/ui/Icon";
import { Modal } from "../components/ui/Modal";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { StatusWord } from "../components/ui/StatusWord";
import { createCachedRead } from "../lib/cached-read";
import { capabilities } from "../lib/capabilities";
import { linkedGatewaysQuery } from "../lib/page-reads";
import { createGatewayLinkFlow, hostOf, relayLinkErrorText } from "../lib/gateway-link-flow";
import { formatShortDate } from "../lib/short-date";
import "./RemoteGateways.css";

/** Wait between two reads of the link rows after a link, and the most reads in one cycle. */
const REFRESH_MS = 2000;
const REFRESH_TRIES = 30;

const CONNECTION_LABEL: Record<LinkConnectionState, string> = {
  connected: "Device connected",
  connecting: "Device connecting…",
  replaced: "Device link replaced by another device of the same account",
  unauthorized: "Device link refused by the remote",
  offline: "Device not connected",
};

type StatusWordView = { label: string; tone: "ok" | "warn" | "mute"; icon: "circle-check" | "loader" | "wifi-off"; title: string };

const connectionWord = (row: LinkRow, watched: boolean): StatusWordView => {
  if (row.connection === "connected") return { label: "Connected", tone: "ok", icon: "circle-check", title: CONNECTION_LABEL.connected };
  if (row.connection === "connecting" || (row.connection === "offline" && watched)) {
    return { label: "Connecting…", tone: "mute", icon: "loader", title: CONNECTION_LABEL.connecting };
  }
  if (row.connection === "unauthorized") return { label: "Not authorized", tone: "warn", icon: "wifi-off", title: CONNECTION_LABEL.unauthorized };
  if (row.connection === "replaced") return { label: "Replaced", tone: "warn", icon: "wifi-off", title: CONNECTION_LABEL.replaced };
  return { label: "Offline", tone: "mute", icon: "wifi-off", title: CONNECTION_LABEL.offline };
};

const ownerPageOf = (remote: string): string | undefined => {
  try {
    return `${new URL(remote).origin}/account/gateway-links`;
  } catch {
    return undefined;
  }
};

const keyMeta = (row: LinkRow) => {
  const device = () => row.deviceLabel ? ` · This computer is “${row.deviceLabel}”` : "";
  switch (row.keyState as LinkKeyState) {
    case "active":
      return <>Key active<Show when={row.expiresAt}> · Expires {formatShortDate(row.expiresAt)}</Show>{device()}</>;
    case "expired":
      return <span class="warn">{row.expiresAt ? `Key expired ${formatShortDate(row.expiresAt)}.` : "Key expired."} Its agents are unavailable here until you link again.</span>;
    case "rejected":
      return <span class="warn">The gateway refused the key. Its agents are unavailable here until you link again.</span>;
    case "none":
      return <>No key (open gateway){device()}</>;
    case "unknown":
      return <>Key state unknown (linked with a copied token){device()}</>;
  }
};

/** The saved remote gateways of this computer, and the dialog to link, link again, and disconnect. */
export function RemoteGateways() {
  // One metadata read at a time: the first page read and a later refetch share the read that is pending.
  const { key, read } = linkedGatewaysQuery();
  let metadataRead: Promise<LinkRow[]> | undefined;
  const readMetadata = () => (metadataRead ??= read().finally(() => { metadataRead = undefined; }));
  const rows = createCachedRead(() => ({ key, read: readMetadata }));
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const [dialogMode, setDialogMode] = createSignal<"form" | "waiting">("form");
  const [cancelling, setCancelling] = createSignal(false);
  const [notice, setNotice] = createSignal<string>();
  const [error, setError] = createSignal<string>();
  const formId = createUniqueId();
  let addressInput: HTMLInputElement | undefined;
  /** A disconnect that the remote did not confirm. The row then offers the local-only removal. */
  const [failedDisconnect, setFailedDisconnect] = createSignal<string>();

  // The device socket opens after the link is saved, on the next scan of the device manager. So the row reads
  // `offline` or `connecting` for a few seconds after a link. A refresh cycle reads the rows again until the
  // watched rows settle. Only a new link, a page load with a `connecting` row, or a disconnect (which ends the cycle)
  // changes the cycle.
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshCycle = 0;
  // The rows of the running cycle. Such a row that reads `offline` shows "Connecting…", not a failure.
  const [watching, setWatching] = createSignal<string[]>([]);
  let unmounted = false;
  const stopRefresh = () => {
    refreshCycle += 1;
    clearTimeout(refreshTimer);
    setWatching([]);
  };
  onCleanup(() => { unmounted = true; stopRefresh(); });
  // One read at a time: the timer and the link paths share the read that is pending.
  let pendingRead: Promise<void> | undefined;
  const readRows = (): Promise<void> => {
    if (unmounted) return Promise.resolve();
    pendingRead ??= (async () => {
      await rows.refetch();
      pendingRead = undefined;
    })();
    return pendingRead;
  };
  const startRefresh = (names: string[]) => {
    stopRefresh();
    if (unmounted || names.length === 0) return;
    const cycle = refreshCycle;
    setWatching(names);
    let tries = 0;
    const settled = (list: LinkRow[]) =>
      names.every((watched) => {
        const row = list.find((item) => item.name === watched);
        return row !== undefined && row.connection !== "offline" && row.connection !== "connecting";
      });
    const next = () => {
      refreshTimer = setTimeout(async () => {
        if (unmounted || cycle !== refreshCycle) return;
        await readRows();
        if (unmounted || cycle !== refreshCycle) return;
        tries += 1;
        const list = rows.error() ? undefined : rows.data();
        if ((list && settled(list)) || tries >= REFRESH_TRIES) {
          setWatching([]);
          return;
        }
        next();
      }, REFRESH_MS);
    };
    next();
  };
  // On page load, a row that is `connecting` starts a cycle.
  let loadChecked = false;
  createEffect(() => {
    const list = rows.loading() || rows.error() ? undefined : rows.data();
    if (!list || loadChecked) return;
    loadChecked = true;
    startRefresh(list.filter((row) => row.connection === "connecting").map((row) => row.name));
  });

  const flow = createGatewayLinkFlow({
    onFinish: () => setDialogOpen(false),
    onTerminal: async (view) => {
      await readRows();
      if (view.status === "linked" && view.name) startRefresh([view.name]);
    },
    onImmediateLinked: async (name) => {
      await readRows();
      startRefresh([name]);
    },
  });

  const relayAvailable = () => capabilities.relayLink?.available === true;
  const waiting = () => flow.pending() !== undefined || dialogMode() === "waiting";

  const openLinkDialog = (mode: "form" | "waiting") => {
    if (mode === "form") flow.resetForm();
    setDialogMode(mode);
    setDialogOpen(true);
  };

  const requestClose = () => {
    if (flow.busy() || flow.leaving() || cancelling()) return;
    if (flow.pending()) {
      setCancelling(true);
      void flow.cancel().finally(() => setCancelling(false));
      return;
    }
    flow.resetForm();
    setDialogOpen(false);
  };

  const linkAgain = (row: LinkRow) => {
    openLinkDialog("waiting");
    void flow.begin(row.remote, row.name);
  };

  const disconnect = async (row: LinkRow, localOnly: boolean) => {
    setError(undefined);
    setNotice(undefined);
    try {
      stopRefresh();
      await disconnectLink(row.name, localOnly);
      setFailedDisconnect(undefined);
      setNotice(localOnly ? `Removed ${row.name} from this computer. The remote key stays valid until it is revoked or it expires.` : `Disconnected ${row.name}.`);
      rows.mutate((list) => list?.filter((item) => item.name !== row.name));
      // A pending snapshot can predate this disconnect, even if it arrives later.
      if (metadataRead) await metadataRead.catch(() => undefined);
      if (!unmounted) await rows.refetch();
    } catch (cause) {
      setError(relayLinkErrorText(cause));
      if (row.kind === "browser" && !localOnly) setFailedDisconnect(row.name);
    }
  };

  const menuItems = (row: LinkRow): ActionMenuItem[] => {
    const items: ActionMenuItem[] = [];
    const canRelink = row.kind === "browser" && relayAvailable();
    const onRow = row.keyState === "expired" || row.keyState === "rejected";
    if (canRelink && !onRow) {
      items.push({
        label: "Link again",
        icon: "rotate-cw",
        disabled: flow.busy() || flow.pending() !== undefined,
        onSelect: () => linkAgain(row),
      });
    }
    items.push({ label: `Open ${row.name}`, icon: "external-link", onSelect: () => openConsentPage(row.remote) });
    if (row.kind === "browser") {
      const ownerPage = ownerPageOf(row.remote);
      if (ownerPage) items.push({ label: "Its linked devices page", icon: "laptop", onSelect: () => openConsentPage(ownerPage) });
    }
    items.push({ label: "Disconnect", icon: "unlink", danger: true, onSelect: () => void disconnect(row, false) });
    return items;
  };

  return (
    <SettingsPage account title="Linked gateways"
      lead="Use the agents of another Mage gateway here. You sign in on that gateway, and this computer keeps a key for it."
      actions={
        <Show when={relayAvailable()}>
          <Button size="md" variant="primary" icon="plus" onClick={() => openLinkDialog("form")}>Link gateway</Button>
        </Show>
      }>
      <Show when={!relayAvailable()}>
        <Notice role="alert" tone="warning">Linking a new gateway needs this gateway to listen on 127.0.0.1 with linked gateways turned on. Saved links keep working.</Notice>
      </Show>

      <Show when={flow.result()}>{(view) => <GatewayLinkResult view={view()} />}</Show>
      <Show when={!dialogOpen() && flow.notice()}>{(text) => <Notice role="status" tone="neutral" icon="info">{text()}</Notice>}</Show>
      <Show when={notice()}>{(text) => <Notice role="status" tone="neutral" icon="info">{text()}</Notice>}</Show>
      <Show when={!dialogOpen() && flow.error()}>{(text) => <Notice>{text()}</Notice>}</Show>
      <Show when={error()}>{(text) => <Notice>{text()}</Notice>}</Show>

      <Show when={rows.error() && (rows.data() || !rows.loading())}>
        <Notice onAction={() => void readRows()}>{relayLinkErrorText(rows.error())}</Notice>
      </Show>
      <Switch>
        <Match when={rows.loading() && !rows.data()}>
          <Skeleton rows={1} label="Loading linked gateways" />
        </Match>
        <Match when={rows.data()}>
          {(list) => (
            <Show when={list().length > 0} fallback={
              <EmptyState icon="server" title="No linked gateway"
                action={relayAvailable() ? { label: "Link gateway", icon: "plus", onClick: () => openLinkDialog("form") } : undefined}>
                Link your team’s gateway to chat with its agents from this computer. You need its address, like <q>https://mage.example.com</q>.
              </EmptyState>
            }>
              <ListRows>
                <For each={list()}>
                  {(row) => {
                    const status = () => connectionWord(row, watching().includes(row.name));
                    const host = () => hostOf(row.remote) ?? row.remote;
                    const account = () => row.account ? ` · Signed in as ${row.account}` : "";
                    const canRelink = () => row.kind === "browser" && relayAvailable();
                    const linkAgainOnRow = () => canRelink() && (row.keyState === "expired" || row.keyState === "rejected");
                    return <ListRow
                      label={row.name}
                      icon="server"
                      name={row.name}
                      nameAside={<StatusWord tone={status().tone} icon={status().icon} title={status().title}>{status().label}</StatusWord>}
                      description={`${host()}${account()}`}
                      meta={keyMeta(row)}
                      actions={<>
                        <Show when={linkAgainOnRow()}>
                          <Button size="sm" variant="primary" disabled={flow.busy() || flow.pending() !== undefined} onClick={() => linkAgain(row)}>Link again</Button>
                        </Show>
                        <Show when={failedDisconnect() === row.name}>
                          <Button size="sm" aria-label={`Remove ${row.name} from this computer only`} onClick={() => void disconnect(row, true)}>Remove locally</Button>
                        </Show>
                        <ActionMenu label={`More actions for ${row.name}`} class="settings-row-menu-trigger" separateDanger fitViewport
                          trigger={<Icon name="ellipsis" aria-hidden="true" />} items={menuItems(row)} />
                      </>}
                      extra={<Show when={failedDisconnect() === row.name}>
                        <p class="gateway-remove-warning">The remote key remains valid until revocation or expiry.</p>
                      </Show>} />;
                  }}
                </For>
              </ListRows>
            </Show>
          )}
        </Match>
      </Switch>

      <Show when={dialogOpen()}>
        <Modal sheet closeButton title="Link a gateway" onClose={requestClose}
          dismissible={!flow.busy() && !flow.leaving() && !cancelling()}
          initialFocus={() => addressInput}
          error={flow.error()}
          footer={waiting()
            ? <Button size="md" disabled={flow.busy() || flow.leaving() || cancelling()} onClick={requestClose}>Cancel</Button>
            : <>
              <Button size="md" disabled={flow.busy() || flow.leaving()} onClick={requestClose}>Cancel</Button>
              <Button size="md" variant="primary" type="submit" form={formId} disabled={flow.submitDisabled()}>Continue in browser</Button>
            </>}>
          <Show when={flow.notice()}>{(text) => <Notice role="status" tone="neutral" icon="info">{text()}</Notice>}</Show>
          <GatewayLinkBody flow={flow} waiting={waiting()} variant="dialog" onCancel={requestClose} formId={formId}
            addressInput={(input) => { addressInput = input; }} />
        </Modal>
      </Show>
    </SettingsPage>
  );
}
