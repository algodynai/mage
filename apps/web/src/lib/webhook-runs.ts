import type { WebhookCall } from "@mage/shared/types";
import { decodeRouteParam } from "./path";
import { elapsedTime } from "./schedule-format";

export type WebhookCallStatus = "running" | "done" | "failed" | "stopped" | "skipped" | "refused" | "unknown";

export const webhookCallStatusWords: Record<WebhookCallStatus, string> = {
  running: "Running",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  skipped: "Skipped",
  refused: "Refused",
  unknown: "Unknown",
};

/** The page of one webhook's call history. */
export function webhookRunsPath(agentId: string, name: string): string {
  return `/agents/${encodeURIComponent(agentId)}/webhooks/${encodeURIComponent(name)}/runs`;
}

/** The webhook name of a `webhook:<encoded name>:<encoded id>` run key. */
export function webhookNameFromRunKey(key: string): string | undefined {
  if (!key.startsWith("webhook:")) return;
  const rest = key.slice("webhook:".length);
  const end = rest.indexOf(":");
  if (end <= 0 || end === rest.length - 1) return;
  return decodeRouteParam(rest.slice(0, end)) || undefined;
}

/** The run page URL for a webhook call that started a run. */
export function webhookCallHref(agentId: string, call: Pick<WebhookCall, "run">): string | undefined {
  return call.run === undefined
    ? undefined
    : `/chat/${encodeURIComponent(agentId)}?run=${encodeURIComponent(call.run)}`;
}

export function webhookCallStatus(outcome: WebhookCall["outcome"]): WebhookCallStatus {
  return outcome !== undefined && Object.hasOwn(webhookCallStatusWords, outcome) ? outcome : "unknown";
}

/** Why a skipped or refused call didn't start a run. */
export function webhookCallReasonText(call: Pick<WebhookCall, "outcome" | "reason">, agentName: string): string | undefined {
  if (call.outcome === "skipped") {
    if (call.reason === undefined) return `The check script didn’t wake ${agentName}`;
    return call.reason === "duplicate" ? "Same call already received" : undefined;
  }
  if (call.outcome !== "refused") return;
  switch (call.reason) {
    case "bad_signature": return "The signature didn’t match";
    case "too_large": return "Over the size limit";
    case "owner_missing": return "The webhook has no owner";
    case "owner_needs_multi_user": return "Mine needs multi-user mode";
  }
}

/** A finished call's time from start to finish; time so far while it runs; nothing for calls without a time. */
export function webhookCallDuration(call: Pick<WebhookCall, "at" | "outcome" | "finishedAt">, now: number): string {
  const status = webhookCallStatus(call.outcome);
  if (status === "skipped" || status === "refused" || status === "unknown") return "";
  const at = Date.parse(call.at);
  if (!Number.isFinite(at)) return "";
  const finished = status === "running" ? now : call.finishedAt === undefined ? NaN : Date.parse(call.finishedAt);
  return Number.isFinite(finished) ? elapsedTime(finished - at) : "";
}
