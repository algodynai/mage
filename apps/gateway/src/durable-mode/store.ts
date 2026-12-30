import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getUserSessionsPath } from "@mage/extension-multi-user/isolation";

export type DurableMode = { enabled: boolean; updatedAt?: string; threadsAsTabs: boolean };

const writes = new Map<string, Promise<DurableMode>>();

export function durableModeTime(updatedAt: unknown): number {
  const time = typeof updatedAt === "string" ? Date.parse(updatedAt) : NaN;
  return Number.isFinite(time) ? time : -Infinity;
}

export class DurableModeStore {
  private readonly file: string;

  constructor(dataDir: string, readonly userId?: string) {
    if (userId !== undefined && !/^[a-zA-Z0-9_-]{1,100}$/.test(userId)) throw new Error("Invalid user id");
    this.file = path.join(path.dirname(getUserSessionsPath(userId, dataDir)), "durable-mode.json");
  }

  async get(): Promise<boolean> {
    return (await this.read()).enabled;
  }

  async read(): Promise<DurableMode> {
    try {
      const setting = JSON.parse(await fs.readFile(this.file, "utf8")) as Partial<DurableMode> | null;
      const updatedAt = setting?.updatedAt;
      return {
        enabled: setting?.enabled === true,
        ...(typeof updatedAt === "string" && durableModeTime(updatedAt) !== -Infinity ? { updatedAt } : {}),
        threadsAsTabs: setting?.threadsAsTabs !== false,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { enabled: false, threadsAsTabs: true };
      throw error;
    }
  }

  set(enabled: boolean, updatedAt?: string): Promise<DurableMode> {
    return this.update((current) => {
      const time = updatedAt === undefined ? Date.now() : durableModeTime(updatedAt);
      if (updatedAt !== undefined && time <= durableModeTime(current.updatedAt)) return current;
      return { ...current, enabled, updatedAt: new Date(time).toISOString() };
    });
  }

  /** Not a change of Durable mode: `updatedAt` stays, so linked gateways see nothing new. */
  setThreadsAsTabs(threadsAsTabs: boolean): Promise<DurableMode> {
    return this.update((current) => ({ ...current, threadsAsTabs }));
  }

  /** The file is written as a whole, so each writer reads it inside the write queue. */
  private async update(change: (current: DurableMode) => DurableMode): Promise<DurableMode> {
    const write = (writes.get(this.file)?.catch(() => undefined) ?? Promise.resolve())
      .then(() => this.write(change));
    writes.set(this.file, write);
    try {
      return await write;
    } finally {
      if (writes.get(this.file) === write) writes.delete(this.file);
    }
  }

  private async write(change: (current: DurableMode) => DurableMode): Promise<DurableMode> {
    const current = await this.read();
    const setting = change(current);
    if (setting === current) return current;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(setting), "utf8");
      await fs.rename(temporary, this.file);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
    return setting;
  }
}
