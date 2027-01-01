import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai-durable";
import { AssistantEntry, CompactionEntry, type ContextView, type EntryId, type EntryRecord } from "@earendil-works/pi-durable";
import type { AgentContextDetails } from "@mage/shared";
import { feedBoundary } from "./feed-projection.js";
import { ChildDigestEntry, RUNTIME_API, SessionRenewedEntry, ThreadNoteEntry, ThreadSeedEntry } from "./state.js";

export type ContextFacts = {
  model: AgentContextDetails["model"];
  limitTokens: number | null;
  /** The last entry of Main that a thread started from. */
  forkedAt?: EntryId;
  /** The CLI session of a CLI runtime agent: the name of the runtime, its first input and its size in tokens. */
  cli?: { name: string; since?: EntryId; tokens: number };
};

type View = Pick<ContextView, "head" | "entries" | "contributions">;
type Parts = NonNullable<AgentContextDetails["context"]["parts"]>;

/** Entries whose user message is memory that Mage gave to the agent. */
const summaryKinds = [CompactionEntry, ThreadSeedEntry, ThreadNoteEntry, ChildDigestEntry];

/** The tokens of each part, estimated from the messages of these entries. */
function estimateParts(entries: readonly EntryRecord[], contributions: View["contributions"]): Parts {
  const parts = { instructions: 0, tools: 0, summary: 0, user: 0, assistant: 0, toolResults: 0 };
  entries.forEach((entry, index) => {
    for (const message of contributions[index]) {
      const tokens = estimateMessageTokens(message);
      if (message.role === "system") {
        const instructions = estimateMessageTokens({ ...message, toolsAdded: undefined, toolsRemoved: undefined });
        parts.instructions += instructions;
        parts.tools += tokens - instructions;
      } else if (message.role === "user") {
        parts[summaryKinds.some((kind) => kind.is(entry)) ? "summary" : "user"] += tokens;
      } else parts[message.role === "assistant" ? "assistant" : "toolResults"] += tokens;
    }
  });
  return parts;
}

const sum = (parts: Parts) => Object.values(parts).reduce((total, tokens) => total + tokens, 0);

/** The parts in the proportion of the estimates, with exactly `total` tokens. The largest parts take the rounding rest. */
function scaleParts(parts: Parts, total: number): Parts {
  const estimate = sum(parts) || 1;
  const names = (Object.keys(parts) as (keyof Parts)[]).sort((a, b) => parts[b] - parts[a]);
  const scaled = { ...parts };
  for (const name of names) scaled[name] = Math.floor(parts[name] * total / estimate);
  for (let rest = total - sum(scaled), index = 0; rest > 0; rest--, index++) scaled[names[index % names.length]]++;
  return scaled;
}

/** The assistant message of an entry that a provider gave. */
function answerOf(entry: EntryRecord) {
  if (!AssistantEntry.is(entry)) return;
  const message = entry.model?.find((item) => item.role === "assistant");
  return message?.role === "assistant" ? message : undefined;
}

type Request = { index: number; reply: number; message: AssistantMessage };

/** The requests with tokens, each with the number of the reply that it belongs to. */
function requestsOf(entries: readonly EntryRecord[], start: EntryId | 0) {
  let reply = 0;
  return entries.flatMap((entry, index): Request[] => {
    if (feedBoundary(entry)) reply++;
    const message = answerOf(entry);
    if (entry.id <= start || !message || message.api === RUNTIME_API || !hasTokens(message.usage)) return [];
    return [{ index, reply, message }];
  });
}

const hasTokens = ({ input, output, cacheRead, cacheWrite }: Usage) => input + output + cacheRead + cacheWrite > 0;

const failed = ({ stopReason }: AssistantMessage) => stopReason === "error" || stopReason === "aborted" || stopReason === "deferred";

const cacheCounts = (messages: readonly AssistantMessage[]) => messages.reduce(
  (counts, { usage }) => ({ read: counts.read + usage.cacheRead, write: counts.write + usage.cacheWrite, input: counts.input + usage.input }),
  { read: 0, write: 0, input: 0 },
);

const costParts = ["input", "output", "cacheRead", "cacheWrite"] as const;
/** The list price of a request. `cost.total` can hold the billed amount of a provider, so it does not count. */
const priceOf = ({ usage }: AssistantMessage) => costParts.reduce((total, part) => total + usage.cost[part], 0);

function costOf(requests: Request[], last: Request | undefined): AgentContextDetails["cost"] {
  if (!requests.length) return null;
  // A free model also has no price: the catalog does not tell the two apart.
  if (requests.some(({ message }) => priceOf(message) === 0)) return { unknown: "no_price" };
  const reply = (last ?? requests.at(-1)!).reply;
  const inReply = requests.filter((request) => request.reply === reply);
  const total = (list: Request[]) => list.reduce((amount, { message }) => amount + priceOf(message), 0);
  const part = (name: (typeof costParts)[number]) => requests.reduce((amount, { message }) => amount + message.usage.cost[name], 0);
  return {
    total: total(requests), input: part("input"), output: part("output"), cacheRead: part("cacheRead"), cacheWrite: part("cacheWrite"),
    lastReply: { requests: inReply.length, total: total(inReply) },
    lastRequest: last ? priceOf(last.message) : null,
  };
}

/** A CLI gives one usage for each reply: the one of the last model call. Mage does not see its prompt or tools. */
function cliDetails(view: View, { model, limitTokens }: ContextFacts, cli: NonNullable<ContextFacts["cli"]>): AgentContextDetails {
  const entries = cli.since === undefined ? [] : view.entries.filter((entry) => entry.id >= cli.since!);
  const replies = entries.flatMap((entry) => {
    const message = answerOf(entry);
    return message?.api === RUNTIME_API ? [message] : [];
  });
  const completed = replies.filter((message) => !failed(message));
  const newest = replies.at(-1);
  const last = completed.at(-1);
  // Some CLIs report only a size, as an input count. A cache rate of 0% would be false.
  const reportsCache = last && (last.usage.output || last.usage.cacheRead || last.usage.cacheWrite);
  const renewal = entries.find((entry) => SessionRenewedEntry.is(entry) && entry.data.firstKept === cli.since);
  return {
    refreshedAt: renewal && SessionRenewedEntry.is(renewal) ? renewal.data.timestamp : null,
    counted: { unit: "reply", count: completed.length },
    runtime: { name: cli.name },
    model,
    context: { usedTokens: cli.tokens, limitTokens, estimated: !newest || !hasTokens(newest.usage), parts: null },
    cache: { lastRequest: reportsCache ? cacheCounts([last]) : null, all: null },
    // The runtime stores 0 for a cost that a CLI did not report.
    cost: completed.length
      ? { unknown: replies.some(({ usage }) => hasTokens(usage) && usage.cost.total > 0) ? "partly_reported" : "not_reported" }
      : null,
  };
}

export function contextDetails(view: View, facts: ContextFacts): AgentContextDetails {
  if (facts.cli) return cliDetails(view, facts, facts.cli);
  const refresh = view.head && CompactionEntry.is(view.head) ? view.head : undefined;
  const start = Math.max(refresh?.id ?? 0, facts.forkedAt ?? 0) as EntryId | 0;
  const requests = requestsOf(view.entries, start);
  const last = [...requests].reverse().find(({ message }) => !failed(message));
  const estimates = estimateParts(view.entries.slice(0, last?.index), view.contributions);
  const usage = last?.message.usage;
  const usedTokens = usage ? usage.input + usage.cacheRead + usage.cacheWrite : sum(estimates);
  return {
    refreshedAt: refresh && refresh.id === start ? refresh.model?.[0]?.timestamp ?? null : null,
    counted: { unit: "request", count: requests.length },
    model: facts.model,
    context: {
      usedTokens, limitTokens: facts.limitTokens, estimated: !last,
      parts: last ? scaleParts(estimates, usedTokens) : estimates,
    },
    cache: {
      lastRequest: last ? cacheCounts([last.message]) : null,
      all: requests.length ? cacheCounts(requests.map(({ message }) => message)) : null,
    },
    cost: costOf(requests, last),
  };
}
