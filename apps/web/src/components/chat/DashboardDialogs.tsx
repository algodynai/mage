import { Show } from "solid-js";
import type { AgentDashboard } from "../../api/agents";
import { DashboardAccessDialog } from "../DashboardAccessDialog";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import type { AgentDashboards } from "./agent-dashboards";

/** The Claim and Manage access dialogs of the agent's dashboards. They live outside the panel so a dashboard tab can open them too. */
export function DashboardDialogs(props: { state: AgentDashboards }) {
  const { state } = props;
  return <>
    <Show when={state.access.target()}>{(dashboard) =>
      <DashboardAccessDialog centered dashboard={dashboard()} gateway={state.gateway()} onClose={state.access.close} onSaved={state.access.saved} />
    }</Show>
    <Show when={state.claim.target()}>{(dashboard) =>
      <DashboardClaimDialog dashboard={dashboard()} singleUser={state.singleUser()} error={state.claim.error()}
        onCancel={state.claim.cancel} onConfirm={state.claim.confirm} />
    }</Show>
  </>;
}

/** The Claim dialog of an unclaimed (legacy) dashboard, shared by the Artifacts panel and the Dashboards page. */
export function DashboardClaimDialog(props: {
  dashboard: AgentDashboard;
  singleUser: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  return <ConfirmDialog class="dashboard-claim-dialog" title={`Claim “${props.dashboard.title}”?`} confirmLabel="Claim dashboard" error={props.error}
    description={props.singleUser
      ? "This publishes the current HTML and makes you its owner."
      : "This publishes the current HTML and makes the dashboard private to you. Previous viewers lose access until you share it."}
    onCancel={props.onCancel} onConfirm={props.onConfirm} />;
}
