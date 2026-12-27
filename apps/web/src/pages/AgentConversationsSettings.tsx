import { Navigate } from "@solidjs/router";
import { Show, type Accessor } from "solid-js";
import type { GatewayName } from "../api/gateway";
import { AgentConversationsSettings } from "../components/AgentConversationsSettings";
import { SettingsPage } from "../components/settings";
import { isDesktopWindow } from "../lib/desktop-window";
import type { Requester } from "../lib/requester";
import { adminHref, isPageOff } from "../lib/settings-nav";
import { AdminGatewayVisit, useAdminGateway } from "./admin/AdminGatewayVisit";

const title = "Agent Conversations";
const lead = (place: string) => `How agents on ${place} ask each other for help.`;

/** The Agent Conversations settings of this single-user gateway. `ConfigurationRoute` sends it away while off. */
export default function AgentConversationsSettingsPage() {
  return <SettingsPage account title={title} lead={lead(isDesktopWindow() ? "this computer" : "this gateway")}>
    <AgentConversationsSettings />
  </SettingsPage>;
}

/** The same settings of a gateway, in Administration. A gateway with the feature off has its Features page instead. */
export function AdminAgentConversationsSettings() {
  const gateway = useAdminGateway();
  return <SettingsPage account title={title} lead={lead(gateway() ?? "this gateway")}>
    <AdminGatewayVisit gateway={gateway} superadmin>
      {(visit) => <AdminSettings gateway={visit.gateway} requester={visit.requester} />}
    </AdminGatewayVisit>
  </SettingsPage>;
}

function AdminSettings(props: { gateway?: GatewayName; requester: Accessor<Requester> }) {
  // A read of the capabilities that failed, or did not end yet, sends nobody away.
  const off = () => !props.requester().unknown && isPageOff("agent-conversations", props.requester().isExtensionEnabled);
  return <Show when={!off()} fallback={<Navigate href={adminHref("features", props.gateway)} />}>
    <AgentConversationsSettings gateway={props.gateway} />
  </Show>;
}
