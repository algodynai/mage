import { Hono, type Context } from "hono";
import { ExtensionSidebarSchema, getUserFacingErrorMessage, isExtensionPageUrl, type Extension, type GatewayConfig } from "@mage/shared";
import { z } from "zod";
import { envLimit } from "../config/limits.js";
import type { SidebarKind } from "../durable-mode/sidebar-arrangement-routes.js";
import { logError, logWarn } from "../logging.js";
import type { ExtensionRuntime } from "./runtime.js";

// Stays under the time that a linked gateway gets for a list.
const LIST_TIMEOUT_MS = 2_000;
const ACTION_TIMEOUT_MS = 10_000;

const target = { extension: z.string().min(1), type: z.string().min(1), id: z.string().min(1) };
const actionSchema = z.union([
  z.object({ ...target, rename: z.string().trim().min(1) }).strict(),
  z.object({ ...target, action: z.string().min(1) }).strict(),
]);

class TooSlow extends Error {}

/** Runs one hook with a time limit. A hook that throws before it returns a promise fails in the same way. */
async function within<T>(ms: number, hook: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(hook),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TooSlow(`No answer in ${ms} ms`)), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** "Sidebar changed", from an extension to the sockets. No user ID means everyone. */
const changed = new Set<(userId?: string) => void>();

export function notifySidebarChanged(userId?: string): void {
  for (const listener of changed) listener(userId);
}

export function onSidebarChanged(listener: (userId?: string) => void): () => void {
  changed.add(listener);
  return () => { changed.delete(listener); };
}

/** An extension can throw any value, also one that fails again when it is read. This reads it one time, safely. */
function thrownBy(hook: unknown): { error: Error; userFacing?: string; slow?: boolean } {
  try {
    const userFacing = getUserFacingErrorMessage(hook);
    if (hook instanceof Error) {
      const error = new Error(String(hook.message));
      error.stack = String(hook.stack);
      return { error, userFacing, slow: hook instanceof TooSlow };
    }
    return { error: new Error(userFacing ?? "Threw a value that is not an Error"), userFacing };
  } catch {
    return { error: new Error("Threw a value that cannot be read") };
  }
}

/** The key of one item. The local gateway is an empty part. */
const itemKey = (...parts: string[]) => ["ext", "", ...parts.map(encodeURIComponent)].join("/");

/**
 * The sidebar items of extensions: the reads, their checks, the last known answers, the routes and the kind for the
 * saved order.
 */
export function createSidebarExtensions(deps: {
  getRuntime(): ExtensionRuntime;
  getConfig(): GatewayConfig;
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
}): { routes: Hono; kind: SidebarKind } {
  const routes = new Hono();
  /** The item keys of the last answer, by person and then by extension. It is not saved, so a restart empties it. */
  const known = new Map<string, Map<string, string[]>>();

  function remember(userId: string, extensionId: string, keys: string[]) {
    const answers = known.get(userId) ?? new Map<string, string[]>();
    known.set(userId, answers.set(extensionId, keys));
  }

  function providers() {
    const runtime = deps.getRuntime();
    const config = deps.getConfig();
    return runtime.getLoadedExtensions().filter((extension) => extension.getSidebar && runtime.isEnabled(extension.id, config));
  }

  async function ask(extension: Extension, userId: string) {
    try {
      const answer = await checked(extension, userId);
      remember(userId, extension.id, answer.items.map(({ key }) => key));
      return answer;
    } catch (error) {
      remember(userId, extension.id, []);
      logWarn(`[extensions] "${extension.id}" sidebar is unavailable`, {
        extensionId: extension.id, reason: thrownBy(error).error.message,
      });
      return { id: extension.id, name: extension.displayName, status: "unavailable" as const };
    }
  }

  async function checked(extension: Extension, userId: string) {
    const { types, entries = [], items } = ExtensionSidebarSchema.parse(
      await within(envLimit("MAGE_SIDEBAR_LIST_TIMEOUT_MS", LIST_TIMEOUT_MS), () => extension.getSidebar!({ userId })),
    );
    function drop(reason: string, fields: Record<string, string>) {
      logWarn(`[extensions] "${extension.id}" sidebar: dropped ${reason}`, { extensionId: extension.id, ...fields });
      return false;
    }
    // Narrower than the rule for frames in chat, which allows a query and a fragment.
    const inPages = ({ path }: { path: string }) =>
      (isExtensionPageUrl(path, extension.id) && !/[?#]/.test(path)) || drop("a wrong path", { path });
    const declared = new Set(types.map(({ id }) => id));
    const seen = new Set<string>();
    return {
      id: extension.id, name: extension.displayName, status: "ok" as const, types,
      entries: entries.filter(inPages),
      items: items.filter(inPages)
        .filter(({ type }) => declared.has(type) || drop("an item of an unknown type", { type }))
        .map((item) => ({ ...item, key: itemKey(extension.id, item.type, item.id) }))
        .filter(({ key }) => (!seen.has(key) && !!seen.add(key)) || drop("a repeated item", { key })),
    };
  }

    /** The account of the request, `local` on a single-user gateway, or nothing without a needed account. */
  async function person(c: Context) {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return undefined;
    return userId ?? "local";
  }

  routes.get("/me/sidebar-extensions", async (c) => {
    const userId = await person(c);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    return c.json({ extensions: await Promise.all(providers().map((extension) => ask(extension, userId))) });
  });

  routes.post("/me/sidebar-extensions/action", async (c) => {
    const userId = await person(c);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const body = actionSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Send extension, type, id and one of rename or action." }, 400);
    const { extension: extensionId, type, id } = body.data;
    const notFound = () => c.json({ error: "This item or action is not available." }, 404);
    const extension = providers().find((candidate) => candidate.id === extensionId);
    if (!extension?.runSidebarAction) return notFound();
    // Asked again, so that an old row cannot act on an item that the person lost.
    const answer = await ask(extension, userId);
    if (answer.status !== "ok") return c.json({ error: `${extension.displayName} did not answer.` }, 502);
    const item = answer.items.find((candidate) => candidate.type === type && candidate.id === id);
    const request = "rename" in body.data ? { rename: body.data.rename } : { action: body.data.action };
    const offered = "rename" in request ? item?.canRename : item?.actions?.some((action) => action.id === request.action);
    if (!offered) return notFound();
    try {
      await within(envLimit("MAGE_SIDEBAR_ACTION_TIMEOUT_MS", ACTION_TIMEOUT_MS),
        () => extension.runSidebarAction!({ userId }, { type, id, ...request }));
    } catch (thrown) {
      const { error, userFacing, slow } = thrownBy(thrown);
      if (slow) {
        logWarn(`[extensions] "${extension.id}" sidebar action is too slow`, { extensionId: extension.id });
        return c.json({ error: `${extension.displayName} did not finish in time. The action may still finish.` }, 502);
      }
      if (!userFacing) logError("Sidebar action failed", error, { extensionId: extension.id });
      return c.json({ error: userFacing ?? "The action failed." }, 502);
    }
    return c.json({ ok: true });
  });

  // Answers from memory only, because the read of the order waits for every kind. It reports no key as gone, so a key
  // without a current item is hidden and keeps its place.
  const kind: SidebarKind = {
    kind: "ext",
    async list(c) {
      const answers = known.get(await deps.getUserId(c) ?? "local");
      return { items: providers().flatMap(({ id }) => answers?.get(id) ?? []).map((key) => ({ key })) };
    },
  };

  return { routes, kind };
}
