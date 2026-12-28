import fs from "node:fs/promises";
import path from "node:path";
import type { ExtensionContext, ScheduleJob } from "@mage/shared";
import { PerAgentScheduleStore } from "./store.js";

const MARKER_FILE = "scheduler-state.json";

/**
 * The first start of the scheduler on a gateway.
 *
 * A gateway with no `extensions.scheduler` key never ran its jobs before the
 * scheduler was on by default. Its old one-shot jobs are turned off, so a stale
 * reminder does not fire. The marker file records that the scheduler ran, so a
 * later start fires a missed one-shot as usual. If cleanup fails, return its
 * cutoff so the scheduler can leave old one-shots unscheduled until cleanup succeeds.
 */
export async function applyFirstStartRule(ctx: ExtensionContext): Promise<number | undefined> {
  const markerPath = path.join(ctx.getDataDir(), MARKER_FILE);
  const warn = (action: string, error: unknown) => warnFailure(ctx, action, error);

  try {
    await fs.access(markerPath);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      warn(`read ${markerPath}`, error);
      return;
    }
  }

  if (!ctx.getConfig().extensions?.scheduler) {
    const cutoff = Date.now();
    try {
      await turnOffPastOneShots(ctx, "the first start of the scheduler", cutoff);
    } catch (error) {
      warn("turn off old one-shot jobs", error);
      return cutoff;
    }
  }

  try {
    await fs.mkdir(path.dirname(markerPath), { recursive: true });
    await fs.writeFile(markerPath, `${JSON.stringify({ firstStartedAt: new Date().toISOString() })}\n`, "utf8");
  } catch (error) {
    warn(`write ${markerPath}`, error);
  }
}

function warnFailure(ctx: ExtensionContext, action: string, error: unknown): void {
  ctx.logger.warn(
    `[scheduler] Failed to ${action}: ${error instanceof Error ? error.message : String(error)}`
  );
}

/** Turn off the enabled one-shot jobs whose time is in the past. `before` names the event in the log. */
export async function turnOffPastOneShots(ctx: ExtensionContext, before: string, cutoff = Date.now()): Promise<void> {
  // All configured agents, not only the ones this start runs: the marker covers the gateway.
  const store = new PerAgentScheduleStore(
    ctx.getConfig().agents,
    (agent) => ctx.resolveWorkspaceDir(agent),
    ctx.getDataDir(),
    (message) => ctx.logger.warn(message)
  );
  const { jobs } = await store.load();
  const isStale = (job: ScheduleJob) =>
    job.enabled && job.schedule.runAt !== undefined && Date.parse(job.schedule.runAt) < cutoff;
  const stale = jobs.filter(isStale);
  let failed = false;

  for (const agentId of new Set(stale.map((job) => job.agentId))) {
    try {
      await store.disableJobs(agentId, isStale);
    } catch (error) {
      warnFailure(ctx, `turn off old one-shot jobs of agent ${agentId}`, error);
      failed = true;
      continue;
    }
    for (const job of stale.filter((job) => job.agentId === agentId)) {
      ctx.logger.warn(
        `[scheduler] Turned off one-shot job ${agentId}/${job.id}: its time ${job.schedule.runAt} passed before ${before}.`
      );
    }
  }
  if (failed) throw new Error("Could not turn off old one-shot jobs.");
}
