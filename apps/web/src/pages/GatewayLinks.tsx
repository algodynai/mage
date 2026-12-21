import { For, Match, Show, Switch, createResource, createSignal } from "solid-js";
import type { GatewayLinkStatus, GatewayLinkSummary } from "@mage/shared";
import { GatewayLinkApiError, describeGatewayLinkError, fetchGatewayLinks, revokeGatewayLink } from "../api/gateway-link";
import { ListRow, ListRows, SettingsPage } from "../components/settings";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { capabilities } from "../lib/capabilities";
import { formatShortDate } from "../lib/short-date";
import "./GatewayLinks.css";

const STATUS_LABEL: Record<GatewayLinkStatus, string> = {
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
  blocked: "Blocked: link again to use it",
  issuing: "Being issued",
};

const errorText = (cause: unknown): string =>
  cause instanceof GatewayLinkApiError ? cause.message : describeGatewayLinkError("request_failed");

const canRevoke = (status: GatewayLinkStatus) => status === "active" || status === "blocked" || status === "issuing";

const metaText = (link: GatewayLinkSummary) => {
  const linked = ` · Linked ${formatShortDate(link.createdAt)}`;
  const expires = link.expiresAt ? ` · Expires ${formatShortDate(link.expiresAt)}` : "";
  if (link.status === "blocked") {
    return <><span class="warn">Blocked: link again to use it</span>{linked}{expires}</>;
  }
  const start = link.status === "revoked"
    ? `Revoked${link.revokedAt ? ` ${formatShortDate(link.revokedAt)}` : ""}`
    : STATUS_LABEL[link.status];
  return <>{start}{linked}{expires}</>;
};

/** Devices that a user linked to this remote, with a revoke control for each link that can still work. */
export function GatewayLinks() {
  // A gateway with no multi-user sign-in has no links to read, so the source is off and no request goes out.
  const [links, { refetch }] = createResource(() => (capabilities.multiUser ? true : undefined), () => fetchGatewayLinks());
  const [confirming, setConfirming] = createSignal<GatewayLinkSummary>();
  const [pending, setPending] = createSignal<string>();
  const [error, setError] = createSignal<string>();

  const reread = async () => {
    try {
      await refetch();
    } catch { /* The resource error shows the failed read. */ }
  };

  const revoke = async (link: GatewayLinkSummary) => {
    setPending(link.id);
    setError("");
    try {
      await revokeGatewayLink(link.id);
      setConfirming(undefined);
      await reread();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(undefined);
    }
  };

  const cancelRevoke = () => {
    if (pending() !== undefined) return;
    setError("");
    setConfirming(undefined);
  };

  return (
    <SettingsPage account title="Linked devices"
      lead="Computers you linked to this gateway to use its agents from there. Revoke one to stop its key at once.">
      <Switch>
        <Match when={!capabilities.multiUser}>
          <Notice>Device links need a gateway with multi-user sign-in. This gateway has none.</Notice>
        </Match>
        <Match when={links.loading}>
          <Skeleton rows={2} label="Loading linked devices" />
        </Match>
        <Match when={links.error}>
          <Notice onAction={() => void reread()}>Couldn’t load your linked devices.</Notice>
        </Match>
        <Match when={links()}>
          {(rows) => (
            <Show when={rows().length > 0} fallback={
              <EmptyState icon="laptop" title="No linked devices">
                In the Mage app on your computer, open Settings › Linked gateways and link this gateway. It shows up here.
              </EmptyState>
            }>
              <ListRows>
                <For each={rows()}>
                  {(link) => (
                    <ListRow
                      label={link.deviceLabel}
                      icon="laptop"
                      name={link.deviceLabel}
                      meta={metaText(link)}
                      dimmed={link.status === "expired" || link.status === "revoked"}
                      actions={
                        <Show when={canRevoke(link.status)}>
                          <Button size="sm" classList={{ "gateway-links-revoke": true }} aria-label={`Revoke ${link.deviceLabel}`}
                            disabled={pending() !== undefined} onClick={() => { setError(""); setConfirming(link); }}>
                            Revoke
                          </Button>
                        </Show>
                      } />
                  )}
                </For>
              </ListRows>
            </Show>
          )}
        </Match>
      </Switch>
      <Show when={confirming()}>
        {(link) => (
          <ConfirmDialog sheet danger title={`Revoke ${link().deviceLabel}?`}
            description="Its key stops working now. Agents of this gateway become unavailable on that computer until you link it again from there."
            cancelLabel="Cancel" confirmLabel="Revoke" loadingLabel="Revoking…"
            error={error()} disabled={pending() !== undefined}
            onCancel={cancelRevoke} onConfirm={() => revoke(link())} />
        )}
      </Show>
    </SettingsPage>
  );
}
