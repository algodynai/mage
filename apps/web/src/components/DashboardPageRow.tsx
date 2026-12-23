import { A } from "@solidjs/router";
import { Show } from "solid-js";
import { dashboardGatewayLabel, type LocatedDashboard } from "../lib/dashboard-list";
import { showToast } from "../lib/toast";
import { AgentAvatarFill } from "./AgentAvatarFill";
import { dashboardViewHref, ownershipLabel, rowTargets } from "./DashboardListRow";
import { ActionMenu } from "./ui/ActionMenu";
import { Icon, type IconName } from "./ui/Icon";
import { Tooltip } from "./ui/Tooltip";

/**
 * One dashboard of the list: the whole row opens the dashboard view. The hover actions (pin, ask the agent)
 * and the row menu sit above that link.
 */
export function DashboardPageRow(props: {
  row: LocatedDashboard;
  /** The date of the row as text. Absent when the dashboard has none. */
  date?: string;
  showGateway: boolean;
  singleUser: boolean;
  access?: { icon: IconName; label: string };
  avatar?: string | null;
  pinPending?: boolean;
  onPin: () => void;
  onManage: () => void;
  onDelete: () => void;
  onClaim: () => void;
}) {
  const dashboard = () => props.row.dashboard;
  const gateway = () => props.row.gateway;
  const targets = () => rowTargets(dashboard(), gateway());
  const meta = () => {
    const row = dashboard();
    const parts: string[] = [row.agentName];
    if (row.legacy) parts.push(ownershipLabel(row));
    else if (!props.singleUser) parts.push(ownershipLabel(row));
    if (props.date) parts.push(props.date);
    if (props.showGateway) parts.push(dashboardGatewayLabel(gateway()));
    return parts.join(" · ");
  };
  const copyLink = async () => {
    const open = targets().open;
    if (!open) return;
    try {
      await navigator.clipboard.writeText(new URL(open, window.location.origin).href);
      showToast("Link copied");
    } catch {
      showToast("Could not copy the link", "error");
    }
  };
  const menuItems = () => {
    const open = targets().open;
    const missing = open ? undefined : "This dashboard has no page of its own.";
    return [
      { label: "Open in new tab", icon: "external-link" as const, disabled: !open, reason: missing,
        onSelect: () => { if (open) window.open(open, "_blank", "noopener,noreferrer"); } },
      { label: "Copy link", icon: "link" as const, disabled: !open, reason: missing, onSelect: () => void copyLink() },
      ...(dashboard().legacy ? [{ label: "Claim…", icon: "hand" as const, onSelect: props.onClaim }] : []),
      ...(dashboard().isOwner && !props.singleUser ? [{ label: "Manage access…", icon: "users" as const, onSelect: props.onManage }] : []),
      ...(dashboard().isOwner ? [{ label: "Delete", icon: "trash-2" as const, danger: true, onSelect: props.onDelete }] : []),
    ];
  };
  const pinned = () => !!dashboard().pinned;

  return <li class="dashboard-row">
    <span class="dashboard-row-avatar" aria-hidden="true">
      <AgentAvatarFill agentId={dashboard().agentId} avatar={props.avatar} />
    </span>
    <A class="dashboard-row-title" href={dashboardViewHref(dashboard().id, gateway())}>{dashboard().title}</A>
    <span class="dashboard-row-meta">
      {meta()}
      <Show when={dashboard().params.length}>
        {" · "}<span class="dashboard-row-need">Needs {dashboard().params.join(", ")}</span>
      </Show>
    </span>
    <Show when={props.access}>{(access) =>
      <span class="dashboard-row-access"><Icon name={access().icon} aria-hidden="true" />{access().label}</span>
    }</Show>
    <div class="dashboard-row-actions">
      <Show when={!dashboard().legacy}>
        <Tooltip label={pinned() ? "Unpin" : "Pin to sidebar"}>
          <button type="button" class="dashboard-row-action dashboard-row-hover" aria-label={pinned() ? "Unpin" : "Pin"}
            aria-pressed={pinned()} aria-disabled={props.pinPending || undefined} onClick={() => { if (!props.pinPending) props.onPin(); }}>
            <Icon name="pin" aria-hidden="true" />
          </button>
        </Tooltip>
      </Show>
      <Show when={targets().chat}>{(href) =>
        <Tooltip label={`Ask ${dashboard().agentName}`} detail="Open the chat that built it">
          <A class="dashboard-row-action dashboard-row-hover" href={href()} aria-label={`Ask ${dashboard().agentName}`}>
            <Icon name="message-circle" aria-hidden="true" />
          </A>
        </Tooltip>
      }</Show>
      <ActionMenu label={`More actions for ${dashboard().title}`} class="dashboard-row-action" trigger={<Icon name="ellipsis" aria-hidden="true" />}
        items={menuItems()} fitViewport separateDanger appearance="batch" />
    </div>
  </li>;
}
