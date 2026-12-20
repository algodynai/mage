import { createSignal, For, Show } from "solid-js";
import { useSession } from "../auth/client";
import { SlackPairingsSection } from "./SlackPairingsSection";
import { SurfaceLinksSection } from "./SurfaceLinksSection";
import { createPairingGroup } from "./owner-rows";
import { gatewayLinksRevision } from "../api/relay-link";
import { ListGroupLabel, SettingsPage } from "../components/settings";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import { retryGatewayDiscovery, useGatewayDirectory } from "../lib/gateway-choice";
import { useRequester } from "../lib/requester";
import type { GatewayName } from "../api/gateway";

/**
 * Pairings of your account. Direct multi-user: one list on this gateway. On a single-user computer (this computer holds
 * no pairings): one group per linked gateway, whatever your role there. Each group is its own `PairingsView`, with its
 * own owner, errors and Retry, so one failing gateway never hides the others.
 */
export function AccountConnections() {
  const directory = useGatewayDirectory(() => !capabilities.multiUser, gatewayLinksRevision);
  const names = () => { const list = directory(); return list?.state === "ready" ? list.names : []; };
  return (
    <SettingsPage account title="Pairings"
      lead={`Chat accounts linked to your ${configuredPlatformName()} account, so agents know it’s you when you write in Slack or Mattermost.`}>
      <Show when={!capabilities.multiUser} fallback={<PairingsView />}>
        <Show when={directory()} fallback={<p class="settings-note" role="status">Loading linked gateways…</p>}>
          {(result) => <Show when={result().state !== "failed"} fallback={
            <Notice onAction={retryGatewayDiscovery}>Could not read the linked gateways.</Notice>
          }>
            <For each={names()} fallback={<PairingsView />}>{(name) =>
              <section class="settings-group" aria-label={name}>
                <ListGroupLabel icon="server">{name}</ListGroupLabel>
                <PairingsView gateway={name} />
              </section>
            }</For>
          </Show>}
        </Show>
      </Show>
    </SettingsPage>
  );
}

/** The channel sections of the page, in order. A new channel adds its own section component here. */
const PAIRING_SECTIONS = [SlackPairingsSection, SurfaceLinksSection];

function PairingsView(props: { gateway?: GatewayName }) {
  // One view is one visit: the gateway is fixed for its life. On Local the owner is the signed-in user. On a linked
  // gateway the owner is the account of the linked bearer, which the remote capabilities name.
  const gateway = props.gateway;
  const session = useSession();
  const requester = useRequester(() => gateway, gatewayLinksRevision);
  const ownerId = () => (gateway === undefined ? session().data?.user?.id : requester().user?.id);
  // The sections report into one group: a removal in any of them locks all, and one Retry reads the lists that failed.
  const group = createPairingGroup();
  // Sections that said "not available". When all of them said it, the page has nothing to list.
  const [hidden, setHidden] = createSignal<number[]>([]);
  const markAvailable = (index: number, available: boolean) =>
    setHidden((current) => (available ? current.filter((item) => item !== index) : current.includes(index) ? current : [...current, index]));
  const allHidden = () => hidden().length === PAIRING_SECTIONS.length;
  // Row counts per section, `undefined` until that section has read its list.
  const [counts, setCounts] = createSignal<(number | undefined)[]>([]);
  const markRows = (index: number, count: number | undefined) =>
    setCounts((current) => Object.assign([], current, { [index]: count }));
  // Every section that shows has read its list and holds nothing.
  const allEmpty = () => PAIRING_SECTIONS.every((_, index) => hidden().includes(index) || counts()[index] === 0);
  // A gateway with no multi-user sign-in has no account that could hold a pairing. That is a fact, not a failure.
  const noSignIn = () => {
    if (ownerId()) return false;
    if (gateway === undefined) return !session().isPending && !requester().multiUser;
    return requester().ready && !requester().unknown;
  };
  const remoteFailure = () => gateway !== undefined && requester().ready && requester().unknown;

  return (
    <>
      <Show when={remoteFailure()}><Notice onAction={() => requester().retry()}>Could not read the account of the remote gateway.</Notice></Show>
      <Show when={noSignIn()}>
        <div role="status">
          <EmptyState icon="users-round" title="No pairings on this gateway">
            {gateway === undefined ? "This computer" : "This gateway"} has no multi-user sign-in.
          </EmptyState>
        </div>
      </Show>
      <Show when={gateway === undefined && !ownerId() && !noSignIn() && !session().isPending}><p class="settings-note" role="status">Sign in to manage pairings.</p></Show>
      <Show when={ownerId()}>
        <Show when={group.loadFailure()}>{(retry) =>
          <Notice onAction={retry()}>Couldn’t load your pairings from {gateway ?? "this gateway"}.</Notice>
        }</Show>
        <Show when={group.reading()}><Skeleton rows={3} /></Show>
        <Show when={allHidden() || allEmpty()}>
          <div role="status">
            <EmptyState icon="handshake" title="No paired accounts">
              Send <code>!pair</code> to any agent in Slack or Mattermost, then follow its link to sign in here.
            </EmptyState>
          </div>
        </Show>
        <For each={PAIRING_SECTIONS}>{(Section, index) => (
          <Section gateway={gateway} ownerId={ownerId} group={group} onAvailable={(available) => markAvailable(index(), available)}
            onRows={(count) => markRows(index(), count)} />
        )}</For>
      </Show>
    </>
  );
}
