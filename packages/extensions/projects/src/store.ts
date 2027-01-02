// The only code that reads and writes the project registry and the project files.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { UserFacingError, type LeadModel } from "@mage/shared";
import { z } from "zod";

export type Project = {
  id: string;
  title: string;
  leadAgentId: string;
  threadId: string;
  owner: string;
  machine: string;
  projectDir?: string;
  repoUrl?: string;
  /** The model and the thinking level of the Lead in this project. A missing part follows the Lead agent. */
  leadModel?: LeadModel;
  /** Mage made the folder in the Projects folder. A path alone does not show this. */
  folderMade?: boolean;
  /** The rule that was added last, for the mark on the board. */
  newRule?: { text: string; addedAt: string };
  status: "active" | "archived";
  createdAt: string;
};
export type ProjectMemory = { rules: string[]; notes: string };
export type MemoryFile = keyof ProjectMemory;

export const MAX_NOTE = 500;
export const MAX_QUESTION = 240;
const TaskSchema = z.object({
  /** Short, and not used again in this project. */
  id: z.string(),
  title: z.string(),
  status: z.enum(["todo", "in_progress", "needs_you", "done"]),
  note: z.string().optional(),
  question: z.string().optional(),
  runId: z.string().optional(),
  prUrl: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof TaskSchema>;
/** `next` numbers the next ID, so a removed ID never comes back. */
const TaskFileSchema = z.object({ next: z.number().int().positive(), tasks: z.array(TaskSchema) });
const TriggerSchema = z.object({
  id: z.string(),
  kind: z.enum(["schedule", "webhook"]),
  label: z.string(),
  /** The job ID or the webhook name. */
  source: z.string(),
  /** Webhooks only: the switch of a webhook belongs to the person. */
  paused: z.boolean().optional(),
  createdAt: z.string(),
});
export type Trigger = z.infer<typeof TriggerSchema>;
const TriggerFileSchema = z.object({ triggers: z.array(TriggerSchema) });

export type NewProject = Omit<Project, "id" | "status" | "createdAt">;

const SLUG = /^[a-z0-9-]+$/;
export const MAX_TITLE = 120;
export const MAX_RULE = 500;
export const MAX_NOTES = 8000;
/** One write at a time for each data folder, also across stores after an extension restart. */
const writes = new Map<string, Promise<unknown>>();

/** An empty setting is no setting. */
export const storedLeadModel = (choice?: LeadModel | null): LeadModel | undefined =>
  choice?.model || choice?.thinking ? choice : undefined;

export function checkNotes(notes: string): void {
  if (notes.length > MAX_NOTES) throw new Error(`Notes can have at most ${MAX_NOTES} characters.`);
}

function ruleLine(rule: string): string {
  const line = rule.trim();
  if (!line || /[\r\n]/.test(line)) throw new Error("A rule must be one line of text.");
  if (line.length > MAX_RULE) throw new Error(`A rule can have at most ${MAX_RULE} characters.`);
  return line;
}

async function refuseSymlink(file: string): Promise<void> {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (stat?.isSymbolicLink()) throw new Error(`Projects refuses the symlink ${file}.`);
}

async function readText(file: string): Promise<string | undefined> {
  await refuseSymlink(path.dirname(file));
  await refuseSymlink(file);
  return fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function replaceFile(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await refuseSymlink(path.dirname(file));
  await refuseSymlink(file);
  const temp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, text, { mode: 0o600 });
  await fs.rename(temp, file);
}

async function readRegistry(dir: string): Promise<Project[]> {
  return JSON.parse(await readText(path.join(dir, "registry.json")) ?? "[]") as Project[];
}

export async function countActiveProjects(dir: string): Promise<number> {
  return (await readRegistry(dir)).filter((project) => project.status === "active").length;
}

export async function projectForThread(dir: string, owner: string, lead: string, thread: string) {
  const project = (await readRegistry(dir)).find((item) => item.owner === owner && item.leadAgentId === lead && item.threadId === thread);
  return project && {
    id: project.id, title: project.title, archived: project.status === "archived",
    ...(project.leadModel && { leadModel: project.leadModel }),
  };
}

export function createProjectStore(dir: string) {
  const registry = path.join(dir, "registry.json");
  const rulesFile = (id: string) => path.join(dir, id, "preferences.md");
  const notesFile = (id: string) => path.join(dir, id, "notes.md");
  const tasksFile = (id: string) => path.join(dir, id, "tasks.json");

  const triggersFile = (id: string) => path.join(dir, id, "triggers.json");

  const all = () => readRegistry(dir);
  /** The records whose ID can name a folder. An edited ID such as `../x` must not leave the data folder. */
  const usable = async () => (await all()).filter((project) => SLUG.test(project.id));
  const save = (projects: Project[]) => replaceFile(registry, `${JSON.stringify(projects, null, 2)}\n`);

  function write<T>(task: () => Promise<T>): Promise<T> {
    const next = (writes.get(dir) ?? Promise.resolve()).then(task, task);
    writes.set(dir, next.catch(() => undefined));
    return next;
  }

  /** Every read and change of one project goes through this owner check. */
  async function get(owner: string, id: string): Promise<Project> {
    const project = (await usable()).find((item) => item.id === id && item.owner === owner);
    if (!project) throw new Error("Project not found");
    return project;
  }

  async function memory(owner: string, id: string): Promise<ProjectMemory> {
    await get(owner, id);
    return {
      rules: (await readText(rulesFile(id)) ?? "").split("\n").filter(Boolean),
      notes: await readText(notesFile(id)) ?? "",
    };
  }

  async function taskFile(owner: string, id: string): Promise<z.infer<typeof TaskFileSchema>> {
    await get(owner, id);
    const text = await readText(tasksFile(id));
    if (text === undefined) return { next: 1, tasks: [] };
    try {
      return TaskFileSchema.parse(JSON.parse(text));
    } catch {
      // No cause and no path: the person can lack the right to see a server path.
      throw new Error("The file tasks.json of this project is broken. Ask an admin to repair it.");
    }
  }

  async function triggers(owner: string, id: string): Promise<Trigger[]> {
    await get(owner, id);
    const text = await readText(triggersFile(id));
    if (text === undefined) return [];
    try {
      return TriggerFileSchema.parse(JSON.parse(text)).triggers;
    } catch {
      throw new Error("The file triggers.json of this project is broken. Ask an admin to repair it.");
    }
  }

  /** Saves a change of the record. It runs inside the write queue. */
  const saveRecord = async (project: Project) =>
    save((await all()).map((item) => item.id === project.id && item.owner === project.owner ? project : item));

  function changeRules(owner: string, id: string, change: (rules: string[]) => string[]) {
    return write(async () => {
      const current = await memory(owner, id);
      const rules = change(current.rules);
      await replaceFile(rulesFile(id), rules.map((rule) => `${rule}\n`).join(""));
      const { newRule, ...project } = await get(owner, id);
      const added = rules.find((rule) => !current.rules.includes(rule));
      // Mage does not know the source of a rule, only when it came.
      if (added) await saveRecord({ ...project, newRule: { text: added, addedAt: new Date().toISOString() } });
      else if (newRule && !rules.includes(newRule.text)) await saveRecord(project);
      return { ...current, rules };
    });
  }

  return {
    get,
    memory,
    /** The time of the last change of the rules and of the notes. */
    changed: async (owner: string, id: string) => {
      await get(owner, id);
      const [rules, notes] = await Promise.all([rulesFile(id), notesFile(id)].map((file) =>
        fs.stat(file).then((stat) => stat.mtime.toISOString(), () => undefined)));
      return { ...(rules && { rules }), ...(notes && { notes }) };
    },
    editMemory: (
      owner: string, id: string, file: MemoryFile, start: string, draft: string,
      access: () => Promise<{ show: (text: string) => string; editable: boolean; hasHiddenLine: (text: string) => boolean } | undefined>,
    ) => write(async () => {
      const permission = await access();
      if (!permission) return { status: 404 as const };
      if (!permission.editable) return { status: 403 as const };
      const memoryNow = await memory(owner, id);
      const current = file === "rules" ? memoryNow.rules.join("\n") : memoryNow.notes;
      const editable = !permission.hasHiddenLine(current);
      if (current !== start) return { status: 409 as const, text: permission.show(current), editable };
      if (!editable) return { status: 403 as const };

      let text: string;
      try {
        if (file === "rules") {
          text = [...new Set(draft.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean).map(ruleLine))].join("\n");
        } else {
          checkNotes(draft);
          text = draft.trim() ? draft : "";
        }
      } catch {
        return { status: 400 as const };
      }
      if (permission.hasHiddenLine(text)) return { status: 422 as const };
      if (text !== current) {
        const target = file === "rules" ? rulesFile(id) : notesFile(id);
        await replaceFile(target, file === "rules" && text ? `${text}\n` : text);
        if (file === "rules") {
          const { newRule, ...project } = await get(owner, id);
          if (newRule && !text.split("\n").includes(newRule.text)) await saveRecord(project);
        }
      }
      return { status: 200 as const, text: permission.show(text), editable: true };
    }),
    /** The key that signs the board tokens. It stays, so an open board continues after a restart. */
    boardKey: () => write(async () => {
      const file = path.join(dir, "board.key");
      const saved = Buffer.from(await readText(file) ?? "", "hex");
      if (saved.length === 32) return saved;
      const key = randomBytes(32);
      await replaceFile(file, key.toString("hex"));
      return key;
    }),
    /** The records of all owners, only to keep a new folder apart from the folders that they name. */
    folders: async () => (await all()).map(({ owner, projectDir, folderMade }) => ({ owner, projectDir, folderMade })),
    list: async (owner: string) => (await usable()).filter((project) => project.owner === owner),
    tasks: async (owner: string, id: string) => (await taskFile(owner, id)).tasks,
    hasHadTasks: async (owner: string, id: string) => (await taskFile(owner, id)).next > 1,
    /** One change of the task list. `saved` runs after the save and before the next write of this store. */
    changeTasks: <T>(
      owner: string, id: string,
      change: (tasks: Task[], newId: () => string) => Promise<{ tasks: Task[]; result: T }>,
      saved?: (result: T) => Promise<void>,
    ) => write(async () => {
      const { tasks, ...file } = await taskFile(owner, id);
      let next = file.next;
      const changed = await change(tasks, () => `t${next++}`);
      await replaceFile(tasksFile(id), `${JSON.stringify({ next, tasks: changed.tasks }, null, 2)}\n`);
      await saved?.(changed.result);
      return changed.result;
    }),
    triggers,
    changeTriggers: (owner: string, id: string, change: (triggers: Trigger[]) => Trigger[]) => write(async () => {
      const next = change(await triggers(owner, id));
      await replaceFile(triggersFile(id), `${JSON.stringify({ triggers: next }, null, 2)}\n`);
    }),
    create: (input: NewProject, notes = "") => write(async () => {
      checkNotes(notes);
      const slug = input.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "") || "project";
      const projects = await all();
      // The random part is short: take an ID only when no record and no folder has it.
      const reserveId = async (): Promise<string> => {
        const id = `${slug}-${randomBytes(3).toString("hex")}`;
        if (projects.some((project) => project.id === id)) return reserveId();
        try {
          await fs.mkdir(path.join(dir, id));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") return reserveId();
          throw error;
        }
        return id;
      };
      await fs.mkdir(dir, { recursive: true });
      const project: Project = {
        ...input,
        id: await reserveId(),
        status: "active",
        createdAt: new Date().toISOString(),
      };
      await replaceFile(rulesFile(project.id), "");
      await replaceFile(notesFile(project.id), notes);
      await save([...projects, project]);
      return project;
    }),
    /** `saved` runs before the next write of this store. */
    setArchived: (owner: string, id: string, archived: boolean, saved?: (project: Project) => Promise<void>) => write(async () => {
      const project: Project = { ...await get(owner, id), status: archived ? "archived" : "active" };
      await saveRecord(project);
      await saved?.(project);
      return project;
    }),
    setLeadModel: (owner: string, id: string, choice: LeadModel | null) => write(async () => {
      const project: Project = { ...await get(owner, id), leadModel: storedLeadModel(choice) };
      await saveRecord(project);
      return project;
    }),
    rename: (owner: string, id: string, name: string) => write(async () => {
      const title = name.trim();
      if (!title) throw new UserFacingError("A project needs a name.");
      if (title.length > MAX_TITLE) throw new UserFacingError(`A project name can have at most ${MAX_TITLE} characters.`);
      const project: Project = { ...await get(owner, id), title };
      await saveRecord(project);
      return project;
    }),
    addRule: async (owner: string, id: string, rule: string) => {
      const line = ruleLine(rule);
      return changeRules(owner, id, (rules) => rules.includes(line) ? rules : [...rules, line]);
    },
    removeRule: async (owner: string, id: string, rule: string) => {
      const line = ruleLine(rule);
      return changeRules(owner, id, (rules) => rules.filter((item) => item !== line));
    },
    setNotes: (owner: string, id: string, notes: string) => write(async () => {
      checkNotes(notes);
      const current = await memory(owner, id);
      await replaceFile(notesFile(id), notes);
      return { ...current, notes };
    }),
  };
}

export type ProjectStore = ReturnType<typeof createProjectStore>;
