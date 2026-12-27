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
 * later start fires a missed one-shot as usual. Failures only warn.
 */
export async function applyFirstStartRule(ctx: ExtensionContext): Promise<void> {
  const markerPath = path.join(ctx.getDataDir(), MARKER_FILE);
  const warn = (action: string, error: unknown) =>
    ctx.logger.warn(
      `[scheduler] Failed to ${action}: ${error instanceof Error ? error.message : String(error)}`
    );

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
    try {
      await turnOffPastOneShots(ctx, warn);
    } catch (error) {
      warn("turn off old one-shot jobs", error);
    }
  }

  try {
    await fs.mkdir(path.dirname(markerPath), { recursive: true });
    await fs.writeFile(markerPath, `${JSON.stringify({ firstStartedAt: new Date().toISOString() })}\n`, "utf8");
  } catch (error) {
    warn(`write ${markerPath}`, error);
  }
}

async function turnOffPastOneShots(
  ctx: ExtensionContext,
  warn: (action: string, error: unknown) => void
): Promise<void> {
  // All configured agents, not only the ones this start runs: the marker covers the gateway.
  const store = new PerAgentScheduleStore(
    ctx.getConfig().agents,
    (agent) => ctx.resolveWorkspaceDir(agent),
    ctx.getDataDir(),
    (message) => ctx.logger.warn(message)
  );
  const { jobs } = await store.load();
  const now = Date.now();
  const isStale = (job: ScheduleJob) =>
    job.enabled && "runAt" in job.schedule && Date.parse(job.schedule.runAt!) < now;
  const stale = jobs.filter(isStale);

  for (const agentId of new Set(stale.map((job) => job.agentId))) {
    try {
      await store.disableJobs(agentId, isStale);
    } catch (error) {
      warn(`turn off old one-shot jobs of agent ${agentId}`, error);
      continue;
    }
    for (const job of stale.filter((job) => job.agentId === agentId)) {
      ctx.logger.warn(
        `[scheduler] Turned off one-shot job ${agentId}/${job.id}: its time ${job.schedule.runAt} passed before the first start of the scheduler.`
      );
    }
  }
}
