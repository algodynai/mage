// The board of a project: the data that the page draws. All rules about groups and texts are here.
import os from "node:os";
import path from "node:path";
import type { MemoryFile, Project, ProjectStore } from "./store.js";
import { HIDDEN_TEXT, shownText, taskList, type TaskHost } from "./tasks.js";
import { triggerList, type TriggerHost } from "./triggers.js";

const GROUPS = ["needs_you", "not_running", "working", "todo", "done"] as const;
type ShownTask = Awaited<ReturnType<typeof taskList>>["tasks"][number];

export type BoardTask = {
  title: string;
  text?: string;
  pr?: { label: string; url: string };
  /** Opens the log. */
  runId?: string;
  /** Working: the start of the worker. */
  since?: string;
  ended?: { how: "failed" | "stopped"; at?: string };
};
export type BoardTrigger = Pick<Awaited<ReturnType<typeof triggerList>>[number], "kind" | "label" | "state">;
export type BoardData = {
  /** The time of the gateway, so that a wrong clock in the browser does no harm. */
  now: string;
  groups: { id: (typeof GROUPS)[number]; count: number; tasks: BoardTask[] }[];
  /** A removed task still counts as a past task. */
  hadTasks?: true;
  /** tasks.json cannot be read. The Files tab still works. */
  tasksFailed?: true;
  /** What the project listens for, the oldest first. */
  triggers: BoardTrigger[];
  rules: string[];
  newRule?: { text: string; addedAt: string };
  notes: string;
  changed: { rules?: string; notes?: string };
  editable: Record<MemoryFile, boolean>;
  folder?: { name: string; path: string };
};

function prLink(url: string) {
  const number = /\/(\d+)\/?(?:[?#].*)?$/.exec(url)?.[1];
  return { label: number ? `PR #${number}` : "PR", url };
}

/** The first sentence or line, at most 200 characters. */
function reason(error = "") {
  const sentence = /^.*?(?:[.!?](?=\s|$)|$)/m.exec(error.trim())![0];
  return sentence.slice(0, 200) || "The worker ended without an error text.";
}

/** The second line of a row. */
function secondLine({ status, reason: how, note, question, updatedAt, worker }: ShownTask) {
  if (status === "needs_you") return [question, note].filter(Boolean).join(" ");
  if (status === "working") return worker?.progress ?? note;
  if (status !== "not_running") return note;
  // An older note is about the time before the worker ended.
  const next = worker?.finishedAt && updatedAt > worker.finishedAt ? note : undefined;
  if (how === "stopped") return next ?? "The worker was stopped.";
  return [reason(worker?.error), next].filter(Boolean).join(" ");
}

function boardTask(task: ShownTask): BoardTask {
  const { title, status, reason: how, prUrl, worker } = task;
  const text = secondLine(task);
  return {
    title,
    ...(text && { text }),
    ...(status === "done" && prUrl && { pr: prLink(prUrl) }),
    ...(worker && { runId: worker.runId }),
    ...(status === "working" && worker && { since: worker.startedAt }),
    ...(how && { ended: { how, ...(worker?.finishedAt && { at: worker.finishedAt }) } }),
  };
}

async function boardGroups(host: TaskHost, store: ProjectStore, project: Project, paths: boolean): Promise<BoardData["groups"]> {
  const { tasks, doneCount } = await taskList(host, store, project, paths);
  return GROUPS.map((id) => {
    const own = tasks.filter((task) => task.status === id);
    return { id, count: id === "done" ? doneCount : own.length, tasks: own.map(boardTask) };
  }).filter((group) => group.tasks.length);
}

export function memoryAccess(paths: boolean, editable: boolean) {
  const lines = (text: string) => text.split(/\r\n|\n|\r/);
  return {
    editable,
    show: (text: string) => paths ? text : text.split(/(\r\n|\n|\r)/).map((part, i) => i % 2 ? part : shownText(part, false)).join(""),
    hasHiddenLine: (text: string) => lines(text).some((line) => shownText(line, paths) === HIDDEN_TEXT),
  };
}

async function files(store: ProjectStore, { owner, id, newRule }: Project, paths: boolean, editable: boolean) {
  const { rules, notes } = await store.memory(owner, id);
  const { show, hasHiddenLine } = memoryAccess(paths, editable);
  return {
    rules: rules.map(show),
    notes: show(notes),
    editable: { rules: editable && !rules.some(hasHiddenLine), notes: editable && !hasHiddenLine(notes) },
    ...(newRule && show(newRule.text) === newRule.text && { newRule }),
    changed: await store.changed(owner, id),
  };
}

/** A one-time schedule that ran is over. An archived project listens for nothing. A broken list takes away only itself. */
async function boardTriggers(host: TriggerHost, project: Project, paths: boolean): Promise<BoardTrigger[]> {
  if (project.status === "archived") return [];
  const list = await triggerList(host, project, paths).catch((error: Error) => {
    host.context.logger.warn(`[projects] Cannot read the triggers: ${error.message}`);
    return [];
  });
  return list
    .filter(({ state, schedule, lastRunAt }) => !(state === "off" && schedule?.runAt && lastRunAt))
    .map(({ kind, label, state }) => ({ kind, label, state }));
}

function folder(dir: string | undefined) {
  if (!dir) return undefined;
  const home = os.homedir();
  const relative = path.relative(home, dir);
  const inHome = !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
  return { name: path.basename(dir) || dir, path: inHome ? relative ? `~${path.sep}${relative}` : "~" : dir };
}

export async function boardData(host: TaskHost, triggerHost: TriggerHost, project: Project, paths: boolean, editable: boolean): Promise<BoardData> {
  const { store } = triggerHost;
  const history = await store.hasHadTasks(project.owner, project.id).catch(() => undefined);
  return {
    now: new Date().toISOString(),
    groups: history !== undefined ? await boardGroups(host, store, project, paths) : [],
    ...(history && { hadTasks: true }),
    ...(history === undefined && { tasksFailed: true }),
    triggers: await boardTriggers(triggerHost, project, paths),
    ...(paths && { folder: folder(project.projectDir) }),
    ...await files(store, project, paths, editable),
  };
}
