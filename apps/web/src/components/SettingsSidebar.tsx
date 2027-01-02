import { Icon, type IconName } from "./ui/Icon";
import { useLocation, useNavigate } from "@solidjs/router";
import { For, Show } from "solid-js";
import type { GatewayName } from "../api/gateway";
import { useAccountTeams } from "../lib/account-teams";
import { capabilities, isExtensionEnabled, providersPageAvailable } from "../lib/capabilities";
import { hasUpdateDot, isGatewayRestarting } from "../lib/gateway-update";
import { isDesktopWindow } from "../lib/desktop-window";
import { useSectionGateways } from "../lib/section-gateway";
import {
  adminGatewayFromSearch, adminHref, adminItems, adminPathFor, adminRole, configurationItems, settingsRoute,
  isPageOff, useAdminGateways, type SettingsScope,
} from "../lib/settings-nav";
import { GatewayPicker } from "./GatewayPicker";
import type { SectionSidebarProps } from "./SectionSidebars";
import { SidebarGroup, SidebarHeader, SidebarItem, SidebarNav } from "./SidebarLayout";
import "./SettingsSidebar.css";

const path = (page: string) => `/settings/${page}`;

/**
 * The one Settings sidebar: Account, This computer and Administration (a gateway you administer).
 * As the phone Settings list (`list`), each row ends with a chevron.
 */
export function SettingsSidebar(props: SectionSidebarProps & { list?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const preferences = useSectionGateways();
  const yourTeams = useAccountTeams();
  yourTeams.observe();
  const gateways = useAdminGateways();
  const active = () => props.pendingLocation?.() ?? location;
  const route = () => props.isCurrentSection ? settingsRoute(active().pathname) : undefined;
  const requestedGateway = () => !capabilities.multiUser && route()?.scope === "admin"
    ? adminGatewayFromSearch(active().search)
    : undefined;

  // Direct multi-user: the gateway is this server. Desktop: the one the URL names on an Administration page,
  // else the remembered one, else the first administrable one.
  const gateway = (): GatewayName => {
    if (capabilities.multiUser) return undefined;
    const names = gateways.names();
    const named = requestedGateway();
    if (named !== undefined && names.includes(named)) return named;
    const remembered = preferences.chosen("settings");
    return remembered !== undefined && names.includes(remembered) ? remembered : names[0];
  };
  const requester = () => gateways.requesterFor(gateway());
  const administration = () => capabilities.multiUser || gateway() !== undefined ? adminItems(requester()) : [];
  const current = (scope: SettingsScope, page: string) => route()?.scope === scope && route()?.page === page
    && (scope !== "admin" || requestedGateway() === gateway());
  const options = () => gateways.names().map((name) => ({ name, role: adminRole(gateways.requesterFor(name)), update: hasUpdateDot(name) }));
  const updateDot = (page: string) => page === "updates" && hasUpdateDot(gateway()!) ? "Update available" : undefined;
  const itemOff = (page: string) => page !== "updates" && gateway() !== undefined && isGatewayRestarting(gateway()!);

  function choose(name: string) {
    const target = gateways.requesterFor(name);
    if (!target || !adminRole(target)) return;
    preferences.remember("settings", name);
    // Account and This computer pages never move: only an Administration page follows the choice.
    if (route()?.scope !== "admin" || requestedGateway() === name) return;
    navigate(adminPathFor(target, route()?.page));
    props.onSelect?.();
  }

  // A feature that is off has no menu item.
  // Providers also needs the desktop setup routes, which answer only on this computer.
  const computerItems = () => configurationItems.filter((item) => !isPageOff(item.page, isExtensionEnabled)
    && (item.page !== "providers" || providersPageAvailable()));
  const trailing = () => props.list ? "chevron-right" as const : undefined;
  const pairings = () => capabilities.multiUser || yourTeams.linkedNames().length > 0;
  const accountItem = (page: string, icon: IconName, label: string, count?: () => number | undefined) =>
    <SidebarItem href={path(page)} icon={icon} count={props.list ? undefined : count?.()} current={current("account", page)} onSelect={props.onSelect}
      trailing={trailing()}>{label}</SidebarItem>;

  return <SidebarNav label="Settings" class="settings-sidebar">
    <SidebarHeader title="Settings" />
    <SidebarGroup label="Account">
      {accountItem("general", "sliders-horizontal", "General")}
      <Show when={yourTeams.eligible()}>{accountItem("teams", "users", "Your teams", yourTeams.count)}</Show>
      <Show when={pairings()}>{accountItem("pairings", "handshake", "Pairings")}</Show>
      <Show when={!capabilities.multiUser && capabilities.relayLink?.available === true}>{accountItem("linked-gateways", "link", "Linked gateways")}</Show>
      <Show when={capabilities.multiUser}>{accountItem("linked-devices", "laptop", "Linked devices")}</Show>
      <Show when={capabilities.remoteAccess}>{accountItem("remote-access", "globe", "Remote access")}</Show>
    </SidebarGroup>
    <Show when={!capabilities.multiUser}>
      <SidebarGroup label={isDesktopWindow() ? "This computer" : "This gateway"}>
        <For each={computerItems()}>{(item) =>
          <SidebarItem href={path(item.page)} icon={item.icon} current={current("config", item.page)} onSelect={props.onSelect}
            trailing={trailing()}>{item.label}</SidebarItem>
        }</For>
      </SidebarGroup>
    </Show>
    <Show when={administration().length > 0}>
      <SidebarGroup label="Administration"
        aside={!capabilities.multiUser && gateways.names().length === 1 ? <><Icon name="server" aria-hidden="true" />{gateway()}</> : undefined}
        intro={!capabilities.multiUser && gateways.names().length > 1
          ? <GatewayPicker value={gateway()} options={options()} members={gateways.members()} onChange={choose} />
          : undefined}>
        <For each={administration()}>{(item) =>
          <SidebarItem href={adminHref(item.page, gateway())} icon={item.icon} current={current("admin", item.page)} onSelect={props.onSelect}
            dot={updateDot(item.page)} disabled={itemOff(item.page)} trailing={trailing()}>{item.label}</SidebarItem>
        }</For>
      </SidebarGroup>
    </Show>
  </SidebarNav>;
}
