import { Hono, type Context } from "hono";
import { ExtensionSidebarSchema, getUserFacingErrorMessage, isExtensionPageUrl, type ChatSearchItem, type Extension, type GatewayConfig } from "@mage/shared";
import { z } from "zod";
import { getAgent } from "../config/index.js";
import { envLimit } from "../config/limits.js";
import { agentReadState, listSeenAt } from "../durable-mode/agent-read-store.js";
import { unreadReply } from "../durable-mode/unread.js";
import type { DurableWeb } from "../durable/web.js";
import type { SidebarKind } from "../durable-mode/sidebar-arrangement-routes.js";
import { logError, logWarn } from "../logging.js";
import { addGatewaySuffix, isSupportedRemoteAgentId } from "../relay/agent-id.js";
import { linkFingerprint } from "../relay/dashboard-view-snapshots.js";
import { mayUseLinks } from "../relay/link-trust.js";
import { fetchRemote, isSafeRemotePath, listTimeoutMs } from "../relay/remote.js";
import { getLinkedGateways } from "../relay/state.js";
import type { RemoteGateway } from "../relay/store.js";
import type { ExtensionRuntime } from "./runtime.js";

// Stays under the time that a linked gateway gets for a list.
const LIST_TIMEOUT_MS = 2_000;
const ACTION_TIMEOUT_MS = 10_000;

const target = { extension: z.string().min(1), type: z.string().min(1), id: z.string().min(1) };
const actionSchema = z.union([
  z.object({ ...target, rename: z.string().trim().min(1) }).strict(),
  z.object({ ...target, action: z.string().min(1) }).strict(),
]);

/**
 * The gateway adds `reply` and `workers` to a thread item. A linked gateway sends them, and an extension cannot set them.
 * `archived` is of `getThreadItems` only.
 */
const AnswerSchema = ExtensionSidebarSchema.extend({
  items: z.array(ExtensionSidebarSchema.shape.items.element.extend({
    reply: z.object({ startedAt: z.number(), finishedAt: z.number() }).optional(),
    workers: z.number().int().nonnegative().optional(),
    archived: z.literal(true).optional().catch(undefined),
  })),
});
type Item = z.infer<typeof AnswerSchema>["items"][number];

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

/**
 * The items of extensions that threads are the chats of, by agent ID, thread ID and then extension ID. Any extension can
 * name any thread, so only the item of the extension that made the thread counts.
 */
export type ThreadItems = Map<string, Map<string, Map<string, ChatSearchItem>>>;

/** The key of one item. The local gateway is an empty part. */
const itemKey = (...parts: string[]) => ["ext", ...parts.map(encodeURIComponent)].join("/");

/** One answer of an extension, local or linked, after the checks. */
function checkAnswer(id: string, name: string, gateway: string, answer: unknown) {
  const { types, entries = [], items, newProject } = AnswerSchema.parse(answer);
  function drop(reason: string, fields: Record<string, string>) {
    logWarn(`[extensions] "${id}" sidebar: dropped ${reason}`, { extensionId: id, ...(gateway && { gateway }), ...fields });
    return false;
  }
  // Narrower than the rule for frames in chat, which allows a query and a fragment.
  // A linked path must also pass the proxy for linked pages when it prepares a view.
  const inPages = ({ path }: { path: string }) =>
    (isExtensionPageUrl(path, id) && !/[?#]/.test(path) && (!gateway || (path.length <= 2048 && isSafeRemotePath(path))))
    || drop("a wrong path", { path });
  const opensOne = (item: Item) => [item.path, item.thread, item.list].filter((target) => target !== undefined).length === 1
    || drop("an item that needs exactly one of path, thread and list", { id: item.id });
  /** A linked item of a thread gets the name of its agent here. */
  function named(item: Item): Item[] {
    const { thread } = item;
    if (!thread || !gateway) return [thread ? item : { ...item, reply: undefined, workers: undefined }];
    const agentId = addGatewaySuffix(thread.agentId, gateway);
    if (isSupportedRemoteAgentId(thread.agentId) && !getAgent(agentId)) return [{ ...item, thread: { ...thread, agentId } }];
    drop("an item with a wrong agent", { agentId: thread.agentId });
    return [];
  }
  /** A wrong path of a panel drops the panel only. */
  function withCheckedPanel(item: Item): Item {
    const { thread } = item;
    return thread?.panel && !inPages(thread.panel) ? { ...item, thread: { ...thread, panel: undefined } } : item;
  }
  const declared = new Set(types.map((type) => type.id));
  const seen = new Set<string>();
  return {
    id, name, status: "ok" as const, types, newProject,
    entries: entries.filter(inPages),
    items: items.filter(opensOne)
      .filter(({ path }) => path === undefined || inPages({ path }))
      .flatMap(named)
      .map(withCheckedPanel)
      .filter(({ type }) => declared.has(type) || drop("an item of an unknown type", { type }))
      .filter(({ list }) => list === undefined || declared.has(list) || drop("a list of an unknown type", { type: list }))
      // The same list of two gateways is one item of the sidebar, so its key has no gateway.
      .map((item) => ({ ...item, key: itemKey(item.list === undefined ? gateway : "", id, item.type, item.id) }))
      .filter(({ key }) => (!seen.has(key) && !!seen.add(key)) || drop("a repeated item", { key })),
  };
}

/** The extension list of a linked gateway. An older gateway has no route or no list. Each other failure throws. */
async function linkedList(gateway: RemoteGateway): Promise<unknown[]> {
  // `local=1` keeps a third gateway out and stops loops.
  // No redirect is followed: one could drop it.
  const response = await fetchRemote(gateway, "/api/me/sidebar-extensions?local=1", {
    signal: AbortSignal.timeout(listTimeoutMs()),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 404) return [];
    throw new Error(`Answered with status ${response.status}`);
  }
  // Outside the `try`: a body that does not arrive in time is a failure, not an older gateway.
  const text = await response.text();
  try {
    const { extensions } = JSON.parse(text) as { extensions?: unknown };
    return Array.isArray(extensions) ? extensions : [];
  } catch {
    return [];
  }
}

type Answer = ReturnType<typeof checkAnswer> | { id: string; name: string; status: "unavailable" };

const linkedExtension = z.object({ id: z.string().min(1), name: z.string().optional().catch(undefined), status: z.unknown() });

async function askLink(gateway: RemoteGateway) {
  const unavailable = (what: string, thrown: unknown) =>
    logWarn(`[extensions] ${what} sidebar is unavailable`, { gateway: gateway.name, reason: thrownBy(thrown).error.message });
  let list: unknown[];
  try {
    list = await linkedList(gateway);
  } catch (error) {
    unavailable(`linked gateway "${gateway.name}"`, error);
    return { gateway: gateway.name, status: "unavailable" as const };
  }
  const seen = new Set<string>();
  const extensions = list.flatMap((answer): Answer[] => {
    const head = linkedExtension.safeParse(answer);
    if (!head.success || seen.has(head.data.id)) return [];
    const { id, name, status } = head.data;
    seen.add(id);
    const failed: Answer = { id, name: name ?? id, status: "unavailable" };
    if (status !== "ok" || name === undefined) return [failed];
    try {
      return [checkAnswer(id, name, gateway.name, answer)];
    } catch (error) {
      unavailable(`"${id}" of linked gateway "${gateway.name}"`, error);
      return [failed];
    }
  });
  return { gateway: gateway.name, status: "ok" as const, extensions };
}

/**
 * The items of extensions: the sidebar reads, their checks, the last known answers, the routes and the kind for the
 * saved order, and the thread items of the chat search.
 */
export function createSidebarExtensions(deps: {
  getRuntime(): ExtensionRuntime;
  getConfig(): GatewayConfig;
  getUserId(c: Context): Promise<string | undefined>;
  isMultiUser(): boolean;
  dataDir: string;
}): { routes: Hono; kind: SidebarKind; threadItems(userId: string): Promise<ThreadItems> } {
  const routes = new Hono();
  /**
   * The item keys of the last answer, by person, then gateway, then extension. A restart empties it.
   * A linked gateway is the fingerprint of its link, so a new link under an old name starts with no keys.
   */
  const known = new Map<string, Map<string, Map<string, string[]>>>();

  function answersOf(userId: string) {
    const answers = known.get(userId) ?? new Map<string, Map<string, string[]>>();
    known.set(userId, answers);
    return answers;
  }

  function remember(userId: string, extensionId: string, keys: string[]) {
    const local = answersOf(userId).get("") ?? new Map<string, string[]>();
    answersOf(userId).set("", local.set(extensionId, keys));
  }

  function providers(hook: "getSidebar" | "getThreadItems" = "getSidebar") {
    const runtime = deps.getRuntime();
    const config = deps.getConfig();
    return runtime.getLoadedExtensions().filter((extension) => extension[hook] && runtime.isEnabled(extension.id, config));
  }

  const durableWeb = (c: Context) => (c.env as { durableWeb?: DurableWeb } | undefined)?.durableWeb;

  /** Fills in each local item of a thread. An item whose thread the person cannot open is dropped. */
  async function withThreads(c: Context, extensionId: string, userId: string, items: (Item & { key: string })[]) {
    if (!items.some(({ thread }) => thread)) return items;
    const reader = await deps.getUserId(c);
    const read = await agentReadState(deps.dataDir, reader, undefined, { threads: true });
    const filled = await Promise.all(items.map(async (item) => {
      const { thread } = item;
      if (!thread) return [item];
      try {
        const web = durableWeb(c);
        if (!web) throw new Error("Durable mode is not available");
        const found = await web.extensionThread(extensionId, thread.agentId, userId, thread.id);
        const { excerpt, ownExcerpt, wholeExcerpt }: { excerpt?: string; ownExcerpt?: true; wholeExcerpt?: true } = found.lastMessage;
        const reply = found.finishedReply;
        return [{
          ...item,
          lastMessage: excerpt && (wholeExcerpt ? excerpt : `${ownExcerpt ? "You" : thread.role ?? found.agentName}: ${excerpt}`),
          activityAt: found.lastActivityAt,
          unread: unreadReply(found, listSeenAt(read, thread.agentId, thread.id)),
          working: found.working,
          workers: found.workers,
          reply: reply && { startedAt: reply.startedAt, finishedAt: reply.at },
        }];
      } catch (error) {
        logWarn(`[extensions] "${extensionId}" sidebar: dropped an item with a thread that cannot be opened`, {
          extensionId, id: item.id, reason: thrownBy(error).error.message,
        });
        return [];
      }
    }));
    return filled.flat();
  }

  async function ask(c: Context, extension: Extension, userId: string) {
    try {
      const listed = await checked(extension, userId);
      const answer = { ...listed, items: await withThreads(c, extension.id, userId, listed.items) };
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

  async function checked(extension: Extension, userId: string, hook: "getSidebar" | "getThreadItems" = "getSidebar") {
    const answer = await within(envLimit("MAGE_SIDEBAR_LIST_TIMEOUT_MS", LIST_TIMEOUT_MS), () => extension[hook]!({ userId }));
    return checkAnswer(extension.id, extension.displayName, "", answer);
  }

  /** What `getThreadItems` of each extension names for the person. A failed or slow extension names nothing. */
  async function threadItems(userId: string) {
    const found: ThreadItems = new Map();
    await Promise.all(providers("getThreadItems").map(async (extension) => {
      try {
        const { types, items } = await checked(extension, userId, "getThreadItems");
        for (const { type, id, title, archived, thread } of items) {
          if (!thread) continue;
          const threads = found.get(thread.agentId) ?? new Map<string, Map<string, ChatSearchItem>>();
          const claims = threads.get(thread.id) ?? new Map<string, ChatSearchItem>();
          found.set(thread.agentId, threads.set(thread.id, claims.set(extension.id, {
            extension: extension.id, id, title, type: types.find((declared) => declared.id === type)!,
            ...(archived && { archived }), ...(thread.role && { role: thread.role }), ...(thread.panel && { panel: thread.panel }),
          })));
        }
      } catch (error) {
        logWarn(`[extensions] "${extension.id}" thread items are unavailable`, {
          extensionId: extension.id, reason: thrownBy(error).error.message,
        });
      }
    }));
    return found;
  }

  /** The account of the request, `local` on a single-user gateway, or nothing without a needed account. */
  async function person(c: Context) {
    const userId = await deps.getUserId(c);
    if (deps.isMultiUser() && (!userId || userId === "local")) return undefined;
    return userId ?? "local";
  }

  /** The linked gateways that this request may read. */
  const usableLinks = (c: Context) => mayUseLinks(c) ? getLinkedGateways() : [];
  const askedLinks = (c: Context) => c.req.query("local") === "1" ? [] : usableLinks(c);

  /** One answer replaces all that was known of that gateway, so an unavailable one has no keys. */
  async function askAndRemember(gateway: RemoteGateway, userId: string) {
    const answer = await askLink(gateway);
    answersOf(userId).set(linkFingerprint(gateway), new Map((answer.extensions ?? []).map((extension) =>
      [extension.id, extension.status === "ok" ? extension.items.map(({ key }) => key) : []])));
    return answer;
  }

  routes.get("/me/sidebar-extensions", async (c) => {
    const userId = await person(c);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const [extensions, linked] = await Promise.all([
      Promise.all(providers().map((extension) => ask(c, extension, userId))),
      Promise.all(askedLinks(c).map((gateway) => askAndRemember(gateway, userId))),
    ]);
    return c.json({ extensions, ...(linked.length && { linked }) });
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
    const answer = await ask(c, extension, userId);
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
    // Artifacts and Open loops show the title of the thread. The rename of the item stands when this fails.
    const renamed = "rename" in request ? request.rename : undefined;
    if (renamed !== undefined && item?.thread) {
      const { agentId, id: threadId } = item.thread;
      await durableWeb(c)?.renameThread(agentId, userId, threadId, renamed).catch((error: unknown) => {
        logWarn(`[extensions] "${extension.id}" sidebar: could not rename the thread`, {
          extensionId: extension.id, reason: thrownBy(error).error.message,
        });
      });
    }
    return c.json({ ok: true });
  });

  // Answers from memory only, because the read of the order waits for every kind. It reports no key as gone, so a key
  // without a current item is hidden and keeps its place.
  const kind: SidebarKind = {
    kind: "ext",
    async list(c) {
      const answers = known.get(await deps.getUserId(c) ?? "local");
      const local = providers().flatMap(({ id }) => answers?.get("")?.get(id) ?? []);
      const linked = usableLinks(c).flatMap((link) => [...answers?.get(linkFingerprint(link))?.values() ?? []].flat());
      return { items: [...new Set([...local, ...linked])].map((key) => ({ key })) };
    },
  };

  return { routes, kind, threadItems };
}
