// The only code that reads and writes the project registry and the project files.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { UserFacingError } from "@mage/shared";

export type Project = {
  id: string;
  title: string;
  leadAgentId: string;
  threadId: string;
  owner: string;
  machine: string;
  projectDir?: string;
  repoUrl?: string;
  /** Mage made the folder in the Projects folder. A path alone does not show this. */
  folderMade?: boolean;
  status: "active" | "archived";
  createdAt: string;
};
export type ProjectMemory = { rules: string[]; notes: string };
export type NewProject = Omit<Project, "id" | "status" | "createdAt">;

const SLUG = /^[a-z0-9-]+$/;
export const MAX_TITLE = 120;
const MAX_RULE = 500;
const MAX_NOTES = 8000;
/** One write at a time for each data folder, also across stores after an extension restart. */
const writes = new Map<string, Promise<unknown>>();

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

export function createProjectStore(dir: string) {
  const registry = path.join(dir, "registry.json");
  const rulesFile = (id: string) => path.join(dir, id, "preferences.md");
  const notesFile = (id: string) => path.join(dir, id, "notes.md");

  const all = async () => JSON.parse(await readText(registry) ?? "[]") as Project[];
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

  function changeRules(owner: string, id: string, change: (rules: string[]) => string[]) {
    return write(async () => {
      const current = await memory(owner, id);
      const rules = change(current.rules);
      await replaceFile(rulesFile(id), rules.map((rule) => `${rule}\n`).join(""));
      return { ...current, rules };
    });
  }

  return {
    get,
    memory,
    /** The records of all owners, only to keep a new folder apart from the folders that they name. */
    folders: async () => (await all()).map(({ owner, projectDir, folderMade }) => ({ owner, projectDir, folderMade })),
    list: async (owner: string) => (await usable()).filter((project) => project.owner === owner),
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
    setArchived: (owner: string, id: string, archived: boolean) => write(async () => {
      const project: Project = { ...await get(owner, id), status: archived ? "archived" : "active" };
      await save((await all()).map((item) => item.id === id && item.owner === owner ? project : item));
      return project;
    }),
    rename: (owner: string, id: string, name: string) => write(async () => {
      const title = name.trim();
      if (!title) throw new UserFacingError("A project needs a name.");
      if (title.length > MAX_TITLE) throw new UserFacingError(`A project name can have at most ${MAX_TITLE} characters.`);
      const project: Project = { ...await get(owner, id), title };
      await save((await all()).map((item) => item.id === id && item.owner === owner ? project : item));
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
