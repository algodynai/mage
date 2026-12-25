import { normalizeToolName, toolLabel, type ToolLabelTemplates } from "./tool-labels.js";

function wordCut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit);
  const boundary = /\s/.test(text[limit]) ? limit : prefix.lastIndexOf(" ");
  return prefix.slice(0, boundary > 0 ? boundary : limit).trimEnd() + "…";
}

function cleanHeading(text: string): string | null {
  const cleaned = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*[-+*]\s+/, "").replace(/[*_`]/g, "")
    .replace(/[:.…]+$/, "").trim();
  return cleaned.length >= 4 ? wordCut(cleaned, 60) : null;
}

const boldHeading = /^\*\*([^*]+)\*\*:?$/;
const markdownHeading = /^#{1,6}\s+(.+?)\s*#*$/;

export function thoughtLabel(thinking: string, options?: { live?: boolean }): string | null {
  const lines = thinking.split(/\r?\n/).map((line) => line.trim());
  const headings = lines.flatMap((line, index) => {
    const bold = boldHeading.exec(line)?.[1];
    const heading = bold ?? markdownHeading.exec(line)?.[1];
    if (!heading || (options?.live && !bold && index === lines.length - 1)) return [];
    return [heading];
  });
  const selected = options?.live ? headings.at(-1) : headings[0] ?? lines.find(Boolean);
  return selected ? cleanHeading(selected) : null;
}

export function stepLabel(
  step: { name: string; arguments?: unknown; label?: string },
  previousThought?: string,
  templates?: ToolLabelTemplates,
): string {
  const heading = previousThought?.split(/\r?\n/).map((line) => boldHeading.exec(line.trim())?.[1]).reverse().find(Boolean);
  return step.label?.trim() || (heading && cleanHeading(heading)) ||
    toolLabel(step.name, step.arguments, templates, { tense: "present" });
}

export function toolResultSummary(
  name: string,
  result?: { text?: string; diff?: string; isError?: boolean },
): { failed?: true; text?: string } {
  if (!result) return {};
  const raw = result.text?.split(/\r?\n/) ?? [];
  const lines = raw.map((line) => line.trim()).filter(Boolean);
  if (result.isError) {
    const reason = lines.map((line) => line.replace(/^(?:(?:tool error|error):\s*)+/i, ""))
      .find((line) => line && !/^at\s/.test(line));
    return reason ? { failed: true, text: reason.length > 40 ? wordCut(reason, 39) : reason } : { failed: true };
  }
  const normalized = normalizeToolName(name);
  if (normalized === "read") {
    const count = result.text?.trimEnd().split(/\r?\n/).length ?? 0;
    return { text: !lines.length ? "Empty" : count === 1 ? "1 line" : `${count.toLocaleString("en-US")} lines` };
  }
  if (normalized === "write" || normalized === "edit") {
    if (!result.diff) return { text: "Saved" };
    const changes = result.diff.split(/\r?\n/);
    const added = changes.filter((line) => line.startsWith("+") && !line.startsWith("+++ ")).length;
    const removed = changes.filter((line) => line.startsWith("-") && !line.startsWith("--- ")).length;
    return { text: `+${added} -${removed}` };
  }
  if (normalized === "grep" || normalized === "find" || normalized === "ls") {
    const unit = normalized === "grep" ? "match" : "file";
    const plural = unit === "match" ? "matches" : "files";
    return { text: lines.length ? `${lines.length.toLocaleString("en-US")} ${lines.length === 1 ? unit : plural}` : `No ${plural}` };
  }
  const [line] = lines;
  if (lines.length !== 1 || line.length > 40 || /^(?:[{[<]|```)/.test(line)) return {};
  try {
    JSON.parse(line);
    return {};
  } catch {
    return { text: line };
  }
}

/** m:ss, or h:mm:ss from one hour. */
export function formatElapsedTimer(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const rest = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export function formatStepDuration(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export type ActivityCall = {
  id?: string;
  name: string;
  arguments?: unknown;
  label?: string;
  parentToolCallId?: string;
  status?: "running" | "done" | "error";
  isError?: boolean;
  stopped?: true;
  startedAt?: number;
  endedAt?: number;
  result?: { text?: string; diff?: string; isError?: boolean };
};

export function activityCallState(call: ActivityCall, stopped = false): "running" | "done" | "failed" | "stopped" {
  if (call.stopped || (stopped && call.status === "running" && !call.result)) return "stopped";
  if (call.isError || call.result?.isError || call.status === "error") return "failed";
  return call.status === "running" ? "running" : "done";
}

function canonicalArgs(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
}

/** Undefined slots are thoughts or other breaks in consecutive tool work. */
export function summarizeActivity<T extends ActivityCall>(sequence: readonly (T | undefined)[], stopped = false) {
  const calls = sequence.filter((call): call is T => !!call);
  const byId = new Map(calls.filter((call) => call.id).map((call) => [call.id, call]));
  const children = new Map<T, T[]>();
  const retries = new Map<T, T[]>();
  const rows: T[][] = [];
  let previous: T | undefined;
  let previousRoot: T | undefined;
  let row: T[] | undefined;
  let failed = 0;
  let retryCount = 0;
  for (const call of sequence) {
    if (!call) {
      previous = previousRoot = row = undefined;
      continue;
    }
    const state = activityCallState(call, stopped);
    if (state === "failed") failed++;
    const parent = call.parentToolCallId ? byId.get(call.parentToolCallId) : undefined;
    if (parent && parent !== call) {
      const siblings = children.get(parent) ?? [];
      siblings.push(call);
      children.set(parent, siblings);
      continue;
    }
    // Each question to another agent keeps its own row: it shows its own run.
    const asks = call.name === "ask_agent";
    if (!asks && previous && previousRoot && activityCallState(previous, stopped) === "failed" &&
        call.name === previous.name && canonicalArgs(call.arguments) === canonicalArgs(previous.arguments)) {
      const attempts = retries.get(previousRoot) ?? [];
      attempts.push(call);
      retries.set(previousRoot, attempts);
      retryCount++;
      if (state === "done") failed -= attempts.length;
    } else {
      if (!asks && row && call.label && row[0].name !== "ask_agent" && row[0].label === call.label) row.push(call);
      else {
        row = [call];
        rows.push(row);
      }
      previousRoot = call;
    }
    previous = call;
  }
  // The activity line counts asked agents apart from tool calls and steps.
  const counted = (call: ActivityCall) => call.name !== "ask_agent";
  return {
    calls: calls.filter(counted).length, retries: retryCount, failed,
    steps: rows.filter((row) => counted(row[0])).length, rows, children, attempts: retries,
  };
}

type ActivityToolStep = ActivityCall & { type: "tool"; progress?: string };
type ActivityThoughtStep = { type: "thinking"; content: string; startedAt?: number; endedAt?: number; active?: boolean };
export type ActivityStep = ActivityToolStep | ActivityThoughtStep;

export function activityLiveLabel(
  steps: readonly ActivityStep[],
  pendingLabel?: string,
  options?: { stopped?: boolean; templates?: ToolLabelTemplates },
): string {
  const running = (call: ActivityCall) => activityCallState(call, options?.stopped) === "running";
  const latest = [...steps].reverse();
  const call = latest.find((step): step is ActivityToolStep => step.type === "tool" && running(step));
  const thought = latest.find((step): step is ActivityThoughtStep => step.type === "thinking" && !!step.active);
  let text = call?.progress;
  if (call && !text) {
    const model = summarizeActivity(steps.map((step) => step.type === "tool" ? step : undefined), options?.stopped);
    const original = [...model.attempts].find(([, attempts]) => attempts.includes(call))?.[0];
    const target = original ?? call;
    const previous = steps[steps.indexOf(target) - 1];
    const label = stepLabel(target, previous?.type === "thinking" ? previous.content : undefined, options?.templates);
    const peers = model.rows.find((row) => row.includes(call))?.filter(running).length ?? 0;
    text = original ? `Retrying ${label}` : label + (peers > 1 ? ` (${peers})` : "");
  }
  text ||= pendingLabel || (thought && thoughtLabel(thought.content, { live: true })) || "Thinking";
  return text.replace(/(?:…|\.{3})$/, "") + "…";
}
