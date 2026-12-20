import { createUniqueId, Match, Show, Switch } from "solid-js";
import type { AgentDashboard } from "../../api/agents";
import { PanelViewSwitch } from "../ui/PanelViewSwitch";
import { ArtifactsPanel } from "./ArtifactsPanel";
import type { AgentDashboards } from "./agent-dashboards";
import { DashboardsPanel } from "./DashboardsPanel";
import { PrivateItemsToggle } from "./PrivateItemsToggle";
import "./styles/artifacts-panel.css";

export type ArtifactsView = "files" | "dashboards";
const views = [{ id: "files", label: "Files" }, { id: "dashboards", label: "Dashboards" }] as const;

/** The content of the Artifacts panel: Files (ALG-1060) or the agent's dashboards, behind one switch. */
export function ArtifactsHome(props: {
  agentName: string;
  view: ArtifactsView;
  setView: (view: ArtifactsView) => void;
  files: Omit<Parameters<typeof ArtifactsPanel>[0], "agentName">;
  dashboards: AgentDashboards;
  onOpenDashboard: (dashboard: AgentDashboard) => void;
}) {
  const panelId = createUniqueId();
  return <div class="artifacts-home">
    <PanelViewSwitch label="Show" views={views} value={props.view} onChange={props.setView} panelId={panelId}
      trailing={<Show when={props.view === "dashboards" && props.dashboards.isSuperadmin()}><PrivateItemsToggle /></Show>} />
    <div class="artifacts-home-view" id={panelId} role="tabpanel" aria-labelledby={`${panelId}-tab-${props.view}`}>
      <Switch>
        <Match when={props.view === "files"}><ArtifactsPanel agentName={props.agentName} {...props.files} /></Match>
        <Match when={props.view === "dashboards"}>
          <DashboardsPanel agentName={props.agentName} state={props.dashboards} onOpen={props.onOpenDashboard} />
        </Match>
      </Switch>
    </div>
  </div>;
}
