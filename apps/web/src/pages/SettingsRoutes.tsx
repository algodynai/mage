import { Navigate, useLocation, useParams } from "@solidjs/router";
import { Show, lazy, type Accessor, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import { SettingsSidebar } from "../components/SettingsSidebar";
import { isSuperadmin } from "../lib/roles";
import { providersPageAvailable, capabilities, capabilitiesFailed, capabilitiesReady, isExtensionEnabled } from "../lib/capabilities";
import { stripBase } from "../lib/path";
import { useRequester } from "../lib/requester";
import { useSectionGateways } from "../lib/section-gateway";
import { adminGatewayFromSearch, adminHref, adminPathFor, isPageOff, useAdminGateways } from "../lib/settings-nav";
import { useIsPhone } from "../lib/viewport";
const LazyLocalClis = lazy(async () => ({
  default: (await import("./LocalClis")).LocalClis,
}));

/** `/settings`: the whole list as the page on a phone, the first page on a desktop. */
export function SettingsIndexRoute() {
  const phone = useIsPhone();
  return <Show when={phone()} fallback={<Navigate href="/settings/general" />}>
    <div class="settings-list-page">
      <SettingsSidebar collapsed={() => false} isCurrentSection list />
    </div>
  </Show>;
}

/** A Configuration page always means this computer. A named gateway or a multi-user gateway is Administration. */
export function ConfigurationRoute(props: { page: string; component: Component }) {
  const location = useLocation();
  const params = useParams();
  const administration = () => capabilities.multiUser || adminGatewayFromSearch(location.search) !== undefined;
  const adminPage = () => props.page === "subagents" ? "agent-management" : props.page === "local-clis" ? "server-clis" : props.page;
  const target = () => `/settings/admin/${adminPage()}${params.tab ? `/${params.tab}` : ""}${location.search}`;
  // Only a good read of the capabilities says that the feature is off.
  const off = () => capabilitiesReady() && !capabilitiesFailed() && isPageOff(props.page, isExtensionEnabled);
  // A superadmin of this gateway has the Features page in Administration.
  const offTarget = () => !capabilities.multiUser ? "/settings/features" : isSuperadmin(capabilities.user?.role) ? "/settings/admin/features" : undefined;
  const turnedOff = () => off() && adminGatewayFromSearch(location.search) === undefined ? offTarget() : undefined;
  return <Show when={!turnedOff()} fallback={<Navigate href={turnedOff()!} />}>
    <Show when={!administration()} fallback={<Navigate href={target()} />}>
      <Dynamic component={props.component} />
    </Show>
  </Show>;
}

/**
 * An Administration page acts on one gateway. On this computer with no `?gateway`, it goes to the remembered or
 * first gateway you administer, or to General when there is none.
 */
export function AdministrationRoute(props: { page: string; component: Component }) {
  const location = useLocation();
  const params = useParams();
  const preferences = useSectionGateways();
  const gateways = useAdminGateways();
  const needsGateway = () => !capabilities.multiUser && adminGatewayFromSearch(location.search) === undefined;
  const target = () => {
    const names = gateways.names();
    const remembered = preferences.chosen("settings");
    const name = remembered !== undefined && names.includes(remembered) ? remembered : names[0];
    return name === undefined ? "/settings/general" : adminHref(params.tab ? `${props.page}/${params.tab}` : props.page, name);
  };
  return <Show when={!needsGateway()} fallback={<Show when={gateways.settled()}><Navigate href={target()} /></Show>}>
    <Dynamic component={props.component} />
  </Show>;
}

/** A tab URL is canonicalized only once its gateway and permissions have been read. */
export function useExtensionSettingsTab(known: Accessor<boolean>, allowed: Accessor<boolean>) {
  const location = useLocation();
  const params = useParams();
  const base = () => {
    const path = stripBase(location.pathname).replace(/\/$/, "");
    return params.tab ? path.slice(0, path.lastIndexOf("/")) : path;
  };
  return {
    visibility: () => allowed() && params.tab === "visibility",
    redirect: () => known() && !!params.tab && (params.tab !== "visibility" || !allowed()),
    href: (visibility: boolean) => `${base()}${visibility ? "/visibility" : ""}${location.search}`,
  };
}

/** Server CLIs exist only when the gateway's capabilities say so. Anything else goes to General without a request. */
export function ServerClisPage() {
  const location = useLocation();
  const gateway = () => capabilities.multiUser ? undefined : adminGatewayFromSearch(location.search);
  const requester = useRequester(gateway);
  return <Show when={requester().ready}>
    <Show when={requester().localClis} fallback={<Navigate href="/settings/general" />}>
      <LazyLocalClis scope="admin" gateway={gateway()} />
    </Show>
  </Show>;
}

/**
 * Providers exists only where the model access routes answer this viewer. A single-user gateway has it under
 * This computer, and a multi-user one in Administration, never for a linked gateway. Anything else goes to
 * General after a good read of the capabilities.
 */
export function ProvidersPage(props: { component: Component; administration?: boolean }) {
  const location = useLocation();
  const available = () => providersPageAvailable() && !new URLSearchParams(location.search).has("gateway")
    && (!props.administration || capabilities.multiUser);
  const unavailable = () => capabilitiesReady() && !capabilitiesFailed() && !available();
  // "Open Providers" links to the short URL on every gateway.
  const moved = () => available() && !props.administration && capabilities.multiUser;
  return <Show when={!unavailable()} fallback={<Navigate href="/settings/general" />}>
    <Show when={!moved()} fallback={<Navigate href="/settings/admin/providers" />}>
      <Show when={available()}><Dynamic component={props.component} /></Show>
    </Show>
  </Show>;
}

/** The first Administration page of the gateway that `?gateway` names. */
export function QuotaPage(props: { local: Component }) {
  const location = useLocation();
  const gateway = () => adminGatewayFromSearch(location.search);
  const requester = useRequester(gateway);
  return <Show when={gateway() !== undefined} fallback={<Dynamic component={props.local} />}>
    <Show when={requester().ready}>
      <Navigate href={adminPathFor(requester())} />
    </Show>
  </Show>;
}

const configurationPages = ["extensions", "mcp-servers", "skills", "quota"];

/** Old `/admin/<page>` links: this computer's own pages when single-user with no gateway, else Administration. */
export function LegacyAdminRoute() {
  const params = useParams();
  const location = useLocation();
  const page = () => params.page ?? "";
  const computer = () => !capabilities.multiUser && adminGatewayFromSearch(location.search) === undefined && configurationPages.includes(page());
  return <Navigate href={computer() ? `/settings/${page()}` : `/settings/admin/${page()}${location.search}`} />;
}

export function LegacyLocalClisRoute() {
  return <Navigate href={capabilities.multiUser ? "/settings/admin/server-clis" : "/settings/local-clis"} />;
}
