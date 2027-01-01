import { AssistantEntry, CompactionEntry, ToolResultEntry, type EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { contextDetails, type ContextFacts } from "./context-details.js";
import { ChildDigestEntry, InputEntry, RUNTIME_API, ThreadNoteEntry, ThreadSeedEntry } from "./state.js";

type Usage = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: [number, number, number, number]; total?: number };

/** `tokens` tokens of text: pi-ai estimates 3.5 characters for each token. */
const text = (tokens: number) => "x".repeat(tokens * 3.5);

function entry(id: number, kind: string, message: object, more: object = {}) {
  return { id, conversationId: "c", kind, model: [message], ...more } as unknown as EntryRecord;
}
const user = (id: number, content: string | object[], kind: string = InputEntry.kind, more?: object) =>
  entry(id, kind, { role: "user", content, timestamp: id * 1000 }, more);
const toolResult = (id: number, content: string) =>
  entry(id, ToolResultEntry.kind, { role: "toolResult", toolCallId: "t" + id, toolName: "lookup", content: [{ type: "text", text: content }], details: { big: text(900) }, isError: false });
function answer(id: number, content: string, usage: Usage = {}, more: { stopReason?: string; api?: string } = {}) {
  const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost: [a, b, c, d] = [0, 0, 0, 0], total = 0 } = usage;
  return entry(id, AssistantEntry.kind, {
    role: "assistant", api: "faux", stopReason: "stop", content: [{ type: "text", text: content }], ...more,
    usage: { input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite, cost: { input: a, output: b, cacheRead: c, cacheWrite: d, total } },
  });
}

/** The view of a context: a head marker is first, and each entry gives its messages. */
function view(entries: EntryRecord[], head?: EntryRecord) {
  const active = head ? [head, ...entries] : entries;
  return { head, entries: active, contributions: active.map((item) => item.model?.filter((message) => message.role !== "assistant" || !["error", "aborted", "deferred"].includes(message.stopReason)) ?? []) };
}

const pi: ContextFacts = { model: { id: "fixture", contextWindow: 7000 }, limitTokens: 5000 };

describe("context parts", () => {
  it("puts each message in one part and scales the parts to the tokens of the last request", () => {
    // [{"name":"lookup","description":"d...","parameters":{}}] is 70 characters, so 20 tokens.
    const tool = { name: "lookup", description: "d".repeat(18), parameters: {} };
    const details = contextDetails(view([
      entry(1, "pi.system", { role: "system", content: "", sections: { base: text(10) }, toolsAdded: [tool] }),
      user(2, text(30), ThreadSeedEntry.kind),
      user(3, text(5), ThreadNoteEntry.kind),
      user(4, text(5), ChildDigestEntry.kind),
      user(5, text(50)),
      answer(6, text(60), { input: 100 }),
      toolResult(7, text(70)),
      answer(8, text(999), { input: 100, cacheRead: 300, cacheWrite: 100, output: 7 }),
      user(9, text(400)),
    ]), pi);
    // Estimates 10, 20, 40, 50, 60, 70 are 250 tokens. The provider counts 500, so each part doubles.
    expect(details.context).toEqual({
      usedTokens: 500, limitTokens: 5000, estimated: false,
      parts: { instructions: 20, tools: 40, summary: 80, user: 100, assistant: 120, toolResults: 140 },
    });
    expect(details.model).toEqual({ id: "fixture", contextWindow: 7000 });
  });

  it("gives the rounding rest to the largest parts", () => {
    const details = contextDetails(view([
      user(1, text(1), ThreadSeedEntry.kind), user(2, text(3)), answer(3, text(2)),
      answer(4, "", { input: 100 }),
    ]), pi);
    // 100 * 1/6, 3/6 and 2/6 are 16.6, 50 and 33.3.
    expect(details.context.parts).toEqual({ instructions: 0, tools: 0, summary: 16, user: 51, assistant: 33, toolResults: 0 });
  });
});

describe("cache and cost", () => {
  const first = { input: 100, output: 10, cacheRead: 0, cacheWrite: 200, cost: [1, 2, 0, 3] as [number, number, number, number] };
  const second = { input: 20, output: 30, cacheRead: 300, cacheWrite: 40, cost: [4, 5, 6, 7] as [number, number, number, number], total: 999 };
  const third = { input: 5, output: 6, cacheRead: 360, cacheWrite: 7, cost: [8, 9, 10, 11] as [number, number, number, number] };

  it("sums the requests, and tells the last reply from the last request", () => {
    const details = contextDetails(view([
      user(1, "first"), answer(2, "a", first),
      user(3, "second"), answer(4, "b", second), toolResult(5, "r"), answer(6, "c", third),
      toolResult(7, "r"), answer(8, "d", { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, cost: [0.5, 0.5, 0.5, 0.5] }),
    ]), pi);
    expect(details.counted).toEqual({ unit: "request", count: 4 });
    expect(details.cache).toEqual({
      lastRequest: { read: 2, write: 3, input: 1 },
      all: { read: 662, write: 250, input: 126 },
    });
    // The four stored parts make a cost. The `total` of a provider (999) does not count.
    expect(details.cost).toEqual({
      total: 68, input: 13.5, output: 16.5, cacheRead: 16.5, cacheWrite: 21.5,
      lastReply: { requests: 3, total: 62 }, lastRequest: 2,
    });
  });

  it("counts a failed or stopped request, but never as the last request", () => {
    const details = contextDetails(view([
      user(1, "first"), answer(2, "a", first),
      user(3, "second"), answer(4, "b", second, { stopReason: "error" }),
      answer(5, "b", third, { stopReason: "aborted" }), answer(6, "", {}, { stopReason: "error" }),
    ]), pi);
    expect(details.counted.count).toBe(3);
    expect(details.context.usedTokens).toBe(300);
    expect(details.cache).toEqual({ lastRequest: { read: 0, write: 200, input: 100 }, all: { read: 660, write: 247, input: 125 } });
    expect(details.cost).toMatchObject({ total: 66, lastReply: { requests: 1, total: 6 }, lastRequest: 6 });
  });

  it("shows the newest reply when no request gave an answer", () => {
    const details = contextDetails(view([user(1, "first"), answer(2, "b", second, { stopReason: "error" })]), pi);
    expect(details.cost).toMatchObject({ total: 22, lastReply: { requests: 1, total: 22 }, lastRequest: null });
    expect(details.cache.lastRequest).toBeNull();
    expect(details.context.estimated).toBe(true);
  });
});

describe("the period", () => {
  const spent = (tokens: number, price: number): Usage => ({ input: tokens, cost: [price, 0, 0, 0] });
  const compaction = (id: number) => user(id, text(20), CompactionEntry.kind, { head: 2 });

  it("starts at the memory refresh: kept messages count in the parts, not in cache and cost", () => {
    const details = contextDetails(view([
      user(2, text(30)), answer(3, text(50), spent(900, 9)),
      user(11, text(10)), answer(12, "", spent(200, 2)),
    ], compaction(10)), pi);
    expect(details.refreshedAt).toBe(10_000);
    expect(details.counted.count).toBe(1);
    expect(details.cost).toMatchObject({ total: 2 });
    // Summary 20, kept 30 and 50, and the new message 10: 110 tokens, scaled to 200.
    expect(details.context.parts).toMatchObject({ summary: 36, user: 73, assistant: 91 });
  });

  it("is an estimate right after a refresh", () => {
    const details = contextDetails(view([user(2, text(30)), answer(3, text(50), spent(900, 9))], compaction(10)), pi);
    expect(details.context).toEqual({
      usedTokens: 100, limitTokens: 5000, estimated: true,
      parts: { instructions: 0, tools: 0, summary: 20, user: 30, assistant: 50, toolResults: 0 },
    });
    expect(details.counted.count).toBe(0);
    expect(details.cache).toEqual({ lastRequest: null, all: null });
    expect(details.cost).toBeNull();
  });

  it("starts at the fork point of a thread that is later than the refresh", () => {
    const details = contextDetails(view([
      user(2, "main"), answer(11, "main", spent(900, 9)), user(12, "thread"), answer(13, "", spent(200, 2)),
    ], compaction(10)), { ...pi, forkedAt: 11 as never });
    expect(details.refreshedAt).toBeNull();
    expect(details.counted.count).toBe(1);
    expect(details.cost).toMatchObject({ total: 2 });
  });

  it("leaves out the replies of a CLI runtime", () => {
    const details = contextDetails(view([user(1, "a"), answer(2, "b", spent(900, 0), { api: RUNTIME_API }), user(3, "c"), answer(4, "d", spent(200, 2))]), pi);
    expect(details.counted.count).toBe(1);
    expect(details.cost).toMatchObject({ total: 2 });
  });

  it("gives no cost when one request has no list price", () => {
    const details = contextDetails(view([user(1, "a"), answer(2, "b", spent(9, 0)), user(3, "c"), answer(4, "d", spent(200, 2))]), pi);
    expect(details.cost).toEqual({ unknown: "no_price" });
    expect(details.cache.all).toEqual({ read: 0, write: 0, input: 209 });
  });

  it("counts an image as a fixed size, never as its base64 text", () => {
    const image = { type: "image", mimeType: "image/png", data: "A".repeat(1_400_000) };
    const details = contextDetails(view([user(1, [image])]), pi);
    expect(details.context.usedTokens).toBe(1372);
  });

  it("gives zeros for a chat with no messages", () => {
    const details = contextDetails(view([]), pi);
    expect(details.context).toMatchObject({ usedTokens: 0, estimated: true });
    expect(details.cost).toBeNull();
  });
});
