import { For, Show, type Accessor } from "solid-js";
import { fetchSlackPairings, isSlackPairingUnavailable, unpairSlackAccount, type SlackPairing } from "../api/connections";
import type { GatewayName } from "../api/gateway";
import slackLogo from "../assets/surfaces/slack.svg";
import { ListRow, ListRows } from "../components/settings";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { shortDate } from "../lib/short-date";
import { createOwnerRows, type PairingGroup } from "./owner-rows";

/**
 * The Slack section of the Pairings page. It lists the Slack accounts that the owner linked, on one gateway.
 * It hides itself when the gateway cannot hold Slack pairings, and tells the page with `onAvailable(false)`.
 * The component mounts for one gateway. A change of owner starts a new list read.
 */
export function SlackPairingsSection(props: {
  gateway?: GatewayName;
  ownerId: Accessor<string | undefined>;
  onAvailable: (available: boolean) => void;
  onRows?: (count: number | undefined) => void;
  group?: PairingGroup;
}) {
  const gateway = props.gateway;
  const { rows: pairings, removeError, pending, locked, unavailable, unknown, loading, retry, remove } = createOwnerRows<SlackPairing>({
    gateway,
    name: "slack-pairings",
    ownerId: props.ownerId,
    uncertainRemove: gateway !== undefined,
    list: () => fetchSlackPairings(gateway),
    remove: (pairing) => unpairSlackAccount(pairing, gateway),
    isUnavailable: isSlackPairingUnavailable,
    onAvailable: props.onAvailable,
    onRows: props.onRows,
    loadFailure: "Failed to load Slack pairings",
    removeFailure: "Failed to remove Slack pairing",
    group: props.group,
  });

  return (
    <Show when={!unavailable()}>
      <section class="pairing-section" aria-label="Slack pairings">
        <Show when={removeError()}>{(message) => <Notice>{message()}</Notice>}</Show>
        <Show when={unknown() && !loading()}><Notice onAction={() => void retry()}>The list could not be read after the error.</Notice></Show>
        <ListRows>
          <For each={pairings()}>{(pairing) => {
            const key = `${pairing.workspaceId}:${pairing.slackUserId}`;
            return <ListRow logo={slackLogo} name="Slack" version={pairing.slackUserId}
              meta={`Workspace ${pairing.workspaceId} · Paired ${shortDate(pairing.pairedAt)}`}
              actions={<Button size="sm" disabled={locked()} onClick={() => void remove(pairing, key)}>
                {pending() === key ? "Removing…" : "Unpair"}
              </Button>} />;
          }}</For>
        </ListRows>
      </section>
    </Show>
  );
}
