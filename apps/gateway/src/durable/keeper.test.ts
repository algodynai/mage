import type { ConversationId, EntryId, Harness } from "@earendil-works/pi-durable";
import { afterEach, expect, it, vi } from "vitest";
import { emptyMemory } from "./memory.js";
import type { DurableFeed } from "./feed.js";
import { MemoryKeeper } from "./keeper.js";
import { MaintenanceCompletion } from "../maintenance/completion.js";

const configState = vi.hoisted(() => ({ maintenance: true, sdk: undefined as string | undefined, name: undefined as string | undefined }));
vi.mock("../config/index.js", () => ({
  loadConfig: () => configState.maintenance ? { maintenance: { provider: "acme", model: "small" } } : {},
  getAgent: () => configState.sdk || configState.name
    ? { name: configState.name, sdk: configState.sdk, model: { provider: "acme", model: "small" } } : undefined,
}));

afterEach(() => {
  vi.restoreAllMocks();
  configState.maintenance = true;
  configState.sdk = undefined;
  configState.name = undefined;
});

it("keeper batch line: a room-readability failure after the batch is read logs one failed line with the attempted range", async () => {
  const memory = emptyMemory();
  memory.sources = { 7: { through: 4 as EntryId, last: 10 as EntryId, name: "Thread" } };
  const harness = {
    snapshot: async () => memory,
    conversation: async () => ({}),
    commit: async () => { throw new Error("unexpected commit"); },
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      yield { through: 10, toolResults: [], messages: [
        { id: "m_8", role: "user", text: "Count the pears.", source: 7, sourceName: "Thread" },
        { id: "m_9", role: "assistant", text: "Four pears.", source: 7, sourceName: "Thread" },
      ] };
    },
  } as unknown as DurableFeed;
  // The first check (choosing what to read) passes; the per-batch filter throws.
  let checks = 0;
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => undefined }, "pilot", { turns: 1 }, () => {
    if (checks++ === 0) return true;
    throw new Error("room lookup failed");
  });
  const complete = vi.spyOn(MaintenanceCompletion, "complete");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    keeper.noteSource("room:r1", 7 as ConversationId, 10 as EntryId);
    await vi.waitFor(() => expect(log.mock.calls.length).toBeGreaterThan(0));
    const lines = log.mock.calls.map(([line]) => JSON.parse(String(line))).filter((line) => line.msg === "Durable memory keeper batch");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      outcome: "failed", phase: "read", failureKind: "internal", key: "room:r1", model: "acme/small",
      sources: [{ id: 7, from: 5, through: 10 }], added: [], resolved: [], dropped: [], notesChanged: 0,
    });
    expect(complete).not.toHaveBeenCalled();
  } finally {
    keeper.close();
  }
});

it("keeper batch line: an empty room batch whose cursor commit rejects logs a failed line with the model", async () => {
  const memory = emptyMemory();
  memory.sources = { 7: { through: 4 as EntryId, last: 10 as EntryId, name: "Thread" } };
  const harness = {
    snapshot: async () => memory,
    conversation: async () => ({}),
    commit: async () => { throw new Error("commit failed"); },
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      yield { through: 10, toolResults: [], messages: [
        { id: "m_8", role: "user", text: "Count the pears.", source: 7, sourceName: "Thread" },
      ] };
    },
  } as unknown as DurableFeed;
  // The first check (choosing what to read) passes; the per-batch filter drops every entry.
  let checks = 0;
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => undefined }, "pilot", { turns: 1 }, () => checks++ === 0);
  const complete = vi.spyOn(MaintenanceCompletion, "complete");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    keeper.noteSource("room:r1", 7 as ConversationId, 10 as EntryId);
    await vi.waitFor(() => expect(log.mock.calls.length).toBeGreaterThan(0));
    const lines = log.mock.calls.map(([line]) => JSON.parse(String(line))).filter((line) => line.msg === "Durable memory keeper batch");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ outcome: "failed", phase: "commit", failureKind: "internal", model: "acme/small" });
    expect(complete).not.toHaveBeenCalled();
  } finally {
    keeper.close();
  }
});

function teamDigestKeeper(key: string, memory: ReturnType<typeof emptyMemory>, readTeamOutcomes: ConstructorParameters<typeof MemoryKeeper>[6]) {
  const commits: ReturnType<typeof emptyMemory>[] = [];
  const harness = {
    snapshot: async () => structuredClone(memory),
    conversation: async () => ({}),
    commit: async (fn: (tx: unknown) => Promise<void>) => {
      const doc = structuredClone(memory);
      await fn({ doc: async () => doc });
      Object.assign(memory, doc);
      commits.push(doc);
    },
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      yield { through: 10, toolResults: [], messages: [
        { id: "m_9", role: "user", text: "Anything new on the nightly sync?" },
        { id: "m_10", role: "assistant", text: "Still waiting." },
      ] };
    },
  } as unknown as DurableFeed;
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => ({ contextWindow: 32_000, maxTokens: 4_000 }) } as never,
    "pilot", { turns: 1 }, () => true, readTeamOutcomes);
  keeper.noteTurn(key, 1 as ConversationId, 10 as EntryId);
  return { keeper, commits };
}

const openLoop = () => {
  const memory = emptyMemory();
  memory.topics = [{ id: "t1", kind: "open", title: "Nightly sync", note: "Waiting for it to finish.", refs: [] }];
  // These tests cover team digests, not hygiene. A fresh hygieneAt keeps the daily pass out.
  memory.hygieneAt = Date.now();
  return memory;
};

it("team outcomes: an open loop gets the digests, the loop closes and the watermark advances in the same commit", async () => {
  const read = vi.fn(async () => ({ outcomes: [{ sourceName: "Nightly sync", text: "Nightly sync completed: all green.", at: 5_000 }], through: 5_000 }));
  const complete = vi.spyOn(MaintenanceCompletion, "complete")
    .mockResolvedValue('{"topics":[{"id":"t1","note":"done","dropped":true}],"drift":[]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = openLoop();
  const { keeper, commits } = teamDigestKeeper("user:u1", memory, read);
  try {
    await vi.waitFor(() => expect(commits).toHaveLength(1));
    expect(read).toHaveBeenCalledTimes(1);
    const [owner, since, maxBytes] = read.mock.calls[0] as unknown as [string, number, number];
    expect(owner).toBe("u1");
    expect(since).toBeGreaterThan(Date.now() - 24 * 3_600_000 - 5_000);
    expect(since).toBeLessThanOrEqual(Date.now() - 24 * 3_600_000 + 5_000);
    const call = complete.mock.calls[0]![0];
    const prompt = JSON.parse(call.prompt);
    expect(prompt.recentTeamOutcomes).toEqual([{ sourceName: "Nightly sync", text: "Nightly sync completed: all green.", at: 5_000 }]);
    expect(call.system).toContain("recentTeamOutcomes");
    expect(Buffer.byteLength(call.prompt)).toBeLessThanOrEqual(maxBytes * 8);
    expect(commits[0]!.topics).toEqual([]);
    expect(commits[0]!.teamDigestsThrough).toBe(5_000);
  } finally {
    keeper.close();
  }
});

it("team outcomes: a failed completion leaves the watermark unchanged", async () => {
  const read = vi.fn(async () => ({ outcomes: [{ sourceName: "Nightly sync", text: "completed", at: 5_000 }], through: 5_000 }));
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue(null);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const memory = openLoop();
  const { keeper, commits } = teamDigestKeeper("user:u1", memory, read);
  try {
    await vi.waitFor(() => expect(complete).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(commits).toHaveLength(0);
    expect(memory.teamDigestsThrough).toBeUndefined();
  } finally {
    keeper.close();
  }
});

const FIXED_NOW = Date.parse("2026-12-20T12:00:00.000Z");

function promptKeeper(memory: ReturnType<typeof emptyMemory>) {
  const commits: ReturnType<typeof emptyMemory>[] = [];
  const harness = {
    snapshot: async () => structuredClone(memory),
    conversation: async () => ({}),
    commit: async (fn: (tx: unknown) => Promise<void>) => {
      const doc = structuredClone(memory);
      await fn({ doc: async () => doc });
      Object.assign(memory, doc);
      commits.push(doc);
    },
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      yield { through: 10, toolResults: [], messages: [
        { id: "m_9", role: "user", text: "Anything new?" },
        { id: "m_10", role: "assistant", text: "Still waiting." },
      ] };
    },
  } as unknown as DurableFeed;
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => ({ contextWindow: 32_000, maxTokens: 4_000 }) } as never,
    "pilot", { turns: 1, now: () => FIXED_NOW }, () => true);
  keeper.noteTurn("user:u1", 1 as ConversationId, 10 as EntryId);
  return { keeper, commits };
}

it("prompt: now and topic dates reach the model and offers are not open loops", async () => {
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = emptyMemory();
  memory.topics = [{ id: "t1", kind: "open", title: "Gate", note: "Waiting.", refs: [], createdAt: Date.parse("2026-11-01T00:00:00.000Z"), updatedAt: Date.parse("2026-12-01T00:00:00.000Z") }];
  memory.hygieneAt = FIXED_NOW;
  const { keeper, commits } = promptKeeper(memory);
  try {
    await vi.waitFor(() => expect(commits.length).toBeGreaterThan(0));
    const call = complete.mock.calls[0]![0];
    const prompt = JSON.parse(call.prompt);
    expect(prompt.now).toBe("2026-12-20T12:00:00.000Z");
    expect(prompt.topics).toEqual([{ id: "t1", kind: "open", title: "Gate", note: "Waiting.", refs: [], updatedAt: "2026-12-01" }]);
    expect(call.system).toContain("unless the user accepts");
  } finally {
    keeper.close();
  }
});

it("cursor clamp: a replayed batch never rewinds the stored main cursor", async () => {
  vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = emptyMemory();
  memory.through = 8 as EntryId;
  memory.hygieneAt = FIXED_NOW;
  const harness = {
    snapshot: async () => structuredClone(memory),
    conversation: async () => ({}),
    commit: async (fn: (tx: unknown) => Promise<void>) => {
      const doc = structuredClone(memory);
      doc.through = 12 as EntryId;
      await fn({ doc: async () => doc });
      Object.assign(memory, doc);
    },
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      yield { through: 10, toolResults: [], messages: [
        { id: "m_9", role: "user", text: "Anything new?" },
        { id: "m_10", role: "assistant", text: "Still waiting." },
      ] };
    },
  } as unknown as DurableFeed;
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => ({ contextWindow: 32_000, maxTokens: 4_000 }) } as never,
    "pilot", { turns: 1, now: () => FIXED_NOW }, () => true);
  keeper.noteTurn("user:u1", 1 as ConversationId, 10 as EntryId);
  try {
    await vi.waitFor(() => expect(memory.through).toBe(12 as EntryId));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(memory.through).toBe(12 as EntryId);
  } finally {
    keeper.close();
  }
});

function manualKeeper(memory: ReturnType<typeof emptyMemory>, batches: unknown[][]) {
  const commits: ReturnType<typeof emptyMemory>[] = [];
  const harness = {
    snapshot: async () => structuredClone(memory),
    conversation: async () => ({}),
    commit: async (fn: (tx: unknown) => Promise<void>) => {
      const doc = structuredClone(memory);
      await fn({ doc: async () => doc });
      Object.assign(memory, doc);
      commits.push(doc);
    },
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      for (const messages of batches) yield { through: 10, toolResults: [], messages };
    },
  } as unknown as DurableFeed;
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => ({ contextWindow: 32_000, maxTokens: 4_000 }) } as never,
    "pilot", { turns: 1, now: () => FIXED_NOW }, () => true);
  return { keeper, commits, memory };
}

const turnMessages = (text: string) => [
  { id: "m_9", role: "user", text },
  { id: "m_10", role: "assistant", text: "Noted." },
];

it("dry run: proposed changes carry across batches and nothing is committed", async () => {
  const first = turnMessages("x".repeat(9_000));
  const second = turnMessages("y".repeat(9_000));
  const complete = vi.spyOn(MaintenanceCompletion, "complete")
    .mockResolvedValueOnce('{"topics":[{"kind":"open","title":"Gate","note":"Waiting."}],"drift":[]}')
    .mockResolvedValueOnce('{"topics":[{"id":"t_1","note":"Still waiting."}],"drift":[]}')
    .mockResolvedValueOnce('{"topics":[],"drift":[]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { keeper, commits, memory } = manualKeeper(emptyMemory(), [first, second]);
  try {
    const report = await keeper.runManual({
      key: "user:u1", main: { id: 1 as ConversationId, last: 10 as EntryId }, pending: [], mode: "dry",
    });
    expect(report.status).toBe("ok");
    expect(report.dryRun).toBe(true);
    expect(report.batches).toHaveLength(2);
    expect(report.changes.added).toEqual([{ id: "t_1", kind: "open", title: "Gate", note: "Still waiting." }]);
    expect(commits).toHaveLength(0);
    expect(memory.topics).toEqual([]);
    expect(memory.through).toBeNull();
    const secondPrompt = JSON.parse(complete.mock.calls[1]![0].prompt);
    expect(secondPrompt.topics).toMatchObject([{ id: "t_1", title: "Gate", note: "Waiting." }]);
  } finally {
    keeper.close();
  }
});

it("hygiene: only open-loop drops apply, decisions and new topics in the reply are ignored", async () => {
  vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue(JSON.stringify({ topics: [
    { id: "t1", dropped: true, note: "Settled by the decision." },
    { id: "t2", dropped: true, note: "Drop the decision." },
    { id: "t1", resolved: true, note: "Resolve instead." },
    { kind: "open", title: "Sneaky", note: "New loop." },
    { id: "t2", note: "Edit the decision." },
    { id: "t2", kind: "digest", note: "Move the decision." },
    { id: "t2", waitsOn: "user", question: "Which fix?" },
    { id: "t3", note: "Edit the digest." },
  ], drift: [{ note: "Drift." }] }));
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = emptyMemory();
  memory.topics = [
    { id: "t1", kind: "open", title: "Old loop", note: "Settled later.", refs: [] },
    { id: "t2", kind: "decision", title: "Fix merged", note: "The fix merged.", refs: [] },
    { id: "t3", kind: "digest", title: "Ideas", note: "Old ideas.", refs: [] },
  ];
  memory.hygieneAt = FIXED_NOW - 25 * 3_600_000;
  const { keeper, memory: stored } = manualKeeper(memory, []);
  try {
    const report = await keeper.runManual({ key: "user:u1", pending: [], mode: "dry", hygieneForce: true });
    expect(report.hygiene).toEqual({ outcome: "committed" });
    expect(report.changes.dropped).toEqual([{ id: "t1", title: "Old loop" }]);
    expect(report.changes.added).toEqual([]);
    expect(report.changes.resolved).toEqual([]);
    expect(report.changes.edited).toEqual([]);
    expect(stored.topics).toHaveLength(3);
  } finally {
    keeper.close();
  }
});

it("hygiene: a live empty pass stamps hygieneAt and leaves undated kept topics undated", async () => {
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = emptyMemory();
  memory.topics = [{ id: "t1", kind: "open", title: "Real loop", note: "Waiting on the user.", refs: [] }];
  const { keeper, memory: stored } = manualKeeper(memory, []);
  try {
    const report = await keeper.runManual({ key: "user:u1", pending: [], mode: "live", hygieneForce: true });
    expect(report.hygiene).toEqual({ outcome: "committed" });
    expect(stored.hygieneAt).toBe(FIXED_NOW);
    expect(stored.topics[0]).not.toHaveProperty("updatedAt");
    const prompt = JSON.parse(complete.mock.calls.at(-1)![0].prompt);
    expect(prompt.now).toBe("2026-12-20T12:00:00.000Z");
    expect(prompt.messages).toBeUndefined();
  } finally {
    keeper.close();
  }
});

it("hygiene: the daily check does not tag a loop that had a close-or-keep question", async () => {
  const tag = (id: string) => ({ id, waitsOn: "Sam Rivera", question: "Which gate opens?" });
  vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue(JSON.stringify({ topics: [tag("t1"), tag("t2")], drift: [] }));
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = emptyMemory();
  const gate = { kind: "open" as const, title: "Gate", note: "Sam Rivera picks the gate.", refs: [] };
  memory.topics = [{ id: "t1", ...gate, closeOrKeep: true }, { id: "t2", ...gate }];
  const { keeper, memory: stored } = manualKeeper(memory, []);
  try {
    await keeper.runManual({ key: "user:u1", pending: [], mode: "live", hygieneForce: true });
    expect(Object.fromEntries(stored.topics.map(({ id, waitsOn }) => [id, waitsOn]))).toEqual({ t1: undefined, t2: "Sam Rivera" });
  } finally {
    keeper.close();
  }
});

it("no work: nothing unread and hygiene not due returns no_work without a completion", async () => {
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  const memory = emptyMemory();
  memory.topics = [{ id: "t1", kind: "open", title: "Real loop", note: "Waiting.", refs: [] }];
  memory.hygieneAt = FIXED_NOW;
  const { keeper } = manualKeeper(memory, []);
  try {
    const report = await keeper.runManual({ key: "user:u1", pending: [], mode: "dry" });
    expect(report.status).toBe("no_work");
    expect(complete).not.toHaveBeenCalled();
  } finally {
    keeper.close();
  }
});

it("hygiene failure after a committed batch fails the run but keeps the batch report", async () => {
  vi.spyOn(MaintenanceCompletion, "complete")
    .mockResolvedValueOnce('{"topics":[],"drift":[]}')
    .mockResolvedValueOnce("not json");
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = emptyMemory();
  memory.topics = [{ id: "t1", kind: "open", title: "Real loop", note: "Waiting.", refs: [] }];
  const { keeper } = manualKeeper(memory, [turnMessages("Hello.")]);
  try {
    const report = await keeper.runManual({
      key: "user:u1", main: { id: 1 as ConversationId, last: 10 as EntryId }, pending: [], mode: "dry", hygieneForce: true,
    });
    expect(report.status).toBe("failed");
    expect(report.phase).toBe("result");
    expect(report.failureKind).toBe("parse");
    expect(report.hygiene).toEqual({ outcome: "failed", failureKind: "parse" });
    expect(report.batches).toMatchObject([{ outcome: "committed" }]);
  } finally {
    keeper.close();
  }
});

it("no work: a forced hygiene pass with no open loops still reports no_work", async () => {
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  const { keeper } = manualKeeper(emptyMemory(), []);
  try {
    const report = await keeper.runManual({ key: "user:u1", pending: [], mode: "dry", hygieneForce: true });
    expect(report.status).toBe("no_work");
    expect(report.hygiene).toBeUndefined();
    expect(complete).not.toHaveBeenCalled();
  } finally {
    keeper.close();
  }
});

it("unavailable: a non-Pi agent with no maintenance config reports unavailable", async () => {
  configState.maintenance = false;
  configState.sdk = "echo";
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  const { keeper } = manualKeeper(emptyMemory(), [turnMessages("Hello.")]);
  try {
    const report = await keeper.runManual({
      key: "user:u1", main: { id: 1 as ConversationId, last: 10 as EntryId }, pending: [], mode: "dry",
    });
    expect(report.status).toBe("unavailable");
    expect(complete).not.toHaveBeenCalled();
  } finally {
    keeper.close();
  }
});

it("manual room run: a source the caller may no longer read is skipped without a completion", async () => {
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const memory = emptyMemory();
  memory.sources = { 7: { through: 4 as EntryId, last: 10 as EntryId, name: "Thread" } };
  memory.hygieneAt = FIXED_NOW;
  const commits: ReturnType<typeof emptyMemory>[] = [];
  const harness = {
    snapshot: async () => structuredClone(memory),
    conversation: async () => ({}),
    commit: async (fn: (tx: unknown) => Promise<void>) => {
      const doc = structuredClone(memory);
      await fn({ doc: async () => doc });
      Object.assign(memory, doc);
      commits.push(doc);
    },
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      yield { through: 10, toolResults: [], messages: [
        { id: "m_8", role: "user", text: "Secret room thread.", source: 7, sourceName: "Thread" },
        { id: "m_9", role: "assistant", text: "Hidden reply.", source: 7, sourceName: "Thread" },
      ] };
    },
  } as unknown as DurableFeed;
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => ({ contextWindow: 32_000, maxTokens: 4_000 }) } as never,
    "pilot", { turns: 1, now: () => FIXED_NOW }, () => false);
  try {
    const report = await keeper.runManual({
      key: "room:r1", pending: [[7 as ConversationId, 10 as EntryId]], mode: "dry",
    });
    expect(report.status).toBe("ok");
    expect(report.batches).toMatchObject([{ outcome: "skipped_empty", sources: [{ id: 7, from: 5, through: 10 }] }]);
    expect(complete).not.toHaveBeenCalled();
    expect(commits).toHaveLength(0);
    expect(memory.sources?.[7]?.through).toBe(4 as EntryId);
  } finally {
    keeper.close();
  }
});

it.each([
  ["a user with no open loop", "user:u1", () => emptyMemory()],
  ["a room", "room:r1", openLoop],
  ["a shared parent", "shared:7", openLoop],
])("team outcomes: %s never reads digests and keeps the old prompt", async (_name, key, make) => {
  const read = vi.fn(async () => ({ outcomes: [{ sourceName: "Nightly sync", text: "completed", at: 5_000 }], through: 5_000 }));
  const complete = vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[],"drift":[]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { keeper, commits } = teamDigestKeeper(key, make(), read);
  try {
    await vi.waitFor(() => expect(commits).toHaveLength(1));
    expect(read).not.toHaveBeenCalled();
    expect(complete.mock.calls[0]![0].prompt).not.toContain("recentTeamOutcomes");
    expect(complete.mock.calls[0]![0].system).not.toContain("recentTeamOutcomes");
    expect(commits[0]!.teamDigestsThrough).toBeUndefined();
  } finally {
    keeper.close();
  }
});

const NOW = Date.parse("2027-01-04T12:00:00.000Z");
const gateLoop = {
  id: "t_1", kind: "open" as const, title: "Gate", note: "Work stopped.", refs: [], updatedAt: NOW,
  waitsOn: "user", question: "Which gate do we use?", due: "2027-01-08",
};

/** One manual run over one invented exchange, with scripted completions. */
async function keeperRun(input: {
  memory: ReturnType<typeof emptyMemory>; replies: string[]; openQuestions?: () => Promise<string[]>; dryRun?: boolean; key?: string;
}) {
  const memory = input.memory;
  const harness = {
    snapshot: async () => structuredClone(memory),
    conversation: async () => ({}),
    commit: async (change: (tx: unknown) => Promise<void>) => change({ doc: async () => memory }),
  } as unknown as Harness;
  const feed = {
    async *memoryBatches() {
      yield { through: 10, toolResults: [], messages: [
        { id: "m_8", role: "user", text: "The south gate is built." },
        { id: "m_9", role: "assistant", text: "Good. That is done." },
      ] };
    },
  } as unknown as DurableFeed;
  const calls: { system: string; prompt: Record<string, unknown> }[] = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(MaintenanceCompletion, "complete").mockImplementation(async ({ system, prompt }) => {
    calls.push({ system: system!, prompt: JSON.parse(prompt) });
    return input.replies[calls.length - 1] ?? '{"topics":[]}';
  });
  const keeper = new MemoryKeeper(harness, feed, { getModel: () => undefined }, "pilot", { now: () => NOW }, () => true, undefined,
    input.openQuestions && (() => input.openQuestions!()));
  try {
    const report = await keeper.runManual({
      key: input.key ?? "user:local", main: { id: 1 as ConversationId, last: 10 as EntryId }, pending: [],
      mode: input.dryRun ? "dry" : "live", hygieneForce: true,
    });
    return { report, calls, memory };
  } finally {
    keeper.close();
  }
}

const withGate = () => ({ ...emptyMemory(), hygieneAt: NOW, topics: [{ ...gateLoop }] });

it("shows the stored waiting fields and the open questions to the keeper, within the prompt budget", async () => {
  const questions = Array.from({ length: 80 }, (_, i) => `Question ${i}: ` + "z".repeat(200));
  const { calls } = await keeperRun({ memory: withGate(), replies: [], openQuestions: async () => questions });
  const [batch] = calls;
  expect(batch!.prompt.topics).toMatchObject([{ id: "t_1", waitsOn: "user", question: "Which gate do we use?", due: "2027-01-08" }]);
  const shown = batch!.prompt.openQuestions as string[];
  // An eighth of the prompt budget of the default 8,000 token context holds two of these, not three.
  expect(shown).toEqual(questions.slice(0, 2));
  expect(batch!.system).toContain("openQuestions");
});

it("keeps maintaining memory when the open questions cannot be read", async () => {
  const { calls, report } = await keeperRun({
    memory: withGate(), replies: [], openQuestions: async () => { throw new Error("unreadable"); },
  });
  expect(report.status).toBe("ok");
  expect(calls[0]!.prompt).not.toHaveProperty("openQuestions");
});

it.each([["a normal batch", 0], ["the daily check", 1]])("closes a finished loop with the reason in %s", async (_name, call) => {
  const replies = ['{"topics":[]}', '{"topics":[]}'];
  replies[call] = '{"topics":[{"id":"t_1","dropped":true,"note":"The south gate is built."}]}';
  const { memory, report } = await keeperRun({ memory: withGate(), replies });
  expect(report.changes.dropped).toEqual([{ id: "t_1", title: "Gate" }]);
  expect(memory.topics).toEqual([]);
  expect(memory.closed).toEqual([{ ...gateLoop, closed: { by: "keeper", at: NOW, reason: "The south gate is built." } }]);
});

it("saves no record on a dry run", async () => {
  const { memory, report } = await keeperRun({
    memory: withGate(), replies: ['{"topics":[{"id":"t_1","dropped":true,"note":"Built."}]}'], dryRun: true,
  });
  expect(report.changes.dropped).toEqual([{ id: "t_1", title: "Gate" }]);
  expect(memory).toEqual(withGate());
});

it("leaves a loop without a date undated and has no age rule in the daily check", async () => {
  const stored = { id: "t_1", kind: "open" as const, title: "Gate", note: "Work stopped.", refs: [] };
  const { memory, calls } = await keeperRun({ memory: { ...emptyMemory(), topics: [stored] }, replies: [] });
  expect(memory.hygieneAt).toBe(NOW);
  expect(memory.topics).toEqual([stored]);
  const daily = calls[1]!.system;
  expect(daily).toContain("its own note says");
  expect(daily).not.toMatch(/14 days|updatedAt/);
});

it("gives the daily check the whole prompt budget, so that the end of a note stays visible", async () => {
  const note = "Waiting. ".repeat(40) + "Done.";
  const topics = Array.from({ length: 6 }, (_, i) => ({ id: "t_" + i, kind: "open" as const, title: "Gate " + i, note, refs: [] }));
  const { calls } = await keeperRun({ memory: { ...emptyMemory(), topics }, replies: [] });
  expect(calls[1]!.prompt.topics).toContainEqual(expect.objectContaining({ id: "t_5", note }));
});

it("clears the waiting fields from a reply without a note, and keeps the stored note", async () => {
  const { memory, report } = await keeperRun({ memory: withGate(), replies: ['{"topics":[{"id":"t_1","waitsOn":null,"question":null,"due":null}]}'] });
  expect(report.status).toBe("ok");
  expect(memory.topics).toEqual([
    { id: "t_1", kind: "open", title: "Gate", note: "Work stopped.", refs: [], updatedAt: NOW },
  ]);
});

const oldLoop = { id: "t_1", kind: "open" as const, title: "Gate", note: "Work waits for the user to pick a gate.", refs: [] };
const withLoop = (loop: ReturnType<typeof emptyMemory>["topics"][number]) => ({ ...emptyMemory(), topics: [{ ...loop }] });
/** A live run whose batch changes nothing and whose daily check replies with `topics`. */
const dailyCheck = (memory: ReturnType<typeof emptyMemory>, ...topics: object[]) =>
  keeperRun({ memory, replies: ['{"topics":[]}', JSON.stringify({ topics })] });

it.each([
  ["without a note", {}],
  ["with a note", { note: "Rewritten by the model." }],
])("daily check: tags an old loop from a reply %s, and keeps the stored text", async (_name, extra) => {
  const { memory, report } = await dailyCheck(withLoop(oldLoop),
    { id: "t_1", waitsOn: "user", question: "Which gate do we use?", due: "2027-02-01", ...extra });
  expect(report.status).toBe("ok");
  expect(memory.topics).toEqual([{ ...oldLoop, waitsOn: "user", question: "Which gate do we use?", updatedAt: NOW }]);
});

it.each([
  ["a tag without a question", oldLoop, { id: "t_1", waitsOn: "user" }],
  ["a tag with a blank question", oldLoop, { id: "t_1", waitsOn: "user", question: "  " }],
  ["a tag with a blank person", oldLoop, { id: "t_1", waitsOn: " ", question: "Which gate do we use?" }],
  ["a tag on a loop that already waits", { ...gateLoop }, { id: "t_1", waitsOn: "Robin", question: "Which fence?" }],
])("daily check: ignores %s", async (_name, loop, change) => {
  const { memory, report } = await dailyCheck(withLoop(loop), change);
  expect(report.status).toBe("ok");
  expect(memory.topics).toEqual([loop]);
});

it("daily check: moves a brainstorm to a digest with the same text, and closes the loop with the reason", async () => {
  const brainstorm = { ...gateLoop, title: "Garden ideas", note: "Robin and the agent still compare layouts." };
  const { memory, report } = await dailyCheck(withLoop(brainstorm), { id: "t_1", kind: "digest", note: "A discussion that goes on." });
  expect(report.status).toBe("ok");
  expect(memory.topics).toEqual([
    { id: "t_1", kind: "digest", title: "Garden ideas", note: "Robin and the agent still compare layouts.", refs: [], updatedAt: NOW },
  ]);
  expect(memory.closed).toEqual([{ ...brainstorm, closed: { by: "keeper", at: NOW, reason: "A discussion that goes on." } }]);
});

it("daily check: stores no drift and ignores a resolve", async () => {
  const { memory } = await keeperRun({ memory: withLoop(oldLoop), replies: ['{"topics":[]}',
    '{"topics":[{"id":"t_1","resolved":true,"note":"Resolve instead."}],"drift":[{"note":"Drift."}]}'] });
  expect(memory.topics).toEqual([oldLoop]);
  expect(memory.drift).toEqual([]);
});

it.each([
  ["its name", "Nova Gardener", "Nova Gardener"],
  ["its ID without a name", undefined, "pilot"],
])("room: both prompts tell the keeper about its own agent by %s", async (_name, configured, shown) => {
  configState.name = configured;
  const { calls } = await keeperRun({ memory: withLoop(oldLoop), replies: [], key: "room:r1" });
  expect(calls).toHaveLength(2);
  for (const { system } of calls) expect(system).toContain(shown);
});

it("private chat: no prompt has the room rule", async () => {
  configState.name = "Nova Gardener";
  const { calls } = await keeperRun({ memory: withLoop(oldLoop), replies: [] });
  expect(calls).toHaveLength(2);
  for (const { system } of calls) expect(system).not.toContain("Nova Gardener");
});

it("daily check: sees the open questions that the chat already lists", async () => {
  const { calls } = await keeperRun({ memory: withLoop(oldLoop), replies: [], openQuestions: async () => ["Which gate do we use?"] });
  expect(calls[1]!.prompt.openQuestions).toEqual(["Which gate do we use?"]);
  expect(calls[1]!.system).toContain("openQuestions");
});

it("daily check: a digest of a loop above the cap keeps the loop and records the close", async () => {
  // A reopen skips the cap, so a document can hold 13 open loops.
  const loops = Array.from({ length: 13 }, (_, i) => ({ id: "t_" + (i + 1), kind: "open" as const, title: "Gate " + (i + 1), note: "Ideas go on.", refs: [] }));
  vi.spyOn(MaintenanceCompletion, "complete").mockResolvedValue('{"topics":[{"id":"t_13","kind":"digest","note":"A discussion that goes on."}]}');
  vi.spyOn(console, "log").mockImplementation(() => {});
  const { keeper, memory } = manualKeeper({ ...emptyMemory(), topics: loops }, []);
  try {
    await keeper.runManual({ key: "user:u1", pending: [], mode: "live", hygieneForce: true });
    expect(memory.topics.map(({ id, kind }) => [id, kind])).toContainEqual(["t_13", "digest"]);
    expect(memory.topics.filter(({ kind }) => kind === "open")).toHaveLength(12);
    expect(memory.closed).toEqual([{ ...loops[12], closed: { by: "keeper", at: FIXED_NOW, reason: "A discussion that goes on." } }]);
  } finally {
    keeper.close();
  }
});
