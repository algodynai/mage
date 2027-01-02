import { batch, createMemo, createResource, useContext, type Accessor } from "solid-js";
import { createStore } from "solid-js/store";
import { dropCached, peekCached, putCached } from "../api/cache";
import { useLocalProfile } from "../api/local-profile";
import { gatewayLinksRevision } from "../api/relay-link";
import type { CapabilitiesResponse } from "../api/types";
import { PageNavigationContext } from "../api/core";
import { useSession } from "../auth/client";
import { capabilities, capabilitiesFailed, capabilitiesReady, loadCapabilities } from "./capabilities";
import { fetchGatewayCapabilities, gatewayKey, type GatewayName } from "../api/gateway";
import { hasStaffRole, isSuperadmin, type SessionRole } from "./roles";
import { retryGatewayDiscovery } from "./gateway-choice";

/**
 * Who asks, from the point of view of the gateway that serves the page.
 * A local page uses the local session and capabilities. A remote page uses
 * the capabilities of the remote and the identity of the linked bearer owner.
 * A read that failed, local or remote, is `unknown`, and it grants no rights.
 */
export type Requester = {
  gateway: GatewayName;
  ready: boolean;
  unknown: boolean;
  multiUser: boolean;
  /** The gateway's server may show its CLIs to this account (`capabilities.localClis`). */
  localClis: boolean;
  /** This viewer has Settings > Providers on the gateway of the page (`capabilities.modelAccess`). */
  modelAccess?: boolean;
  /** A superadmin of a gateway that has the update routes (`capabilities.gatewayUpdate`). */
  gatewayUpdate?: boolean;
  enableCronMonitoring: boolean;
  user?: { id: string; name?: string | null; email?: string | null; image?: string | null; role?: SessionRole };
  isExtensionEnabled: (id: string) => boolean;
  /** Reads the capabilities of the gateway again. */
  retry: () => void;
  isStaff: boolean;
  isSuperadmin: boolean;
};

/** The gateway answered, and Agent Conversations is off there. A slow or failed read hides nothing. */
export function agentConversationsOff(requester: Pick<Requester, "ready" | "unknown" | "isExtensionEnabled">): boolean {
  return requester.ready && !requester.unknown && !requester.isExtensionEnabled("agentConversations");
}

/** Only a successful capability read can establish single-user mode. */
export function isSingleUser(requester: Pick<Requester, "ready" | "unknown" | "multiUser">): boolean {
  return requester.ready && !requester.unknown && !requester.multiUser;
}

// Retrying a gateway also refreshes other visible requesters, such as the sidebar.
const [remoteAttempts, setRemoteAttempts] = createStore<Record<string, number | undefined>>({});

/** A link that was replaced can have another owner, so it starts without known rights. */
const knownCapabilities = (name: string) => gatewayKey(name, "capabilities", String(gatewayLinksRevision()));

export function useRequester(gateway: Accessor<GatewayName>, linkRevision: Accessor<number> = () => 0): Accessor<Requester> {
  const session = useSession();
  const insideAppFrame = useContext(PageNavigationContext) !== undefined;
  const [remote] = createResource(
    () => {
      const name = gateway();
      return name === undefined ? null : { name, attempt: remoteAttempts[gatewayKey(name)], revision: linkRevision() };
    },
    async ({ name, revision }) => {
      const key = knownCapabilities(name);
      const caps = await fetchGatewayCapabilities(name, AbortSignal.timeout(10_000)).catch(() => undefined);
      if (caps) putCached(key, caps);
      else dropCached(key);
      return { gateway: name, revision, caps };
    }
  );
  return createMemo<Requester>(() => {
    const name = gateway();
    if (name === undefined) {
      // A single-user app page has no auth service to wait for.
      const localSession = insideAppFrame && !capabilities.multiUser ? undefined : session();
      const user = localSession?.data?.user as Requester["user"];
      const role = (user as { role?: SessionRole } | undefined)?.role;
      return {
        gateway: undefined,
        ready: !localSession?.isPending && capabilitiesReady(),
        unknown: capabilitiesFailed(),
        multiUser: capabilities.multiUser,
        localClis: capabilities.localClis === true,
        modelAccess: capabilities.modelAccess === true,
        gatewayUpdate: false,
        enableCronMonitoring: capabilities.enableCronMonitoring === true,
        user,
        isExtensionEnabled: (id) => capabilities.extensions[id] === true,
        retry: () => void loadCapabilities().catch(() => undefined),
        isStaff: hasStaffRole(role),
        isSuperadmin: isSuperadmin(role),
      };
    }
    const result = remote.state === "ready" || remote.state === "refreshing" ? remote.latest : undefined;
    // A replacement may keep the name and change the bearer owner.
    const answered = result?.gateway === name && result.revision === linkRevision();
    // Until the answer of this page, the last known rights shape the page. The gateway checks each request itself.
    const caps = answered ? result.caps : peekCached<CapabilitiesResponse>(knownCapabilities(name));
    const loaded = answered || caps !== undefined;
    const role = caps?.user?.role;
    return {
      gateway: name,
      ready: loaded,
      unknown: loaded && !caps,
      multiUser: caps?.multiUser === true,
      localClis: caps?.localClis === true,
      // A signed-in device of this computer does not reach the logins of a linked gateway.
      modelAccess: caps?.modelAccess === true && capabilities.remoteAccess !== "device",
      gatewayUpdate: caps?.gatewayUpdate === true,
      enableCronMonitoring: caps?.enableCronMonitoring === true,
      user: caps?.user,
      isExtensionEnabled: (id) => caps?.extensions?.[id] === true,
      retry: () => batch(() => {
        setRemoteAttempts(gatewayKey(name), (old) => (old ?? 0) + 1);
        retryGatewayDiscovery();
      }),
      isStaff: hasStaffRole(role),
      isSuperadmin: isSuperadmin(role),
    };
  });
}

/** The photo of the viewer, for the person with this name. A single-user gateway takes it from the local profile. */
export function useViewerImage() {
  const viewer = useRequester(() => undefined);
  const profile = useLocalProfile();
  return (name: string | undefined) => {
    if (isSingleUser(viewer())) {
      const local = profile();
      return (local?.name ?? undefined) === name ? local?.photoUrl ?? local?.gravatarUrl ?? undefined : undefined;
    }
    return viewer().user?.name === name ? viewer().user?.image ?? undefined : undefined;
  };
}
