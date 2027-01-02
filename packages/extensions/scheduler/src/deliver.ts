import { plainText } from "@mage/shared/plain-text";
import {
  isNoReply,
  type AgentConfig,
  type DeliverTarget,
  type DeliveryJob,
  type ExtensionContext,
} from "@mage/shared";
import { observeUntilStopped } from "./lifecycle.js";

/**
 * Fits the smallest supported channel message limit (Telegram's 4096) with room
 * left for transport metadata. Longer results are truncated, never dropped.
 */
export const MAX_DELIVERY_CHARS = 4000;
const TRUNCATION_MARKER = "\n[truncated]";

/**
 * A sink is a network call whose client may retry for minutes (or hang on a
 * black-holed socket). The scheduler awaits this fan-out inside its single
 * timer loop, so an unbounded wait would stall every agent's jobs; a slow
 * target is downgraded to the same recorded warning as a failing one.
 */
export const DELIVERY_TIMEOUT_MS = 30_000;

export type DeliveryOutcome = { target: string; ok: boolean; error?: string };

export type DeliveryRun = {
  jobName: string;
  status: "ok" | "error";
  /** A gate that chose not to wake the agent delivers nothing — that is the point. */
  silentTick?: boolean;
  /** Agent response, or script stdout for script-only jobs. */
  response?: string;
  errorMessage?: string;
};

/**
 * What a resolved run pushes to its targets, or `undefined` when it stays
 * silent. A failure ALWAYS delivers: a watchdog must not fail quietly.
 */
export function deliveryText(run: DeliveryRun, written = (text: string) => text, cut = truncate): string | undefined {
  if (run.status === "error") {
    const error = run.errorMessage?.trim() || "Scheduler job failed";
    return cut(written(`Cron job "${run.jobName}" failed:\n${error}`));
  }
  if (run.silentTick) return undefined;
  const response = run.response?.trim();
  if (!response || isNoReply(response)) return undefined;
  return cut(written(response));
}

/**
 * Pushes a resolved run to every configured target. A missing sink or a
 * throwing sink is a recorded warning: it never flips the run's status and
 * never stops the remaining targets from being attempted.
 */
const STOPPED_DELIVERY_ERROR = "Scheduler stopped before delivery was confirmed";

function recordUnconfirmed(outcomes: DeliveryOutcome[], remaining: DeliverTarget[]) {
  for (const target of remaining) {
    outcomes.push({ target: target.target, ok: false, error: STOPPED_DELIVERY_ERROR });
  }
}

export async function deliverRunResult(input: {
  ctx: ExtensionContext;
  agent: AgentConfig;
  targets?: DeliverTarget[];
  run: DeliveryRun;
  signal?: AbortSignal;
  /** The job of the run, for the sinks that use it. */
  job?: DeliveryJob;
}): Promise<DeliveryOutcome[]> {
  const targets = input.targets ?? [];
  if (targets.length === 0) return [];
  // The whole source: Open loops draws a block, and its sink has its own limit.
  const source = deliveryText(input.run, undefined, (text) => text);
  if (source === undefined) {
    if (!input.signal?.aborted) await settleSinks(input, targets);
    return [];
  }

  // Made once, and before the cut, so that no channel gets the source of a drawn block.
  const readable = deliveryText(input.run, plainText)!;
  const outcomes: DeliveryOutcome[] = [];
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    if (input.signal?.aborted) {
      recordUnconfirmed(outcomes, targets.slice(i));
      break;
    }
    const sink = input.ctx.getDeliverySink(target.target);
    if (!sink) {
      const error = `no delivery sink registered for "${target.target}"`;
      input.ctx.logger.warn(`[scheduler] Delivery skipped: ${error}`);
      outcomes.push({ target: target.target, ok: false, error });
      continue;
    }
    try {
      await withDeliveryTimeout(
        sink({
          agent: input.agent,
          destination: { channel: target.channel, user: target.user },
          text: target.target === "openLoops" ? source : readable,
          job: input.job,
          ...(input.signal && { signal: input.signal }),
        }),
        input.signal
      );
      outcomes.push({ target: target.target, ok: true });
    } catch (err) {
      if (input.signal?.aborted) {
        recordUnconfirmed(outcomes, targets.slice(i));
        break;
      }
      const error = err instanceof Error ? err.message : String(err);
      input.ctx.logger.warn(
        `[scheduler] Delivery to ${target.target} failed: ${error}`
      );
      outcomes.push({ target: target.target, ok: false, error });
    }
  }
  return outcomes;
}

/** Tells the sinks that ask for it about a successful run that delivers nothing. */
async function settleSinks(
  { ctx, agent, run, job, signal }: Parameters<typeof deliverRunResult>[0],
  targets: DeliverTarget[]
) {
  if (!job || run.status !== "ok") return;
  for (const target of targets) {
    if (signal?.aborted) break;
    const settle = ctx.getDeliverySink(target.target)?.settle;
    if (!settle) continue;
    try {
      await withDeliveryTimeout(settle({ agent, destination: { channel: target.channel, user: target.user }, job }), signal);
    } catch (err) {
      if (signal?.aborted) break;
      ctx.logger.warn(
        `[scheduler] Delivery to ${target.target} failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}

export async function withDeliveryTimeout<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await observeUntilStopped(Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`delivery timed out after ${DELIVERY_TIMEOUT_MS}ms`)),
          DELIVERY_TIMEOUT_MS
        );
        timer.unref?.();
      }),
    ]), signal);
  } finally {
    clearTimeout(timer);
  }
}

export function truncate(text: string): string {
  if (text.length <= MAX_DELIVERY_CHARS) return text;
  let end = MAX_DELIVERY_CHARS - TRUNCATION_MARKER.length;
  // Never leave a lone high surrogate behind when the cut lands mid-character.
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) end -= 1;
  return `${text.slice(0, end)}${TRUNCATION_MARKER}`;
}
