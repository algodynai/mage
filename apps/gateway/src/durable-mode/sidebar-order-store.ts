import fs from "node:fs/promises";
import path from "node:path";
import { getUserSessionsPath } from "@mage/extension-multi-user/isolation";
import { z } from "zod";
import { writeJsonAtomic } from "../util/atomic-write.js";
import { serializeByKey } from "../util/serialize.js";
import { agentLayout, applyAgentLayout, firstMove, isKeyOfAgent, removeKeys } from "./sidebar-arrangement.js";

const agentIdsSchema = z.array(z.string().min(1));
const groupIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const groupNameSchema = z.string().trim().min(1).max(40);
const sidebarGroupSchema = z.object({
  id: groupIdSchema,
  name: groupNameSchema,
  agentIds: agentIdsSchema,
});

export const sidebarArrangementSchema = z.object({
  items: agentIdsSchema,
  pinned: agentIdsSchema,
  groups: z.array(z.object({ id: groupIdSchema, name: groupNameSchema, items: agentIdsSchema })),
});
export type SidebarArrangement = z.infer<typeof sidebarArrangementSchema>;

export const sidebarOrderSchema = z.object({
  agentIds: agentIdsSchema,
  pinned: agentIdsSchema.optional(),
  groups: z.array(sidebarGroupSchema).optional(),
  updatedAt: z.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value))).optional(),
});
export type SidebarOrder = z.infer<typeof sidebarOrderSchema>;
export type SidebarGroup = z.infer<typeof sidebarGroupSchema>;
const sidebarFileSchema = sidebarOrderSchema.extend({ arrangement: sidebarArrangementSchema.optional() });
type SidebarFile = z.infer<typeof sidebarFileSchema>;
export type StoredArrangement = SidebarArrangement & { updatedAt?: string };
const writes = new Map<string, Promise<void>>();

export class SidebarOrderStore {
  private readonly file: string;

  constructor(dataDir: string, userId?: string) {
    if (userId !== undefined && !/^[a-zA-Z0-9_-]{1,100}$/.test(userId)) throw new Error("Invalid user id");
    this.file = path.join(path.dirname(getUserSessionsPath(userId, dataDir)), "sidebar-order.json");
  }

  private async readFile(): Promise<SidebarFile> {
    try {
      return sidebarFileSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { agentIds: [] };
      throw error;
    }
  }

  /** The agent layout. The arrangement is not part of it, because callers send the layout on. */
  async read(): Promise<SidebarOrder> {
    const layout = await this.readFile();
    delete layout.arrangement;
    return layout;
  }

  update(change: (current: SidebarOrder) => SidebarOrder): Promise<SidebarOrder> {
    return serializeByKey(writes, this.file, async () => {
      const { arrangement, ...current } = await this.readFile();
      const next = change(current);
      if (next !== current) {
        await writeJsonAtomic(this.file, { ...next, arrangement: arrangement && applyAgentLayout(arrangement, next) });
      }
      return next;
    });
  }

  /** The saved arrangement, or the one that the first move makes from the agent layout. */
  async readArrangement(): Promise<SidebarArrangement & { updatedAt?: string }> {
    const { arrangement, ...layout } = await this.readFile();
    return { ...(arrangement ?? firstMove(layout)), updatedAt: layout.updatedAt };
  }

  /** Without `updatedAt` the save keeps the stamp, so it can never win over a change of a linked gateway. */
  updateArrangement(change: (current: SidebarArrangement, stamp?: string) => SidebarArrangement, updatedAt?: string): Promise<StoredArrangement> {
    return serializeByKey(writes, this.file, async () => {
      const { arrangement, ...layout } = await this.readFile();
      const current = arrangement ?? firstMove(layout);
      const next = change(current, layout.updatedAt);
      const stamp = updatedAt ?? layout.updatedAt;
      if (next !== arrangement || updatedAt !== undefined) {
        await writeJsonAtomic(this.file, { ...agentLayout(next), updatedAt: stamp, arrangement: next });
      }
      return { ...next, updatedAt: stamp };
    });
  }

  /** Removes the agent from the layout and, with its threads, from the arrangement. */
  async removeAgent(id: string, linked?: { gateway: string; agentId: string }): Promise<(() => Promise<void>) | undefined> {
    const isOfAgent = isKeyOfAgent(id, linked ?? { agentId: id });
    return serializeByKey(writes, this.file, async () => {
      const previous = await this.readFile();
      const arrangement = previous.arrangement && removeKeys(previous.arrangement, isOfAgent);
      if (arrangement === previous.arrangement && !sidebarReferencesAgent(previous, id)) return;
      const without = (ids: string[]) => ids.filter((agent) => agent !== id);
      const layout = arrangement ? agentLayout(arrangement) : {
        agentIds: without(previous.agentIds),
        pinned: previous.pinned && without(previous.pinned),
        groups: previous.groups?.map((group) => ({ ...group, agentIds: without(group.agentIds) })),
      };
      const removed = { ...layout, updatedAt: new Date().toISOString(), arrangement };
      await writeJsonAtomic(this.file, removed);
      const written = JSON.stringify(await this.readFile());
      return () => serializeByKey(writes, this.file, async () => {
        if (JSON.stringify(await this.readFile()) === written) await writeJsonAtomic(this.file, previous);
      });
    });
  }
}

export function sidebarReferencesAgent(layout: SidebarOrder, id: string): boolean {
  return layout.agentIds.includes(id) || !!layout.pinned?.includes(id) ||
    !!layout.groups?.some((group) => group.agentIds.includes(id));
}
