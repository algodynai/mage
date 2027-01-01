// The task list of a project: the `project_task` tool and what each reader of the list sees.
import { getSubagentRun } from "@mage/extension-subagents";
import type { ExtensionContext } from "@mage/shared";
import { plainText, previewText } from "@mage/shared/plain-text";
import { z } from "zod";
import { MAX_NOTE, MAX_QUESTION, MAX_TITLE, type Project, type ProjectStore, type Task } from "./store.js";

const DONE_SHOWN = 20;

export const TaskInputSchema = z.object({
  action: z.enum(["add", "update", "remove", "list"]),
  task: z.string().optional(),
  title: z.string().trim().min(1).max(MAX_TITLE).optional(),
  status: z.enum(["todo", "in_progress", "needs_you", "done"]).optional(),
  note: z.string().trim().max(MAX_NOTE).optional(),
  question: z.string().trim().min(1).max(MAX_QUESTION).optional(),
  runId: z.string().trim().optional(),
  prUrl: z.union([z.literal(""), z.string().trim().url().regex(/^https?:/i, "prUrl must be an http or https URL")]).optional(),
}).strict();
type TaskInput = z.infer<typeof TaskInputSchema>;

/** An empty value clears the field. */
const optional = (value: string | undefined, before: string | undefined) => value === undefined ? before : value || undefined;

/** A field with a drawn block is saved as text, cut at its limit. Another field stays as it is. */
function readable({ title, note, question, ...input }: TaskInput): TaskInput {
  const changed = (value: string, convert: (text: string) => string, limit: number) => {
    const text = convert(value);
    return text === value ? value : text.slice(0, limit);
  };
  const oneLine = (value: string) => {
    const text = previewText(value);
    return text === value ? value : text.replace(/\s+/g, " ");
  };
  return {
    ...input,
    ...(title !== undefined && { title: changed(title, oneLine, MAX_TITLE) }),
    ...(note !== undefined && { note: changed(note, plainText, MAX_NOTE) }),
    ...(question !== undefined && { question: changed(question, oneLine, MAX_QUESTION) }),
  };
}

function changedTask(input: TaskInput, before: Task | undefined, id: string): Task {
  const title = input.title ?? before?.title;
  if (!title) throw new Error("A new task needs a title.");
  const status = input.status ?? before?.status ?? "todo";
  if (status !== "needs_you" && input.question !== undefined) throw new Error("A question goes only with the status needs_you.");
  const question = status === "needs_you" ? input.question ?? before?.question : undefined;
  if (status === "needs_you" && !question) throw new Error("A task with the status needs_you needs a question.");
  const now = new Date().toISOString();
  const note = optional(input.note, before?.note);
  const runId = optional(input.runId, before?.runId);
  const prUrl = optional(input.prUrl, before?.prUrl);
  return {
    id, title, status,
    ...(note && { note }), ...(question && { question }), ...(runId && { runId }), ...(prUrl && { prUrl }),
    createdAt: before?.createdAt ?? now, updatedAt: now,
  };
}

/** What the task list needs of the gateway. */
export type TaskHost = Pick<ExtensionContext,
  "logger" | "postThreadQuestion" | "withdrawThreadQuestion" | "waitingThreadQuestions"> & { dataDir: string };

/** One project and one task name one question. */
const questionKey = (projectId: string, taskId: string) => `${projectId}/${taskId}`;

/** The run of a task, from the disk, with its live status. Only a run of the person and the lead. */
const readRun = ({ dataDir }: TaskHost, { owner, leadAgentId }: Project, runId: string) =>
  // A read emits nothing.
  getSubagentRun({ dataDir, emit: () => {} }, runId, { owner, agentId: leadAgentId });
type Run = NonNullable<Awaited<ReturnType<typeof readRun>>>;

/** A text of a task or a worker can name a folder of the server. */
const SERVER_PATH = /(^|[^\w./])\/[^\s/]|file:\/\//;
export const HIDDEN_TEXT = "Hidden, because it names a folder of the server.";

/** `paths` is false for a person who cannot choose a folder. */
export const shownText = (text: string, paths: boolean) => paths || !SERVER_PATH.test(text) ? text : HIDDEN_TEXT;

function workerOf(run: Run, paths: boolean) {
  const shown = (text: string) => shownText(text, paths);
  const ended = run.status !== "starting" && run.status !== "running";
  // A restart can leave a run without an end time.
  const finishedAt = ended ? run.finishedAt ?? run.lastActiveAt : undefined;
  const progress = previewText(run.updates?.at(-1)?.text ?? run.latestOutput ?? "");
  return {
    runId: run.id, label: shown(run.label), status: run.status, startedAt: run.startedAt,
    ...(finishedAt && { finishedAt }), ...(progress && { progress: shown(progress) }), ...(run.lastError && { error: shown(run.lastError) }),
  };
}

/** The shown state, from the task, its run and its question. It stores nothing. */
function shownState({ status }: Task, run: Run | null, asks: boolean) {
  // The person marked the question as handled, or its post failed.
  if (status === "needs_you") return asks ? { status } : { status: "todo" as const, questionClosed: true };
  if (status !== "in_progress") return { status };
  if (run?.status === "error") return { status: "not_running" as const, reason: "failed" as const };
  if (run?.status === "interrupted") return { status: "not_running" as const, reason: "stopped" as const };
  return { status: "working" as const };
}

async function shownTasks(host: TaskHost, project: Project, tasks: Task[], paths: boolean) {
  const waiting = tasks.some((task) => task.status === "needs_you")
    ? new Set(await host.waitingThreadQuestions!(project.leadAgentId, project.owner))
    : new Set<string>();
  return Promise.all(tasks.map(async (task) => {
    const run = task.runId ? await readRun(host, project, task.runId) : null;
    const asks = waiting.has(questionKey(project.id, task.id));
    const { title, note, question } = task;
    return {
      ...task, title: shownText(title, paths),
      ...(note && { note: shownText(note, paths) }), ...(question && { question: shownText(question, paths) }),
      ...shownState(task, run, asks), ...(run && { worker: workerOf(run, paths) }),
    };
  }));
}

/**
 * Takes away each question of a project, also a handled one. A broken task list still gives the ones that wait.
 */
export async function withdrawProjectQuestions(host: TaskHost, store: ProjectStore, { id, leadAgentId, owner }: Project) {
  const waiting = await host.waitingThreadQuestions!(leadAgentId, owner);
  const tasks = await store.tasks(owner, id).catch(() => []);
  const keys = new Set([
    ...waiting.filter((key) => key.startsWith(questionKey(id, ""))),
    ...tasks.filter((task) => task.status === "needs_you").map((task) => questionKey(id, task.id)),
  ]);
  for (const key of keys) {
    await host.withdrawThreadQuestion!(leadAgentId, owner, key);
  }
}

/** After the save of a change: the question of the task goes to Open loops, or leaves it. */
async function syncQuestion(
  host: TaskHost, store: ProjectStore, { id, leadAgentId, owner, threadId }: Project, input: TaskInput,
  { task, before }: { task: Task; before: Task | undefined }, paths: boolean,
) {
  const key = questionKey(id, task.id);
  if (input.action !== "remove" && task.status === "needs_you") {
    // An archived project asks nothing. This read is in the write queue, so an archive cannot pass it.
    if ((await store.get(owner, id)).status === "archived") return;
    // A change of another field does not open a handled question again: it only updates one that waits.
    const ifWaiting = input.status === undefined && task.question === before?.question;
    const shown = (text: string) => shownText(text, paths);
    const context = [`**Task:** ${shown(task.title)}`, task.note && shown(task.note), task.prUrl && `PR: ${task.prUrl}`]
      .filter(Boolean).join("\n\n");
    await host.postThreadQuestion!(leadAgentId, owner, threadId,
      { key, question: shown(task.question!), context, ...(ifWaiting && { ifWaiting }) });
  } else if (before && (input.action === "remove" || input.status !== undefined || before.status === "needs_you")) {
    await host.withdrawThreadQuestion!(leadAgentId, owner, key);
  }
}

/** All tasks that are not done, the newest done tasks and the number of done tasks, in the order of the adds. */
export async function taskList(host: TaskHost, store: ProjectStore, project: Project, paths: boolean) {
  const { owner, id } = project;
  const tasks = await store.tasks(owner, id);
  const done = tasks.filter((task) => task.status === "done").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const older = new Set(done.slice(DONE_SHOWN).map((task) => task.id));
  return { tasks: await shownTasks(host, project, tasks.filter((task) => !older.has(task.id)), paths), doneCount: done.length };
}

/**
 * What the sidebar says about the tasks of each project of one person: their numbers, and the first question that
 * waits. It reads no worker, and asks for the waiting questions once for each lead. A failed read takes away only the
 * fields that need it.
 */
export function sidebarTasks(host: TaskHost, store: ProjectStore, paths: boolean) {
  const asked = new Map<string, Promise<Set<string>>>();
  const waitingOf = ({ leadAgentId, owner }: Project) => {
    const keys = asked.get(leadAgentId)
      ?? (async () => new Set(await host.waitingThreadQuestions!(leadAgentId, owner)))();
    asked.set(leadAgentId, keys);
    return keys;
  };
  const warn = (what: string) => (error: unknown) => {
    host.logger.warn(`[projects] Cannot read ${what}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  };
  return async (project: Project) => {
    const tasks = await store.tasks(project.owner, project.id).catch(warn("a task list"));
    if (!tasks) return {};
    const waiting = tasks.some((task) => task.status === "needs_you")
      ? await waitingOf(project).catch(warn("the questions"))
      : undefined;
    const question = tasks.find((task) =>
      shownState(task, null, !!waiting?.has(questionKey(project.id, task.id))).status === "needs_you")?.question;
    return {
      tasks: { done: tasks.filter((task) => task.status === "done").length, total: tasks.length },
      ...(question && { question: shownText(question, paths) }),
    };
  };
}

export async function runTaskTool(
  host: TaskHost, store: ProjectStore, project: Project, input: TaskInput, paths: boolean, changed: () => void,
) {
  const { owner, id } = project;
  if (input.action === "list") return taskList(host, store, project, paths);
  if (input.action !== "add" && !input.task) throw new Error(`The action ${input.action} needs the ID of the task.`);
  const { task: result } = await store.changeTasks(owner, id, async (tasks, newId) => {
    const before = input.action === "add" ? undefined : tasks.find((task) => task.id === input.task);
    if (input.action !== "add" && !before) throw new Error("This project has no task with this ID.");
    if (input.action === "remove") {
      return { tasks: tasks.filter((task) => task !== before), result: { task: before!, before } };
    }
    const task = changedTask(readable(input), before, before?.id ?? newId());
    // Only the call that links a run checks it: a resume can move a run to another thread later.
    if (task.runId && task.runId !== before?.runId &&
      (await readRun(host, project, task.runId))?.sessionId !== `thread:${project.threadId}`) {
      throw new Error("Link only a worker that you started in this thread, by its runId.");
    }
    return { tasks: before ? tasks.map((item) => item === before ? task : item) : [...tasks, task], result: { task, before } };
  }, async (saved) => {
    changed();
    try {
      await syncQuestion(host, store, project, input, saved, paths);
    } catch (error) {
      host.logger.warn(`[projects] Open loops failed: ${error instanceof Error ? error.message : String(error)}`);
      // No cause: it can name a folder of the server.
      const { id: taskId, status } = saved.task;
      throw new Error(`The task "${taskId}" is saved, but Open loops did not take the change of its question. ` +
        (input.action === "remove" ? "The task is removed: close the question with open_loops_withdraw."
          : `Call project_task with action "update", task "${taskId}" and status "${status}". Do not add the task again.`));
    }
  });
  return input.action === "remove" ? { removed: result.id } : (await shownTasks(host, project, [result], paths))[0]!;
}
