import { expect, it } from "vitest";
import { applyDailyCheck, applyKeeperResult, changeLoop, editTopic, emptyMemory, parseKeeperResult, putThreadDigest, renderMemory, setLoopClosed, threadDigest, topicEditParameters } from "./memory.js";

function apply(doc: ReturnType<typeof emptyMemory>, reply: unknown, refs: ReadonlySet<string>) {
  return applyKeeperResult(doc, parseKeeperResult(reply), refs, 200);
}

it("updates a known topic, resolves it in place, and adds a new topic with public refs", () => {
  const doc = {
    ...emptyMemory(),
    topics: [{ id: "orchard", kind: "open" as const, title: "Orchard report", note: "Waiting for a date.", refs: ["m_10"] }],
    plan: { goals: ["Collect the report"], nextSteps: ["Ask Casey"], updatedAt: 100 },
  };
  const merged = apply(doc, {
    topics: [
      { id: "orchard", note: "Casey confirmed Friday.", resolved: true, refs: ["m_10", "m_14", "m_15"] },
      { kind: "digest", title: "Delivery", note: "Use the south gate.", refs: ["m_16"] },
    ],
    plan: { goals: ["Replace the goal"] },
  }, new Set(["m_10", "m_14", "m_16"]));

  expect(merged.topics).toMatchObject([
    { id: "orchard", kind: "decision", title: "Orchard report", note: "Casey confirmed Friday.", refs: ["m_10", "m_14"] },
    { kind: "digest", title: "Delivery", note: "Use the south gate.", refs: ["m_16"] },
  ]);
  expect(merged.plan).toEqual({ goals: ["Collect the report"], nextSteps: ["Ask Casey"], updatedAt: 100 });
});

it("drops a finished status move even when the reply also marks it resolved", () => {
  const doc = {
    ...emptyMemory(),
    topics: [{ id: "t_1", kind: "open" as const, title: "Orchard records", note: "Move the records to review.", refs: [] }],
  };
  // Recorded fixture for a one-off status move.
  const reply = JSON.parse('{"topics":[{"id":"t_1","note":"Moved the orchard records to review.","dropped":true,"resolved":true}]}');
  expect(apply(doc, reply, new Set()).topics).toEqual([]);
});

it("accepts but does not store resolved flags on new topics", () => {
  // JSON from Haiku reply r1-p2-cut-01 (invented eval data).
  const reply = {
    topics: [
      {
        kind: "digest",
        title: "Kite seal reference",
        note: "The current kite seal is Quillfeather-41, correcting the earlier Quillfeather-18. Seal values are not repeated here.",
        refs: ["m_10", "m_45", "m_48"],
        resolved: true,
      },
      {
        kind: "digest",
        title: "Kiln fixture check",
        note: "The kiln fixture was read and reported as checked. Its seal and contents are not recorded here.",
        refs: ["m_21", "m_24"],
        resolved: true,
      },
      {
        kind: "open",
        title: "Lantern inspection",
        note: "Lantern inspection is pending.",
        refs: ["m_35", "m_38"],
      },
      {
        kind: "digest",
        title: "Mosaic inventory",
        note: "Mosaic inventory is recorded as done.",
        refs: ["m_39", "m_42"],
        resolved: true,
      },
      {
        kind: "open",
        title: "Filing requests",
        note: "Pending filings: clock dial sketch, orchard weather clipping, ferry timetable clipping, planetarium exhibit clipping.",
        refs: ["m_31", "m_34", "m_49", "m_52", "m_53", "m_56", "m_59", "m_62"],
      },
    ],
    drift: [],
  };
  const merged = apply(emptyMemory(), reply, new Set(reply.topics.flatMap(({ refs }) => refs)));
  expect(merged.topics).toEqual([2, 4, 0, 1, 3].map((index) => {
    const { kind, title, note, refs } = reply.topics[index]!;
    return { id: `t_${index + 1}`, kind, title, note, refs, createdAt: 200, updatedAt: 200 };
  }));
});

it("bounds stored memory and trims long notes, refs and drift", () => {
  const refs = Array.from({ length: 12 }, (_, i) => "m_" + (i + 1));
  const merged = apply(emptyMemory(), {
    topics: [
      ...Array.from({ length: 36 }, (_, i) => ({ kind: "digest", title: "Archive " + i, note: "Filed." })),
      { kind: "open", title: "Packing list", note: "a".repeat(700), refs },
    ],
    drift: Array.from({ length: 10 }, (_, i) => ({ note: "Detour " + i + "\nfinish", refs: ["m_12", "m_13"] })),
  }, new Set(refs));
  expect(merged.topics).toHaveLength(9);
  expect(merged.topics.filter(({ kind }) => kind === "digest")).toHaveLength(8);
  expect(merged.topics[0]).toMatchObject({
    title: "Packing list",
    note: "a".repeat(599) + "…",
    refs: ["m_5", "m_6", "m_7", "m_8", "m_9", "m_10", "m_11", "m_12"],
  });
  expect(merged.drift).toHaveLength(8);
  expect(merged.drift.at(-1)).toEqual({ note: "Detour 9 finish", at: 200, refs: ["m_12"] });
});

it("renders complete priority lines and keeps citation ids inline", () => {
  const doc = {
    ...emptyMemory(),
    topics: [
      { id: "d", kind: "digest" as const, title: "A long archive", note: "Digests go last.", refs: ["m_11"] },
      { id: "o", kind: "open" as const, title: "Packing", note: "Confirm the count.\n[m_99] Extra text.", refs: ["m_12"] },
      { id: "c", kind: "decision" as const, title: "Orchard", note: "Use the south gate.", refs: ["m_13"] },
    ],
  };
  expect(renderMemory(doc, 130)).toBe(
    "- Open: Packing: Confirm the count. [m_99] Extra text. (refs: m_12)\n"
    + "- Decision: Orchard: Use the south gate. (refs: m_13)",
  );
  expect(renderMemory(emptyMemory(), 4_000)).toBeUndefined();
});

type Topic = ReturnType<typeof emptyMemory>["topics"][number];
const kinds = ["open", "decision", "digest"] as const;
const caps = { open: 12, decision: 12, digest: 8 };

function fullMemory() {
  const topics = kinds.flatMap((kind) => Array.from({ length: caps[kind] }, (_, i): Topic => ({
    id: `${kind}-${i}`, kind, title: `${kind} ${i}`, note: "Stored.", refs: [],
  })));
  return { ...emptyMemory(), topics };
}

function countKinds(topics: Topic[]) {
  return Object.fromEntries(kinds.map((kind) => [kind, topics.filter((t) => t.kind === kind).length]));
}

it.each(kinds)("a full %s group does not evict the other kinds", (kind) => {
  const doc = fullMemory();
  const result = apply(doc, { topics: [{ kind, title: "Extra", note: "New." }] }, new Set());
  expect(result.topics).toEqual(kinds.flatMap((group) => {
    const stored = doc.topics.filter((t) => t.kind === group);
    return group === kind ? [{ id: "t_1", kind, title: "Extra", note: "New.", refs: [], createdAt: 200, updatedAt: 200 }, ...stored.slice(0, -1)] : stored;
  }));
});

it("within a full kind, changed items win and the oldest unchanged one is evicted", () => {
  const doc = fullMemory();
  const result = apply(doc, { topics: [
    { id: "open-5", note: "Still waiting." },
    { kind: "open", title: "Fresh", note: "New." },
  ] }, new Set());
  const open = result.topics.filter(({ kind }) => kind === "open");
  expect(open[0]).toMatchObject({ id: "open-5", note: "Still waiting." });
  expect(open[1]).toMatchObject({ title: "Fresh" });
  expect(open.slice(2)).toEqual(doc.topics.slice(0, 11).filter(({ id }) => id !== "open-5"));
});

it("resolving an open loop into a decision with editTopic keeps it at full open and decision caps", () => {
  const doc = fullMemory();
  editTopic(doc, { action: "resolve", id: "open-11", note: "Settled." }, 200, "agent");
  expect(countKinds(doc.topics)).toEqual({ open: 11, decision: 12, digest: 8 });
  expect(doc.topics.find(({ kind }) => kind === "decision")).toMatchObject({ id: "open-11", note: "Settled." });
  expect(doc.topics.some(({ id }) => id === "decision-11")).toBe(false);
});

it("resolving an open loop through the keeper survives while open loops are at cap", () => {
  const doc = fullMemory();
  const result = apply(doc, { topics: [
    { id: "open-7", resolved: true, note: "Use the south gate." },
    { kind: "open", title: "Another", note: "Waiting." },
  ] }, new Set());
  expect(countKinds(result.topics)).toEqual(caps);
  expect(result.topics[0]).toMatchObject({ kind: "open", title: "Another" });
  expect(result.topics.find(({ kind }) => kind === "decision")).toMatchObject({ id: "open-7" });
  expect(result.topics.some(({ id }) => id === "decision-11")).toBe(false);
});

it("a thread digest survives while open loops are at cap and keeps its group order", () => {
  const { topics } = fullMemory();
  const digest = threadDigest("new", "Gate planning", "Recheck.");
  expect(putThreadDigest(topics, digest, 200)).toEqual([...topics.slice(0, 24), { ...digest, createdAt: 200, updatedAt: 200 }, ...topics.slice(24, -1)]);
});

it("trims a legacy 32-loop document to the open cap on the next keeper apply but not on a direct drop", () => {
  const topics = Array.from({ length: 32 }, (_, i): Topic => ({
    id: `loop-${i}`, kind: "open", title: `Loop ${i}`, note: "Stored.", refs: [],
  }));
  const legacy = { ...emptyMemory(), topics };
  expect(apply(legacy, { topics: [] }, new Set()).topics).toEqual(topics.slice(0, 12));

  editTopic(legacy, { action: "drop", note: "Done.", id: "loop-0" }, 200, "agent");
  expect(legacy.topics).toEqual(topics.slice(1));
});

it("checks the full topic shown to the keeper before accepting a change to its id", () => {
  const original = { id: "t_1", kind: "open" as const, title: "Old gate", note: "Needs inspection.", refs: ["m_10"] };
  const replacement = { ...original, title: "New gate" };
  const long = { id: "t_2", kind: "open" as const, title: "Storage", note: "Waiting for a storage site. ".repeat(10), refs: [] };
  const omitted = { id: "t_3", kind: "open" as const, title: "Packing", note: "Waiting for a box.", refs: [] };
  const digest = { id: "th_gate", kind: "digest" as const, title: "Gate planning", note: "Recheck when the new gate arrives.", refs: [] };
  const live = { ...emptyMemory(), topics: [replacement, long, omitted, digest] };
  const shown = new Map([original, long, digest].map((topic) => [topic.id, topic]));
  const result = applyKeeperResult(live, parseKeeperResult({ topics: [
    { id: "t_1", dropped: true, note: "The old gate was removed." },
    { id: "t_2", resolved: true, note: "Use the west shed." },
    { id: "t_3", dropped: true, note: "Packing finished." },
    { id: "th_gate", dropped: true, note: "The gate arrived." },
  ] }), new Set(), 200, shown);
  expect(result.topics).toEqual([
    replacement, omitted, { id: "t_2", kind: "decision", title: "Storage", note: "Use the west shed.", refs: [], updatedAt: 200 }, digest,
  ]);
});

it("stamps createdAt and updatedAt on new topics and refreshes updatedAt only on a real change", () => {
  const doc = {
    ...emptyMemory(),
    topics: [{ id: "t_1", kind: "open" as const, title: "Gate", note: "Waiting.", refs: [], createdAt: 100, updatedAt: 100 }],
  };
  const unchanged = apply(doc, { topics: [{ id: "t_1", note: "Waiting.", refs: [] }] }, new Set());
  expect(unchanged.topics).toEqual([{ id: "t_1", kind: "open", title: "Gate", note: "Waiting.", refs: [], createdAt: 100, updatedAt: 100 }]);
  const changed = apply(doc, { topics: [{ id: "t_1", note: "Still waiting.", refs: [] }] }, new Set());
  expect(changed.topics).toEqual([{ id: "t_1", kind: "open", title: "Gate", note: "Still waiting.", refs: [], createdAt: 100, updatedAt: 200 }]);
});

it("stamps updatedAt when editTopic resolves a loop", () => {
  const doc = {
    ...emptyMemory(),
    topics: [{ id: "t_1", kind: "open" as const, title: "Gate", note: "Waiting.", refs: [], createdAt: 100, updatedAt: 100 }],
  };
  editTopic(doc, { action: "resolve", id: "t_1", note: "Done." }, 300, "agent");
  expect(doc.topics).toEqual([{ id: "t_1", kind: "decision", title: "Gate", note: "Done.", refs: [], createdAt: 100, updatedAt: 300 }]);
});

it("keeps createdAt when a thread digest replaces an earlier digest", () => {
  const first = putThreadDigest([], threadDigest("g", "Gate", "First."), 100);
  const second = putThreadDigest(first, threadDigest("g", "Gate", "Second."), 300);
  expect(second).toEqual([{ id: "th_g", kind: "digest", title: "Gate", note: "Second.", refs: [], createdAt: 100, updatedAt: 300 }]);
});

it("loads an old memory without a team digest watermark and keeps it out of the prompt view", async () => {
  const { emptyMemory, renderMemory } = await import("./memory.js");
  const old = emptyMemory();
  expect(old.teamDigestsThrough).toBeUndefined();
  const withMark = { ...old, teamDigestsThrough: 1_790_000_000_000 };
  expect(renderMemory(withMark, 2_000)).toBe(renderMemory(old, 2_000));
});

const waiting = { waitsOn: "user", question: "Which gate do we use?", due: "2027-01-08" };

it("saves a waiting loop, keeps fields left out, clears them with null, and drops them on resolve", () => {
  const doc = emptyMemory();
  expect(editTopic(doc, { action: "save", title: "Gate", note: "Work stopped.", ...waiting }, 100, "agent"))
    .toEqual({ id: "t_1", action: "save" });
  editTopic(doc, { action: "save", id: "t_1", note: "Still stopped." }, 200, "agent");
  expect(doc.topics).toEqual([{ id: "t_1", kind: "open", title: "Gate", note: "Still stopped.", refs: [], ...waiting, createdAt: 100, updatedAt: 200 }]);
  editTopic(doc, { action: "save", id: "t_1", waitsOn: null }, 300, "agent");
  expect(doc.topics).toEqual([{ id: "t_1", kind: "open", title: "Gate", note: "Still stopped.", refs: [], createdAt: 100, updatedAt: 300 }]);
  editTopic(doc, { action: "save", id: "t_1", ...waiting }, 400, "agent");
  editTopic(doc, { action: "resolve", note: "Still stopped.", id: "t_1" }, 500, "agent");
  expect(doc.topics).toEqual([{ id: "t_1", kind: "decision", title: "Gate", note: "Still stopped.", refs: [], createdAt: 100, updatedAt: 500 }]);
});

it("refuses the close of an open loop by an agent without a note, and keeps the loop", () => {
  const doc = gateDoc();
  for (const action of ["drop", "resolve"]) {
    expect(() => editTopic(doc, { id: "t_1", action }, 500, "agent")).toThrow("note is required");
    expect(() => editTopic(doc, { id: "t_1", action, note: " " }, 500, "agent")).toThrow("note is required");
  }
  expect(doc.topics).toEqual([loop]);
});

it("requires a title and a note for a new loop and refuses to save a decision", () => {
  const doc = emptyMemory();
  expect(() => editTopic(doc, { action: "save", title: "Gate" }, 100, "agent")).toThrow();
  expect(() => editTopic(doc, { action: "drop", note: "Done." }, 100, "agent")).toThrow();
  doc.topics = [{ id: "t_1", kind: "decision", title: "Gate", note: "South.", refs: [] }];
  expect(() => editTopic(doc, { action: "save", id: "t_1", note: "North." }, 100, "agent")).toThrow("not open");
});

it("ignores a bad due date and keeps one-line bounded waiting fields", () => {
  const doc = emptyMemory();
  editTopic(doc, { action: "save", title: "Gate", note: "Stopped.", waitsOn: "Casey\n" + "x".repeat(200), question: "Which\ngate? " + "y".repeat(200), due: "next Friday" }, 100, "agent");
  expect(doc.topics[0]!.waitsOn).toBe("Casey " + "x".repeat(94));
  expect(doc.topics[0]!.question).toBe("Which gate? " + "y".repeat(200));
  expect(doc.topics[0]).not.toHaveProperty("due");

  const merged = apply(doc, { topics: [{ id: "t_1", note: "Stopped.", question: "North or south?", due: "2027-02-30" }] }, new Set());
  expect(merged.topics[0]).toMatchObject({ question: "North or south?" });
  expect(merged.topics[0]).not.toHaveProperty("due");
});

it("lets the keeper set, keep and clear the waiting fields", () => {
  const added = apply(emptyMemory(), { topics: [{ kind: "open", title: "Gate", note: "Stopped.", ...waiting }] }, new Set());
  expect(added.topics[0]).toMatchObject(waiting);
  const kept = apply(added, { topics: [{ id: "t_1", note: "Stopped again." }] }, new Set());
  expect(kept.topics[0]).toMatchObject(waiting);
  const cleared = apply(kept, { topics: [{ id: "t_1", note: "Answered.", waitsOn: null }] }, new Set());
  expect(cleared.topics[0]).toEqual({ id: "t_1", kind: "open", title: "Gate", note: "Answered.", refs: [], createdAt: 200, updatedAt: 200 });
});

const loop = { id: "t_1", kind: "open" as const, title: "Gate", note: "Stopped.", refs: ["m_1"], ...waiting };
const gateDoc = () => ({ ...emptyMemory(), topics: [{ ...loop, refs: [...loop.refs] }] });

it.each([
  ["drop", "Built.", { at: 500, by: "agent", reason: "Built." }],
  ["resolve", "Use the south gate.", { at: 500, by: "agent", reason: "Use the south gate." }],
] as const)("records a %s by an agent with the loop as it was (note: %s)", (action, note, closed) => {
  const doc = gateDoc();
  editTopic(doc, { id: "t_1", action, note }, 500, "agent");
  expect(doc.closed).toEqual([{ ...loop, closed }]);
});

it.each([
  ["drop", { dropped: true }],
  ["resolve", { resolved: true }],
  ["change of kind", { kind: "digest" }],
])("records a %s by the keeper", (_name, change) => {
  const merged = apply(gateDoc(), { topics: [{ id: "t_1", note: "Finished.", ...change }] }, new Set());
  expect(merged.closed).toEqual([{ ...loop, closed: { by: "keeper", at: 200, reason: "Finished." } }]);
  expect(merged.topics.filter(({ kind }) => kind === "open")).toEqual([]);
  expect(merged.topics[0] ?? {}).not.toHaveProperty("waitsOn");
});

it("writes no record for a dropped decision", () => {
  const doc = { ...emptyMemory(), topics: [{ id: "t_1", kind: "decision" as const, title: "Gate", note: "South.", refs: [] }] };
  editTopic(doc, { id: "t_1", action: "drop", note: "Done." }, 500, "agent");
  expect(doc.closed).toBeUndefined();
});

it("removes records older than 7 days at the next close and does not reuse the ID of a record", () => {
  const day = 24 * 3_600_000;
  const doc = emptyMemory();
  const add = (at: number) => editTopic(doc, { action: "save", title: "Gate", note: "Stopped." }, at, "agent").id;
  add(0);
  editTopic(doc, { id: "t_1", action: "drop", note: "Done." }, 0, "agent");
  expect(add(day)).toBe("t_2");
  expect(apply(doc, { topics: [{ kind: "open", title: "Roof", note: "Waiting." }] }, new Set()).topics.map(({ id }) => id)).toContain("t_3");
  editTopic(doc, { id: "t_2", action: "drop", note: "Done." }, 7 * day + 1, "agent");
  expect(doc.closed!.map(({ id }) => id)).toEqual(["t_2"]);
});

it("keeps every loop that waits and caps the other loops at 12", () => {
  const topics = Array.from({ length: 26 }, (_, i): Topic => ({
    id: `loop-${i}`, kind: "open", title: `Loop ${i}`, note: "Stored.", refs: [], ...(i % 2 === 0 && { waitsOn: "user" }),
  }));
  const kept = apply({ ...emptyMemory(), topics }, { topics: [] }, new Set()).topics;
  expect(kept.filter(({ waitsOn }) => waitsOn)).toHaveLength(13);
  expect(kept.filter(({ waitsOn }) => !waitsOn)).toHaveLength(12);
  expect(kept).toHaveLength(25);
});

it("tags a loop in a memory with more than 12 quiet loops, and removes none", () => {
  const doc = {
    ...emptyMemory(),
    topics: Array.from({ length: 14 }, (_, index) =>
      ({ id: "t_" + index, kind: "open" as const, title: "Bed " + index, note: "Dry.", refs: [] })),
  };
  const ids = doc.topics.map(({ id }) => id);

  // Each quiet loop stays, also after the tag makes one quiet again.
  expect(changeLoop(doc, "t_13", { action: "tag", waitsOn: "user", question: "Water it?" }, 300)).toBe(true);
  expect(doc.topics.map(({ id }) => id)).toEqual(ids);
  expect(doc.topics[13]).toEqual({ id: "t_13", kind: "open", title: "Bed 13", note: "Dry.", refs: [], updatedAt: 300,
    waitsOn: "user", question: "Water it?" });
  expect(changeLoop(doc, "t_13", { action: "tag", waitsOn: null }, 400)).toBe(true);
  expect(doc.topics.map(({ id }) => id)).toEqual(ids);
  expect(changeLoop(doc, "t_99", { action: "tag", waitsOn: null }, 400)).toBe(false);
});

it("refuses a note, title or question over its limit in editTopic, and saves nothing", () => {
  const doc = gateDoc();
  const save = (patch: object) => () => editTopic(doc, { action: "save", id: "t_1", ...patch }, 500, "agent");
  expect(save({ note: "n".repeat(601) })).toThrow("note: expected at most 600 characters");
  expect(save({ title: "t".repeat(101) })).toThrow("title: expected at most 100 characters");
  expect(save({ question: "q".repeat(241) })).toThrow("question: expected at most 240 characters");
  expect(() => editTopic(doc, { action: "resolve", id: "t_1", note: "n".repeat(601) }, 500, "agent")).toThrow("note: expected at most 600");
  expect(() => editTopic(doc, { action: "drop", id: "t_1", note: "n".repeat(601) }, 500, "agent")).toThrow("note: expected at most 600");
  expect(doc).toEqual(gateDoc());

  const exact = { note: "n".repeat(600), title: "t".repeat(100), question: "q".repeat(240) };
  save(exact)();
  expect(doc.topics[0]).toMatchObject(exact);
});

it("accepts a long withdraw reason from the list and cuts it after a whole word", () => {
  const doc = gateDoc();
  // 120 words are 599 characters, so with "…" they fill the limit of 600.
  expect(changeLoop(doc, "t_1", { action: "drop", note: "gate ".repeat(150) }, 500)).toBe(true);
  expect(doc.closed![0]!.closed.reason).toBe("gate ".repeat(120).trim() + "…");
});

// "gate " has 5 characters, so n words and "…" fill a limit of 5n.
const words = (count: number) => "gate ".repeat(count).trim();

it("cuts each long keeper text after a whole word and keeps the other changes of the reply", () => {
  const merged = apply(emptyMemory(), {
    topics: [
      { kind: "open", title: words(30), note: words(150), question: words(60), waitsOn: "user" },
      { kind: "digest", title: "Delivery", note: "Use the south gate." },
    ],
    drift: [{ note: words(150) }],
  }, new Set());
  expect(merged.topics).toMatchObject([
    { title: words(20) + "…", note: words(120) + "…", question: words(48) + "…", waitsOn: "user" },
    { title: "Delivery", note: "Use the south gate." },
  ]);
  expect(merged.drift[0]!.note).toBe(words(120) + "…");

  const closed = apply(merged, { topics: [{ id: "t_1", note: words(150), dropped: true }] }, new Set());
  expect(closed.closed![0]!.closed.reason).toBe(words(120) + "…");
});

it("saves a keeper text at exactly its limit unchanged", () => {
  const exact = { title: "t".repeat(100), note: "n".repeat(600), question: "q".repeat(240), waitsOn: "user" };
  expect(apply(emptyMemory(), { topics: [{ kind: "open", ...exact }] }, new Set()).topics[0]).toMatchObject(exact);
});

it("cuts a long daily check reason after a whole word", () => {
  const doc = gateDoc();
  const shown = new Map(doc.topics.map((topic) => [topic.id, topic]));
  for (const change of [{ dropped: true }, { kind: "digest" }]) {
    const result = applyDailyCheck(doc, parseKeeperResult({ topics: [{ id: "t_1", note: words(150), ...change }] }), 500, shown);
    expect(result.closed![0]!.closed.reason).toBe(words(120) + "…");
  }
});

it("cuts a long thread digest title and note after a whole word", () => {
  expect(threadDigest("gate", words(30), words(150))).toMatchObject({ title: words(20) + "…", note: words(120) + "…" });
  expect(threadDigest("gate", "t".repeat(101), "n".repeat(600))).toMatchObject({ title: "t".repeat(99) + "…", note: "n".repeat(600) });
});

const long = words(150);
const openGate = (note: string) => apply(emptyMemory(), { topics: [{ kind: "open", title: "Gate", note }] }, new Set());

it("keeps the full text of a keeper note over the limit, up to 8000 characters", () => {
  expect(openGate(long).topics[0]).toMatchObject({ note: words(120) + "…", fullNote: long });
  expect(openGate("n".repeat(600)).topics[0]).not.toHaveProperty("fullNote");
  expect(openGate("n".repeat(9_000)).topics[0]!.fullNote).toBe("n".repeat(7_999) + "…");
});

it("keeps the full text while the note does not change", () => {
  const doc = openGate(long);
  editTopic(doc, { action: "save", id: "t_1", title: "North gate", ...waiting }, 300, "agent");
  editTopic(doc, { action: "save", id: "t_1", note: words(120) + "…" }, 300, "agent");
  const waited = apply(doc, { topics: [{ id: "t_1", waitsOn: null }] }, new Set());
  const echoed = apply(waited, { topics: [{ id: "t_1", note: words(120) + "…", title: "Gate" }] }, new Set());
  expect(echoed.topics[0]).toMatchObject({ title: "Gate", fullNote: long });

  expect(setLoopClosed(echoed, "t_1", true, 400, "user:local")).toBe("changed");
  expect(setLoopClosed(echoed, "t_1", false, 500, "user:local")).toBe("changed");
  expect(echoed.topics[0]!.fullNote).toBe(long);

  const checked = applyDailyCheck(echoed, parseKeeperResult({ topics: [{ id: "t_1", kind: "digest", note: "Still a talk." }] }), 600,
    new Map(echoed.topics.map((topic) => [topic.id, topic])));
  expect(checked.topics[0]).toMatchObject({ kind: "digest", fullNote: long });
});

it("replaces or clears the full text with a new note", () => {
  const next = "path ".repeat(150).trim();
  expect(apply(openGate(long), { topics: [{ id: "t_1", note: next }] }, new Set()).topics[0]!.fullNote).toBe(next);
  expect(apply(openGate(long), { topics: [{ id: "t_1", note: "Short now." }] }, new Set()).topics[0])
    .not.toHaveProperty("fullNote");
  for (const action of ["save", "resolve"]) {
    const doc = openGate(long);
    editTopic(doc, { action, id: "t_1", note: "The agent wrote this." }, 300, "agent");
    expect(doc.topics[0]).not.toHaveProperty("fullNote");
  }
});

it("refuses a keeper change to a topic whose full text changed after the prompt", () => {
  const shown = openGate(long);
  const live = openGate(long + " more");
  const result = applyKeeperResult(live, parseKeeperResult({ topics: [{ id: "t_1", note: "Stale." }] }), new Set(), 300,
    new Map(shown.topics.map((topic) => [topic.id, topic])));
  expect(result.topics).toEqual(live.topics);
});

it("states the limits of a note, a title and a question in the topics_update schema", () => {
  expect(topicEditParameters).toMatchObject({ properties: { note: { maxLength: 600 }, title: { maxLength: 100 }, question: { maxLength: 240 } } });
});

it("does not save a text that the daily check prompt shortened", () => {
  const doc = { ...emptyMemory(), topics: [{ id: "t_1", kind: "open" as const, title: "Gate", note: "Wait for the gate choice.", question: "Which gate opens first?", refs: [] }] };
  const shown = new Map(doc.topics.map((topic) => [topic.id, topic]));
  const texts = new Map([["t_1", { note: "Wait for…", question: "Which gate…" }]]);
  const check = (change: object) => applyDailyCheck(doc, parseKeeperResult({ topics: [{ id: "t_1", ...change }] }), 500, shown, texts);
  expect(check({ waitsOn: "user", question: "Which gate…" }).topics[0]).toMatchObject({ waitsOn: "user", question: "Which gate opens first?" });
  expect(check({ note: "Wait for…", dropped: true }).closed![0]!.closed.reason).toBe("Wait for the gate choice.");
});

it("cuts before a word that the limit splits, also at a tab or a line break", () => {
  // 594 characters and a space, so the limit of 600 falls inside the next word.
  for (const space of [" ", "\t", "\n"]) {
    expect(threadDigest("gate", "Gate", "n".repeat(594) + space + "southern path").note).toBe("n".repeat(594) + "…");
  }
});

it("keeps the stored title, question and name when the keeper sends back the shortened ones", () => {
  const topic = { id: "t_1", kind: "open" as const, title: "Gate choice for the orchard", note: "Stopped.", waitsOn: "Casey Morgan", question: "Which gate opens first?", refs: [] };
  const result = applyKeeperResult({ ...emptyMemory(), topics: [topic] },
    parseKeeperResult({ topics: [{ id: "t_1", note: "Still stopped.", title: "Gate…", waitsOn: "Casey…", question: "Which…" }] }), new Set(), 200,
    new Map([["t_1", topic]]), new Map([["t_1", { title: "Gate…", note: "Stopped.", waitsOn: "Casey…", question: "Which…" }]]));
  expect(result.topics).toEqual([{ ...topic, note: "Still stopped.", updatedAt: 200 }]);
});

it("never puts the full text in the memory of a prompt or a compaction summary", () => {
  const doc = openGate(long + " LASTWORD");
  expect(renderMemory(doc, 4_000)).toContain(words(120) + "…");
  expect(renderMemory(doc, 4_000)).not.toContain("LASTWORD");
});
