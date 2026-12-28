import { For, Show, createMemo } from "solid-js";
import { A } from "@solidjs/router";
import { scheduleAlertsFor } from "../lib/schedule-alerts";
import { qualifyAgentRoute } from "../api/gateway";

/** `gateway` is the resolved gateway of the agent. Alerts and links stay on that gateway. */
export function ScheduleAlertsBanner(props: { agentId: string; schedulesAgentId?: string; gateway?: string }) {
  const alerts = createMemo(() => scheduleAlertsFor(props.gateway).filter((alert) => alert.agentId === props.agentId));
  const connectionsPath = () => `/chat/${encodeURIComponent(props.agentId)}?panel=extensions&tab=connections`;
  // A remote path names the raw remote agent. It must keep the gateway, or fall back to the Connections panel.
  const connectHref = (path: string | undefined) => (path ? qualifyAgentRoute(path, props.agentId, props.gateway) : undefined) ?? connectionsPath();
  return (
    <Show when={alerts().length}>
      <div class="schedule-alerts" role="region" aria-label="Paused scheduled jobs">
        <For each={alerts().slice(0, 3)}>{(alert) => (
          <div class="schedule-alert-row">
            <span>{alert.jobName} is paused. Once {alert.pausedReason.integration} is reconnected, this job runs again by itself.</span>
            <A href={connectHref(alert.pausedReason.connectPath)}>Reconnect</A>
          </div>
        )}</For>
        <Show when={alerts().length > 3}>
          <A href={`/chat/${encodeURIComponent(props.schedulesAgentId ?? props.agentId)}?panel=jobs`} class="schedule-alert-more">+{alerts().length - 3} more, open Jobs</A>
        </Show>
      </div>
      <style>{`
        .schedule-alerts {
          flex-shrink: 0;
          padding: 12px 16px;
          background: color-mix(in srgb, var(--danger) 14%, var(--surface));
          color: var(--danger);
          border-bottom: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
          font-size: 14px;
          line-height: 1.5;
        }
        .schedule-alert-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
        .schedule-alert-row + .schedule-alert-row { margin-top: 12px; }
        .schedule-alert-row > span { flex: 1 1 280px; overflow-wrap: anywhere; }
        .schedule-alert-more { display: inline-block; margin-top: 12px; }
        .schedule-alerts a { color: inherit; text-underline-offset: 3px; }
        .schedule-alerts a:focus-visible { outline: 2px solid currentColor; outline-offset: 4px; }
      `}</style>
    </Show>
  );
}
