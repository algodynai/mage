import { Match, Switch } from "solid-js";
import { formatElapsedTimer } from "@mage/shared/activity-summary";
import type { AgentRun } from "@mage/shared/types";
import { Icon } from "../ui/Icon";
import { ThreadWorking } from "./ThreadWorking";

export const agentRunStates = {
  working: { label: "Working", icon: undefined },
  waiting: { label: "Waiting", icon: "hourglass" },
  done: { label: "Done", icon: "circle-check" },
  failed: { label: "Failed", icon: "circle-x" },
  stopped: { label: "Stopped", icon: "circle-stop" },
} as const;

export const agentRunIsLive = (run: Pick<AgentRun, "status">) => run.status === "working" || run.status === "waiting";

type StatusRun = Pick<AgentRun, "status" | "startedAt" | "endedAt" | "waitingFor" | "needsOk" | "gateway" | "offlineSince">;

/** The gateway of a live run is not connected. This state comes before each other live state. */
export const agentRunOffline = (run: Pick<AgentRun, "status" | "offlineSince" | "gateway">) =>
  run.gateway !== undefined && run.offlineSince !== undefined && agentRunIsLive(run);

/** This run, or a run below it, waits for the answer of the user. */
export const agentRunNeedsOk = (run: StatusRun) => !!run.needsOk && agentRunIsLive(run);
/** A run that needs the OK of the user shows as waiting. */
export const agentRunShownStatus = (run: StatusRun) => agentRunNeedsOk(run) ? "waiting" : run.status;

export function agentRunStatusText(run: StatusRun, now: number): string {
  if (agentRunNeedsOk(run)) return "Needs your OK";
  if (run.status === "working") return formatElapsedTimer(now - run.startedAt);
  if (run.status === "waiting") {
    const names = run.waitingFor?.map((waited) => waited.name).join(", ");
    return names ? `Waiting for ${names}` : "Waiting";
  }
  if (run.status === "done") return run.endedAt === undefined ? "Done" : `Done in ${formatElapsedTimer(run.endedAt - run.startedAt)}`;
  return agentRunStates[run.status].label;
}

/** Glyph and text of a run, as the list and the run header show it. */
export function AgentRunStatus(props: { run: StatusRun; now: number; named?: boolean }) {
  const shown = () => agentRunShownStatus(props.run);
  const offline = () => agentRunOffline(props.run);
  return <span class="agent-run-status" data-status={offline() ? "offline" : shown()} data-needs-ok={!offline() && agentRunNeedsOk(props.run) ? "" : undefined}>
    <span class="agent-run-glyph" role="img" aria-label={offline() ? "Offline" : agentRunStates[shown()].label}>
      <Switch>
        <Match when={offline()}><Icon name="wifi-off" size={14} aria-hidden="true" /></Match>
        <Match when={shown() === "working"}><ThreadWorking decorative /></Match>
        <Match when={agentRunStates[shown()].icon}>{(icon) => <Icon name={icon()} size={14} aria-hidden="true" />}</Match>
      </Switch>
    </span>
    <span>{offline() ? `${props.run.gateway} is offline` : <>{props.named && shown() === "working" ? "Working · " : ""}{agentRunStatusText(props.run, props.now)}</>}</span>
  </span>;
}

/** The row or box of a run inside `root`, for the focus after Back. */
export const agentRunRow = (root: HTMLElement, runId: string) =>
  [...root.querySelectorAll<HTMLElement>("[data-run-id]")].find((row) => row.dataset.runId === runId);
