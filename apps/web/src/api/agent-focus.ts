import { agentActivity, agentActivityReadAt } from "../lib/agent-activity";
import { capabilities } from "../lib/capabilities";
import { dropCached, loadCached } from "./cache";
import { API_BASE, apiFetch, waitForSave } from "./core";

const focusUrl = API_BASE + "/me/agent-focus";
const viewer = () => capabilities.multiUser ? capabilities.user?.id : "local";
// One save queue per viewer: focus order across agents decides what Home restores.
const writes = new Map<string, Promise<void>>();
const agentWrites = new Map<string, Promise<void>>();
const agentKey = (owner: string | undefined, agentId: string) => JSON.stringify([owner, agentId]);

// The last save per agent. It wins until an activity read that started after the save arrives.
const saves = new Map<string, { thread: string | null; savedAt: number }>();
const lookupKey = (agentId: string) => `agent-focus:${agentKey(viewer(), agentId)}:`;

/**
 * The conversation that a click on the agent opens: a thread ID, or null for Main.
 * It is undefined if the activity snapshot cannot tell. Then `fetchAgentFocus` must ask the gateway.
 */
export function knownAgentFocus(agentId: string): string | null | undefined {
  const entry = agentActivity(agentId);
  if (entry?.focusThread === undefined) return undefined;
  const save = saves.get(agentKey(viewer(), agentId));
  if (!save || save.savedAt < agentActivityReadAt()) return entry.focusThread;
  return entry.unread ? entry.lastResponseThread : save.thread;
}

async function readAgentFocus(agentId: string): Promise<string | null> {
  const signal = AbortSignal.timeout(2_000);
  await waitForPendingFocus(agentWrites.get(agentKey(viewer(), agentId)), signal);

  const query = new URLSearchParams({ agentId });
  const response = await apiFetch(`${focusUrl}?${query}`, { signal });
  if (!response.ok) throw new Error("Unable to load agent focus");
  const { thread } = await response.json();
  return typeof thread === "string" && thread ? thread : null;
}

/** A click shares the lookup that the pointer started on the row. New activity makes that answer stale. */
export function fetchAgentFocus(agentId: string): Promise<string | null> {
  const entry = agentActivity(agentId);
  return loadCached(`${lookupKey(agentId)}${entry?.lastResponseAt}:${entry?.unread}`, () => readAgentFocus(agentId), 5_000);
}

async function waitForPendingFocus(saved: Promise<void> | undefined, signal: AbortSignal) {
  if (saved) await waitForSave(saved, signal);
  signal.throwIfAborted();
}

export function saveAgentFocus(agentId: string, thread: string | null): void {
  const owner = viewer();
  if (!owner) return;
  const key = agentKey(owner, agentId);
  const save = { thread, savedAt: Infinity };
  saves.set(key, save);
  dropCached(lookupKey(agentId));
  const saved = (writes.get(owner) ?? Promise.resolve()).then(async () => {
    if (viewer() !== owner) return;
    await apiFetch(focusUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId, thread }),
      signal: AbortSignal.timeout(5_000),
    });
  }).catch(() => {});
  writes.set(owner, saved);
  agentWrites.set(key, saved);
  void saved.then(() => {
    save.savedAt = performance.now();
    if (writes.get(owner) === saved) writes.delete(owner);
    if (agentWrites.get(key) === saved) agentWrites.delete(key);
  });
}

export async function fetchLastAgentFocus(): Promise<{ agentId: string; thread: string | null } | null> {
  const signal = AbortSignal.timeout(5_000);
  const owner = viewer();
  await waitForPendingFocus(owner ? writes.get(owner) : undefined, signal);
  const response = await apiFetch(focusUrl, { signal });
  if (!response.ok) throw new Error("Unable to load last agent focus");
  const { agentId, thread } = await response.json();
  if (typeof agentId !== "string" || !agentId) return null;
  return { agentId, thread: typeof thread === "string" && thread ? thread : null };
}
