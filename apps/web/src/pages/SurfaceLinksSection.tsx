import { createEffect, For, Show, type Accessor } from "solid-js";
import { fetchSurfaceLinks, isSurfaceLinkUnavailable, unlinkSurfaceAccount, type SurfaceLink } from "../api/connections";
import type { GatewayName } from "../api/gateway";
import mattermostLogo from "../assets/surfaces/mattermost.svg";
import threaditLogo from "../assets/surfaces/threadit.svg";
import { ListRow, ListRows } from "../components/settings";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { shortDate } from "../lib/short-date";
import { createOwnerRows, type PairingGroup } from "./owner-rows";

const surfaces = {
  threadit: { name: "Threadit", logo: threaditLogo },
  mattermost: { name: "Mattermost", logo: mattermostLogo },
} satisfies Record<SurfaceLink["surface"], { name: string; logo: string }>;

/**
 * The Threadit and Mattermost section of the Pairings page. It lists the accounts that the owner linked with `!pair`.
 * It works on one gateway. It hides itself when the gateway cannot hold these links, and tells the page with
 * `onAvailable(false)`. After an uncertain remote unlink, no control works until a read of the same gateway works.
 */
export function SurfaceLinksSection(props: {
  gateway?: GatewayName;
  ownerId: Accessor<string | undefined>;
  onAvailable: (available: boolean) => void;
  onRows?: (count: number | undefined) => void;
  group?: PairingGroup;
}) {
  const gateway = props.gateway;
  const { rows: links, removeError, pending, locked, unavailable, unknown, loading, retry, remove } = createOwnerRows<SurfaceLink>({
    gateway,
    name: "surface-links",
    ownerId: props.ownerId,
    uncertainRemove: gateway !== undefined,
    list: () => fetchSurfaceLinks(gateway),
    remove: (link) => unlinkSurfaceAccount(link.id, gateway),
    // A local gateway always holds these links, so only a remote one can be unavailable.
    isUnavailable: (cause) => gateway !== undefined && isSurfaceLinkUnavailable(cause),
    onAvailable: (available) => { if (gateway !== undefined) props.onAvailable(available); },
    onRows: props.onRows,
    loadFailure: "Failed to load linked accounts",
    removeFailure: "Failed to unlink account",
    group: props.group,
    // The local section shows only once it has links, so a failed read there says nothing.
    reportLoadFailure: gateway !== undefined,
  });

  const visible = () => gateway === undefined ? links().length > 0 : !unavailable();
  if (gateway === undefined) createEffect(() => props.onAvailable(visible()));

  return (
    <Show when={visible()}>
      <section class="pairing-section" aria-label="Threadit and Mattermost accounts">
        <Show when={removeError()}>{(message) => <Notice>{message()}</Notice>}</Show>
        <Show when={unknown() && !loading()}><Notice onAction={() => void retry()}>The list could not be read after the error.</Notice></Show>
        <ListRows>
          <For each={links()}>{(link) => <ListRow logo={surfaces[link.surface].logo} name={surfaces[link.surface].name} version={`@${link.username}`}
            meta={`${link.scope} · Linked ${shortDate(link.linkedAt)}`}
            actions={<Button size="sm" disabled={locked()} onClick={() => void remove(link, link.id)}>
              {pending() === link.id ? "Removing…" : gateway === undefined ? "Unlink" : "Unpair"}
            </Button>} />}</For>
        </ListRows>
      </section>
    </Show>
  );
}
