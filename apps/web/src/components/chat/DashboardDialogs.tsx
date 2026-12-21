import { Show } from "solid-js";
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
      <ConfirmDialog class="dashboard-claim-dialog" title={`Claim “${dashboard().title}”?`} confirmLabel="Claim dashboard" error={state.claim.error()}
        description={state.singleUser()
          ? "This publishes the current HTML and makes you its owner."
          : "This publishes the current HTML and makes the dashboard private to you. Previous viewers lose access until you share it."}
        onCancel={state.claim.cancel} onConfirm={state.claim.confirm} />
    }</Show>
  </>;
}
