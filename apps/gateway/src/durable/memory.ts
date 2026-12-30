import { defineDocFamily, type ConversationId, type EntryId } from "@earendil-works/pi-durable";
import { z } from "zod";
import { oneLine } from "../history/condense.js";

const MAX_TOPICS_BY_KIND = { open: 12, decision: 12, digest: 8 };
const MAX_REFS = 8;
export const MAX_NOTE_CHARS = 600;
export const MAX_TITLE_CHARS = 100;
const MAX_DRIFT = 8;
const MAX_PLAN_ITEMS = 12;
const MAX_PLAN_ITEM_CHARS = 250;
const MAX_WAITS_ON_CHARS = 100;
/** The same as the `context` of `open_loops_post`. */
const MAX_FULL_NOTE_CHARS = 8_000;
/** The length that the open-loops list uses for its excerpts. */
export const MAX_QUESTION_CHARS = 240;
/** How long the record of a closed loop stays. */
export const CLOSED_MS = 7 * 24 * 3_600_000;

/** The records of the last 7 days. The store removes an old one only at the next close. */
export function recentClosed(doc: Readonly<Memory>, at: number): ClosedTopic[] {
  return (doc.closed ?? []).filter((record) => at - record.closed.at <= CLOSED_MS);
}

const topicKind = z.enum(["open", "decision", "digest"]);
export type Topic = { id: string; kind: z.infer<typeof topicKind>; title: string; note: string; refs: string[]; createdAt?: number; updatedAt?: number;
  /** Only an open topic has these three. `waitsOn` is "user" or the name of a person. `due` is YYYY-MM-DD. */
  waitsOn?: string; question?: string; due?: string;
  /** The loop had a close-or-keep question. It stays for good: the question is asked once. */
  closeOrKeep?: true;
  /** The full text of a keeper note over the limit. Only a person reads it: never give it to a prompt or a tool. */
  fullNote?: string };
export type ClosedTopic = Topic & { closed: { by: string; at: number; reason?: string; answered?: boolean } };
type Drift = { note: string; at: number; refs: string[] };
type Plan = { goals: string[]; nextSteps: string[]; updatedAt: number | null };
type MemorySource = { through: EntryId | null; last: EntryId; name: string; qualifiedThrough?: EntryId };
type Memory = { topics: Topic[]; drift: Drift[]; plan: Plan; through: EntryId | null; sources?: Record<number, MemorySource>; teamDigestsThrough?: number; hygieneAt?: number; closed?: ClosedTopic[] };
/** Caps each kind. A loop that waits for a person always stays and does not count. */
function keepTopics(topics: Topic[], changed: ReadonlySet<string>): Topic[] {
  return topicKind.options.flatMap((kind) => {
    let count = 0;
    return topics.filter((topic) => topic.kind === kind)
      .sort((a, b) => Number(changed.has(b.id)) - Number(changed.has(a.id)))
      .filter((topic) => topic.waitsOn !== undefined || count++ < MAX_TOPICS_BY_KIND[kind]);
  });
}

/** For a text that no writer can correct: cuts it after a whole word and adds "…", within `max`. */
export function shorten(text: string, max: number) {
  if (text.length <= max) return text;
  // The last white space that fits. A match at index 0 would leave no text.
  const space = text.slice(0, max).search(/\s\S*$/);
  const cut = text.slice(0, space > 0 ? space : max - 1).trimEnd();
  // Do not keep one half of an emoji.
  return cut.replace(/[\uD800-\uDBFF]$/, "") + "…";
}

const dueDate = z.string().date();

/** Applies the waiting fields of a change. A field left out keeps its value, and a bad value is ignored. */
function withWaiting(topic: Topic, patch: { waitsOn?: unknown; question?: unknown; due?: unknown }): Topic {
  const { waitsOn, question, due, ...rest } = topic;
  if (topic.kind !== "open" || patch.waitsOn === null) return rest;
  const line = (value: unknown) => typeof value === "string" ? oneLine(value) : "";
  const asked = line(patch.question);
  const next = {
    // A person's name: the lost end has no value, so no "…".
    waitsOn: line(patch.waitsOn).slice(0, MAX_WAITS_ON_CHARS) || waitsOn,
    question: asked ? shorten(asked, MAX_QUESTION_CHARS) : question,
    due: dueDate.safeParse(patch.due).data ?? due,
  };
  return { ...rest, ...Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)) };
}

/** Puts a new note on a topic. The same note keeps the full text, a new one replaces or clears it. */
function withNote(topic: Topic, note: string): Topic {
  if (note === topic.note) return topic;
  const rest = { ...topic };
  delete rest.fullNote;
  return note.length <= MAX_NOTE_CHARS
    ? { ...rest, note }
    : { ...rest, note: shorten(note, MAX_NOTE_CHARS), fullNote: shorten(note, MAX_FULL_NOTE_CHARS) };
}

/** An ID that no topic and no closed record has, so that an undo stays safe. */
function newIds(doc: Readonly<Memory>) {
  const used = new Set([...doc.topics, ...doc.closed ?? []].map(({ id }) => id));
  let sequence = 1;
  return () => {
    while (used.has("t_" + sequence)) sequence++;
    return "t_" + sequence++;
  };
}

/**
 * The records after a change: each open loop that is no longer an open topic gets one, with the loop as it was.
 * Call it before the cap, because a capped loop is not closed.
 */
function closedAfter(
  doc: Readonly<Memory>, next: readonly Topic[], by: string, at: number, reason: (id: string) => string | undefined,
  answered?: boolean,
): ClosedTopic[] | undefined {
  const open = new Set(next.filter(({ kind }) => kind === "open").map(({ id }) => id));
  const closed = doc.topics.filter(({ id, kind }) => kind === "open" && !open.has(id)).map((topic) => {
    const why = reason(topic.id);
    return { ...topic, refs: [...topic.refs], closed: { by, at, ...(why && { reason: why }), ...(answered && { answered }) } };
  });
  if (!closed.length) return doc.closed;
  return [...recentClosed(doc, at), ...closed];
}

/**
 * A person closes an open loop, or undoes a close. `unchanged`: the loop is already there. `missing`: the
 * document has no open loop and no record of the last 7 days. The undo skips the cap, so the loop stays.
 * A `reply` never closes a loop that had a close-or-keep question: after it, the loop waits for nobody.
 */
export function setLoopClosed(
  doc: Memory, id: string, closed: boolean, at: number, by: `user:${string}`, reply?: boolean,
): "changed" | "unchanged" | "missing" {
  const current = doc.topics.find((topic) => topic.id === id && topic.kind === "open");
  const open = current !== undefined;
  if (reply && closed && current?.closeOrKeep) {
    // A second send of the same reply must not close the loop that the first one kept.
    if (current.waitsOn === undefined) return "unchanged";
    changeLoop(doc, id, { action: "tag", waitsOn: null }, at);
    return "changed";
  }
  // The store removes an old record only at the next close.
  const record = doc.closed?.filter((item) => item.id === id && at - item.closed.at <= CLOSED_MS).at(-1);
  if (closed && open) {
    editTopic(doc, { id, action: "drop" }, at, by);
    return "changed";
  }
  if (open || (closed && record)) return "unchanged";
  if (!record) return "missing";
  const topic: Topic & Partial<Pick<ClosedTopic, "closed">> = { ...record, refs: [...record.refs] };
  delete topic.closed;
  doc.closed = doc.closed!.filter((item) => item !== record);
  doc.topics = [...doc.topics.filter((item) => item.id !== id), topic];
  return "changed";
}

/** What an agent does to one open loop from the Open loops list, also one of another conversation. */
export type LoopChange =
  | { action: "drop"; note: string; answered?: boolean }
  /** `waitsOn: null` clears all three waiting fields. A `due` left out keeps the stored date. */
  | { action: "tag"; waitsOn: string | null; question?: string; due?: string; closeOrKeep?: boolean };

/** False when the document has no open loop with this ID. "asked": it had its one close-or-keep question before. */
export function changeLoop(doc: Memory, id: string, change: LoopChange, at: number): boolean | "asked" {
  const topic = doc.topics.find((topic) => topic.id === id && topic.kind === "open");
  if (!topic) return false;
  // open_loops_withdraw allows a longer reason than a note, so shorten it here.
  if (change.action === "drop") editTopic(doc, { id, ...change, note: shorten(oneLine(change.note), MAX_NOTE_CHARS) }, at, "agent");
  else {
    if (change.closeOrKeep && topic.closeOrKeep) return "asked";
    const mark = change.closeOrKeep ? { closeOrKeep: true as const } : {};
    // No cap here: a tag must not remove another loop.
    doc.topics = doc.topics.map((item) => item === topic ? withWaiting({ ...topic, ...mark, updatedAt: at }, change) : item);
  }
  return true;
}

export function emptyMemory(): Memory {
  return { topics: [], drift: [], plan: { goals: [], nextSteps: [], updatedAt: null }, through: null };
}

// Durable stores persist these identifiers across upgrades.
export const MemoryDoc = defineDocFamily<Memory, null>({
  kind: "yoplai.memory",
  family: true,
  scope: "session",
  version: 1,
  initial: emptyMemory,
  migrate(_doc, version) { throw new Error("Unsupported memory document version: " + version); },
  checkpointWhen: (_state, _ops, { deltasSinceBase }) => deltasSinceBase >= 100,
});

export function recordMemorySource(doc: Memory, id: ConversationId, last: EntryId, name: string, forkedAt: EntryId | null = null) {
  const previous = doc.sources?.[id];
  const registered = previous?.last ?? forkedAt;
  if (registered !== null && last <= registered) return false;
  doc.sources ??= {};
  doc.sources[id] = { through: forkedAt, ...previous, last, name };
  return true;
}

const planItems = z.array(z.string().trim().min(1).max(MAX_PLAN_ITEM_CHARS)).max(MAX_PLAN_ITEMS);
const planInput = z.object({ goals: planItems, nextSteps: planItems }).strict();
const planListParameter = {
  type: "array", maxItems: MAX_PLAN_ITEMS, items: { type: "string", minLength: 1, maxLength: MAX_PLAN_ITEM_CHARS },
} as const;
export const planParameters = {
  type: "object",
  properties: { goals: planListParameter, nextSteps: planListParameter },
  required: ["goals", "nextSteps"],
  additionalProperties: false,
} as const;

export function applyPlan(doc: Readonly<Memory>, input: unknown, at: number): Memory {
  return { ...doc, plan: { ...planInput.parse(input), updatedAt: at } };
}

const topicEdit = z.object({
  id: z.string().min(1).optional(), action: z.enum(["resolve", "drop", "save"]), note: z.string().optional(), title: z.string().optional(),
  waitsOn: z.unknown(), question: z.unknown(), due: z.unknown(), answered: z.boolean().optional(),
}).strict();
const nullableString = (maxLength?: number) => ({ anyOf: [{ type: "string", ...(maxLength && { maxLength }) }, { type: "null" }] });
export const topicEditParameters = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1 },
    action: { type: "string", enum: ["resolve", "drop", "save"] },
    note: { type: "string", maxLength: MAX_NOTE_CHARS },
    title: { type: "string", maxLength: MAX_TITLE_CHARS },
    waitsOn: nullableString(),
    question: { type: "string", maxLength: MAX_QUESTION_CHARS },
    due: { type: "string", description: "YYYY-MM-DD" },
    answered: { type: "boolean" },
  },
  required: ["action"],
  additionalProperties: false,
} as const;

/** One edit by an agent or a person. The gateway sets `by`. */
export function editTopic(doc: Memory, input: unknown, at: number, by: "agent" | `user:${string}`) {
  const edit = topicEdit.parse(input);
  const { action, note } = edit;
  // The writer can shorten its text, so refuse it here, also when a runtime skips the schema check.
  for (const [field, value, max] of [
    ["note", note, MAX_NOTE_CHARS], ["title", edit.title, MAX_TITLE_CHARS], ["question", edit.question, MAX_QUESTION_CHARS],
  ] as const) {
    if (typeof value === "string" && value.length > max) throw new Error(`${field}: expected at most ${max} characters`);
  }
  const topic = doc.topics.find((item) => item.id === edit.id);
  if (edit.id !== undefined ? !topic : action !== "save") throw new Error(`Unknown memory topic: ${edit.id}`);
  if (topic && action !== "drop" && topic.kind !== "open") throw new Error(`Memory topic ${topic.id} is not open.`);
  // A person closes from the list and gives no reason. An agent says why, and the person reads it.
  if (by === "agent" && action !== "save" && topic!.kind === "open" && !oneLine(note ?? "")) {
    throw new Error("note is required: give the reason of the close in one line.");
  }
  const id = topic?.id ?? newIds(doc)();
  let next: Topic | undefined;
  if (action === "resolve") {
    next = withWaiting({ ...withNote(topic!, note ?? topic!.note), kind: "decision", updatedAt: at }, {});
  } else if (action === "save") {
    const title = oneLine(edit.title ?? "") || topic?.title;
    const text = note?.trim() || topic?.note;
    if (!title || !text) throw new Error("A new loop needs a title and a note.");
    const base: Topic = topic ?? { id, kind: "open", title, note: text, refs: [], createdAt: at };
    next = withWaiting({ ...withNote(base, text), title, updatedAt: at }, edit);
  }
  const topics = next
    ? topic ? doc.topics.map((item) => item.id === id ? next : item) : [...doc.topics, next]
    : doc.topics.filter((item) => item.id !== id);
  const closed = closedAfter(doc, topics, by, at, () => oneLine(note ?? ""), edit.answered);
  if (closed) doc.closed = closed;
  doc.topics = next ? keepTopics([...topics], new Set([id])) : topics;
  return { id, action };
}

const note = z.string().transform(oneLine).pipe(z.string().min(1));
const change = z.object({ note, refs: z.array(z.string()).default([]) });
// Read leniently: a bad value must not reject the reply.
const topicChange = change.extend({ waitsOn: z.unknown(), question: z.unknown(), due: z.unknown() });
const keeperResult = z.object({
  topics: z.array(z.union([
    topicChange.extend({ id: z.string().min(1), kind: topicKind.optional(), title: note.optional(), resolved: z.boolean().optional(), dropped: z.boolean().optional() }),
    topicChange.extend({ id: z.undefined(), kind: topicKind, title: note, resolved: z.boolean().optional(), dropped: z.boolean().optional() }),
    // Only sets or clears the waiting fields. A prompt can clip a note, so the keeper must not have to send it back.
    z.object({ id: z.string().min(1), waitsOn: z.union([z.string(), z.null()]), question: z.unknown(), due: z.unknown(), refs: z.array(z.string()).optional() }).strict(),
  ])),
  drift: z.array(change).default([]),
});

export function parseKeeperResult(result: unknown) {
  return keeperResult.parse(result);
}

type ShownTexts = Partial<Pick<Topic, "title" | "note" | "question" | "waitsOn">>;

/** A text that comes back as the prompt showed it keeps the stored value, also when the prompt shortened it. */
function withoutEchoes<T extends ReturnType<typeof parseKeeperResult>["topics"][number]>(change: T, stored: Topic, shown?: ShownTexts): T {
  const next: Record<string, unknown> = { ...change };
  for (const field of ["title", "note", "question", "waitsOn"] as const) {
    const value = next[field];
    const seen = shown?.[field];
    if (typeof value === "string" && seen !== undefined && oneLine(value) === oneLine(seen)) next[field] = stored[field];
  }
  return next as T;
}

export function sameTopic(live: Topic, previous: Topic | undefined) {
  return previous !== undefined && live.kind === previous.kind && live.title === previous.title
    && live.note === previous.note && live.fullNote === previous.fullNote && live.waitsOn === previous.waitsOn && live.question === previous.question
    && live.due === previous.due && live.refs.length === previous.refs.length
    && live.refs.every((ref, index) => ref === previous.refs[index]);
}

export function applyKeeperResult(
  doc: Readonly<Memory>, update: ReturnType<typeof parseKeeperResult>, mainRefs: ReadonlySet<string> | undefined, at: number,
  shownTopics?: ReadonlyMap<string, Topic>,
  /** The texts as the prompt showed them, where a long one is shortened. */
  shownTexts?: ReadonlyMap<string, ShownTexts>,
): Memory {
  const topics = new Map(doc.topics.map((topic) => [topic.id, topic]));
  const editable = new Set(doc.topics.filter((topic) => !isThreadDigest(topic)
    && (shownTopics === undefined || sameTopic(topic, shownTopics.get(topic.id)))).map(({ id }) => id));
  const publicRefs = (refs: string[], existing: string[] = []) => mainRefs
    ? [...new Set([...existing, ...refs.filter((ref) => mainRefs.has(ref))])].slice(-MAX_REFS)
    : [];
  const changed = new Set<string>();
  const newId = newIds(doc);
  const reasons = new Map<string, string>();
  for (let change of update.topics) {
    if (change.id !== undefined) {
      const existing = topics.get(change.id);
      if (!existing || !editable.has(existing.id)) continue;
      change = withoutEchoes(change, existing, shownTexts?.get(existing.id));
      if (!("note" in change)) {
        const next = withWaiting(existing, change);
        if (!sameTopic(next, existing)) next.updatedAt = at;
        topics.set(existing.id, next);
        changed.add(existing.id);
        continue;
      }
      reasons.set(existing.id, shorten(change.note, MAX_NOTE_CHARS));
      if (change.dropped) {
        topics.delete(existing.id);
        editable.delete(existing.id);
        continue;
      }
      const next = withWaiting({
        ...withNote(existing, change.note),
        kind: existing.kind === "open" && change.resolved ? "decision" : change.kind ?? existing.kind,
        title: change.title === undefined ? existing.title : shorten(change.title, MAX_TITLE_CHARS),
        refs: publicRefs(change.refs, existing.refs),
      }, change);
      if (!sameTopic(next, existing)) next.updatedAt = at;
      topics.set(existing.id, next);
      changed.add(existing.id);
    } else {
      const id = newId();
      topics.set(id, withWaiting(withNote({
        id, kind: change.kind, title: shorten(change.title, MAX_TITLE_CHARS),
        note: "", refs: publicRefs(change.refs), createdAt: at, updatedAt: at,
      }, change.note), change));
      changed.add(id);
    }
  }
  const drift = [...doc.drift, ...update.drift.map(({ note, refs }) => ({
    note: shorten(note, MAX_NOTE_CHARS), at, refs: publicRefs(refs),
  }))].slice(-MAX_DRIFT);
  const next = [...topics.values()];
  const closed = closedAfter(doc, next, "keeper", at, (id) => reasons.get(id));
  return { ...doc, topics: keepTopics(next, changed), drift, ...(closed && { closed }) };
}

/** The daily check: drops an open loop, moves it to a digest, or says who it waits for. It ignores all other changes. */
export function applyDailyCheck(
  doc: Readonly<Memory>, update: ReturnType<typeof parseKeeperResult>, at: number, shownTopics: ReadonlyMap<string, Topic>,
  shownTexts?: ReadonlyMap<string, ShownTexts>,
): Memory {
  const topics = new Map(doc.topics.map((topic) => [topic.id, topic]));
  const changed = new Set<string>();
  const reasons = new Map<string, string>();
  const text = (value: unknown) => typeof value === "string" && oneLine(value) !== "";
  for (let change of update.topics) {
    const topic = change.id === undefined ? undefined : topics.get(change.id);
    // A topic that changed after the prompt stays as it is.
    if (topic?.kind !== "open" || !sameTopic(topic, shownTopics.get(topic.id))) continue;
    change = withoutEchoes(change, topic, shownTexts?.get(topic.id));
    if ("note" in change && change.dropped) {
      reasons.set(topic.id, shorten(change.note, MAX_NOTE_CHARS));
      topics.delete(topic.id);
    } else if ("note" in change && change.kind === "digest") {
      // Here the note is only the reason. The stored title and note stay.
      reasons.set(topic.id, shorten(change.note, MAX_NOTE_CHARS));
      topics.set(topic.id, withWaiting({ ...topic, kind: "digest", updatedAt: at }, {}));
      changed.add(topic.id);
    } else if (topic.waitsOn === undefined && !topic.closeOrKeep && text(change.waitsOn) && text(change.question)) {
      // The list shows a loop as waiting only with a person and a question, so a tag needs both.
      topics.set(topic.id, withWaiting({ ...topic, updatedAt: at }, { waitsOn: change.waitsOn, question: change.question }));
      changed.add(topic.id);
    }
  }
  const next = [...topics.values()];
  const closed = closedAfter(doc, next, "keeper", at, (id) => reasons.get(id));
  return { ...doc, topics: keepTopics(next, changed), ...(closed && { closed }) };
}

export function renderMemory(doc: Readonly<Memory>, maxChars: number): string | undefined {
  const cite = (refs: string[]) => refs.length ? " (refs: " + refs.join(", ") + ")" : "";
  const labels = { open: "Open", decision: "Decision", digest: "Digest" };
  const topicLine = ({ kind, title, note, refs }: Topic) =>
    "- " + labels[kind] + ": " + oneLine(title) + ": " + oneLine(note) + cite(refs);
  const lines = [
    ...doc.topics.filter(({ kind }) => kind !== "digest").map(topicLine),
    ...doc.plan.goals.map((goal) => "- Goal: " + oneLine(goal)),
    ...doc.plan.nextSteps.map((step) => "- Next step: " + oneLine(step)),
    ...doc.drift.map(({ note, refs }) => "- Drift: " + oneLine(note) + cite(refs)),
    ...doc.topics.filter(({ kind }) => kind === "digest").map(topicLine),
  ];
  let text = "";
  for (const line of lines) {
    const next = text ? text + "\n" + line : line;
    if (next.length > maxChars) break;
    text = next;
  }
  return text || undefined;
}

export function threadDigest(id: string, title: string, note: string): Topic {
  return { id: "th_" + id, kind: "digest", title: shorten(oneLine(title), MAX_TITLE_CHARS), note: shorten(note, MAX_NOTE_CHARS), refs: [] };
}

export function putThreadDigest(topics: readonly Topic[], digest: Topic, at: number) {
  const existing = topics.find(({ id }) => id === digest.id);
  const stamped: Topic = { ...digest, createdAt: existing?.createdAt ?? at, updatedAt: at };
  return keepTopics([...topics.filter(({ id }) => id !== digest.id), stamped], new Set([digest.id]));
}

function isThreadDigest({ id }: Topic) {
  return id.startsWith("th_");
}
