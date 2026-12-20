import type { ScheduleRun } from "@mage/shared/types";
import type { RunFeedWindow } from "../../api/feed";
import type { IconName } from "../../components/ui/Icon";
import { elapsedTime } from "../../lib/schedule-format";

export type RunStatus = "done" | "failed" | "interrupted" | "stopped" | "running";

/** The same words as the Jobs panel. */
export const runStatusWords: Record<RunStatus, string> = {
  done: "Done", failed: "Failed", interrupted: "Interrupted", stopped: "Stopped", running: "Running",
};

export const runStatusIcons: Record<Exclude<RunStatus, "running">, IconName> = {
  done: "check", failed: "circle-alert", interrupted: "circle-alert", stopped: "square",
};

const recordStatuses = { ok: "done", error: "failed", interrupted: "interrupted", running: "running" } as const;
const windowStatuses = { done: "done", unanswered: "failed", aborted: "stopped" } as const;

export const jobRunStatus = (run: ScheduleRun): RunStatus => recordStatuses[run.status];
/** A run window has no status while the run is still going. */
export const feedRunStatus = (status: NonNullable<RunFeedWindow["run"]>["status"]): RunStatus =>
  status === undefined ? "running" : windowStatuses[status];

/** An error with a script that did not wake the agent, other than a missing device. */
export const scriptFailed = (run: ScheduleRun) =>
  run.status === "error" && run.runKind !== "woke_agent" && run.errorCode !== "device_offline";

export type RunNotice = { tone: "danger" | "warning" | "neutral"; icon: IconName; role: "alert" | "status"; text: string; boldFirstLine?: boolean };

/** The lead notice of a job run, or none when the status and the conversation say it all. */
export function jobRunNotice(run: ScheduleRun, agentName: string): RunNotice | undefined {
  if (scriptFailed(run)) {
    return { tone: "danger", icon: "circle-alert", role: "alert", text: `The check script failed, so ${agentName} wasn’t woken. Its output is below.` };
  }
  if (run.status === "error" && run.error) {
    return { tone: "danger", icon: "circle-alert", role: "alert", text: run.error, boldFirstLine: true };
  }
  if (run.status === "interrupted") {
    const duration = jobRunDuration(run);
    return { tone: "warning", icon: "circle-alert", role: "status",
      text: `The gateway restarted during this run, so it stopped${duration ? ` after ${duration}` : ""}. Steps up to then are below.` };
  }
  if (run.runKind === "silent_tick") {
    return { tone: "neutral", icon: "info", role: "status",
      text: `The check script ran and found nothing new, so it didn’t wake ${agentName}. No conversation for this run.` };
  }
  if (run.runKind === "script_only" && run.status === "ok") {
    return { tone: "neutral", icon: "info", role: "status", text: "This run did not invoke the agent." };
  }
}

export function feedRunNotice(status: RunStatus): RunNotice | undefined {
  if (status === "stopped") {
    return { tone: "neutral", icon: "square", role: "status", text: "This run was stopped before it finished. Steps up to then are below." };
  }
}

/** The run's duration once it has finished, in the format of the Jobs panel. */
export function jobRunDuration(run: ScheduleRun): string | undefined {
  return run.finishedAt ? elapsedTime(Date.parse(run.finishedAt) - Date.parse(run.startedAt)) : undefined;
}

/** "12s so far" while running, the total after. A finished webhook run has no end time, so no duration. */
export function runDuration(startedAt: number, finishedAt: number | undefined, running: boolean, now: number): string | undefined {
  if (running) return `${elapsedTime(now - startedAt)} so far`;
  return finishedAt === undefined ? undefined : elapsedTime(finishedAt - startedAt);
}

/** The agent shows no conversation for a run that never woke it. */
export const hidesConversation = (run: ScheduleRun) => run.runKind === "silent_tick" || run.runKind === "script_only";

/**
 * The conversation key of a job run, when a Natural conversation can exist.
 * A finished run keeps it as `sessionId`. A running or interrupted one still has the temporary
 * `scheduler:` id, but the key is known: `job:<jobId>:<ms of firedAt>`.
 */
export function naturalConversationKey(run: ScheduleRun): string | undefined {
  if (run.pinnedSession === true) return;
  if (run.sessionId?.startsWith("job:")) return run.sessionId;
  if (run.sessionId?.startsWith("scheduler:") && (run.status === "running" || run.status === "interrupted")) {
    const fired = Date.parse(run.firedAt);
    if (Number.isFinite(fired)) return `job:${run.jobId}:${fired}`;
  }
}

/** The job id of a `job:<jobId>:<tick>` key: the part between `job:` and the last `:`. */
export function jobIdOfConversationKey(key: string): string | undefined {
  if (!key.startsWith("job:")) return;
  const end = key.lastIndexOf(":");
  return end > 4 ? key.slice(4, end) : undefined;
}
