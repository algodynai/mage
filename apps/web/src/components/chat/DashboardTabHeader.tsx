import { createSignal, onCleanup, Show } from "solid-js";
import { accessOf, dashboardDateFormat, ownershipLabel } from "../DashboardListRow";
import { Icon } from "../ui/Icon";
import { Tooltip } from "../ui/Tooltip";
import type { AgentDashboards } from "./agent-dashboards";
import type { FrameControls } from "./FrameView";
import "./styles/artifacts-panel.css";

/** The toolbar above a dashboard tab: what the dashboard is (from the agent's list) and what you can do with it. */
export function DashboardTabHeader(props: {
  controls: FrameControls;
  dashboards: AgentDashboards;
  gateway?: string;
  /** Given only when the tab shows without a tab strip, so it has no close button of its own. */
  onCollapse?: () => void;
}) {
  const { controls, dashboards } = props;
  const row = () => dashboards.rowFor(controls.id(), props.gateway);
  const meta = () => {
    const found = row();
    if (!found) return "";
    const when = found.updatedAt ?? found.publishedAt;
    return [
      dashboards.singleUser() ? (found.legacy ? "Not claimed" : undefined) : ownershipLabel(found),
      dashboards.singleUser() ? undefined : accessOf(found)?.label,
      when ? `Updated ${dashboardDateFormat.format(new Date(when))}` : undefined,
    ].filter(Boolean).join(" · ");
  };
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    if (!await controls.copy()) return;
    setCopied(true);
    clearTimeout(timer);
    timer = setTimeout(() => setCopied(false), 1500);
  };
  const annotation = () => controls.annotation?.available() ? controls.annotation : undefined;
  return <div class="artifact-toolbar">
    <span class="artifact-toolbar-meta">{meta()}</span>
    <Show when={!dashboards.singleUser() && row()?.isOwner ? row() : undefined}>{(found) =>
      <Tooltip label="Manage access"><button type="button" class="artifact-action" aria-label="Manage access"
        onClick={() => dashboards.access.open(found())}><Icon name="users" aria-hidden="true" /></button></Tooltip>
    }</Show>
    <Tooltip label={copied() ? "Copied" : "Copy link"}><button type="button" class="artifact-action" aria-label="Copy link" onClick={() => void copy()}>
      <Icon name={copied() ? "check" : "link"} aria-hidden="true" />
    </button></Tooltip>
    <Show when={annotation()}>{(active) =>
      <Tooltip label={active().active() ? "Stop annotating (Esc)" : "Annotate"}
        detail={active().active() ? undefined : "Click parts of the dashboard to leave notes for the agent"}>
        <button type="button" class="artifact-action" aria-label="Annotate" aria-pressed={active().active()} onClick={() => active().toggle()}>
          <Icon name="message-square-plus" aria-hidden="true" />
        </button>
      </Tooltip>
    }</Show>
    <Tooltip label="Open in browser"><a class="artifact-action" href={controls.openHref()} target="_blank" rel="noopener noreferrer"
      aria-label="Open in browser"><Icon name="external-link" aria-hidden="true" /></a></Tooltip>
    <Show when={props.onCollapse}>{(collapse) =>
      <Tooltip label="Collapse"><button type="button" class="artifact-action" aria-label="Collapse" onClick={() => collapse()()}>
        <Icon name="minimize-2" aria-hidden="true" />
      </button></Tooltip>
    }</Show>
  </div>;
}
