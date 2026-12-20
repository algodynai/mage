import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WebhookCallSchema, WebhookLastCallSchema, type WebhookCall, type WebhookLastCall } from "@mage/shared";
import { z } from "zod";
import { webhookSecretKey } from "./secrets.js";

/** Calls kept per webhook. The history page lists them all at once and the whole file is rewritten on every change. */
export const WEBHOOK_CALL_CAP = 200;

const HISTORY_FILE = "webhook-call-history.json";
/** The single last call per webhook that older gateways wrote. Read once to seed the history, never written. */
const LAST_CALL_FILE = "webhook-calls.json";
const lastCallsSchema = z.record(WebhookLastCallSchema.extend({ requestId: z.string().optional() }));
const historySchema = z.record(z.array(WebhookCallSchema));
type Outcome = NonNullable<WebhookLastCall["outcome"]>;

/** A stored running call has no known outcome after a restart; its id and run stay. */
const restarted = (call: WebhookCall): WebhookCall => {
  if (call.outcome !== "running") return call;
  const unknown = { ...call };
  delete unknown.outcome;
  return unknown;
};

export function createWebhookCallStore(dataDir: string, warn: (message: string) => void) {
  const file = path.join(dataDir, HISTORY_FILE);
  const temporary = `${file}.tmp`;
  const history = new Map<string, WebhookCall[]>();
  let seeded = false;
  try {
    const saved = historySchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    for (const [key, calls] of Object.entries(saved)) history.set(key, calls.map(restarted));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    try {
      if (!missing) throw error;
      const old = lastCallsSchema.parse(JSON.parse(fs.readFileSync(path.join(dataDir, LAST_CALL_FILE), "utf8")));
      for (const [key, { requestId, ...call }] of Object.entries(old)) {
        history.set(key, [restarted({ id: requestId ?? crypto.randomUUID(), ...call })]);
      }
      seeded = true;
    } catch {
      warn(`[webhooks] Could not read ${HISTORY_FILE}; starting with no call history`);
    }
  }

  function save() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(history)), { mode: 0o600 });
      fs.renameSync(temporary, file);
    } catch {
      warn(`[webhooks] Could not save ${HISTORY_FILE}`);
    }
  }

  if (seeded) save();

  function update(agentId: string, name: string, id: string, change: (call: WebhookCall) => WebhookCall) {
    const calls = history.get(webhookSecretKey(agentId, name));
    const index = calls?.findIndex((call) => call.id === id) ?? -1;
    if (!calls || index < 0) return;
    calls[index] = change(calls[index]!);
    save();
  }

  return {
    recordCall(agentId: string, name: string, call: WebhookCall) {
      const key = webhookSecretKey(agentId, name);
      // A slow upload can be recorded after a newer call, so order by arrival time, not by insertion.
      // The new call goes first so that, on equal times, the later record is the newest.
      const calls = [call, ...(history.get(key) ?? [])].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
      history.set(key, calls.slice(0, WEBHOOK_CALL_CAP));
      save();
    },
    setCallRun(agentId: string, name: string, id: string, run: string) {
      update(agentId, name, id, (call) => ({ ...call, run }));
    },
    settleCall(agentId: string, name: string, id: string, outcome: Outcome, reason?: WebhookLastCall["reason"]) {
      update(agentId, name, id, (call) => {
        const settled: WebhookCall = { ...call, outcome, finishedAt: new Date().toISOString() };
        if (reason) settled.reason = reason;
        else delete settled.reason;
        return settled;
      });
    },
    readCall(agentId: string, name: string): WebhookLastCall | undefined {
      const newest = history.get(webhookSecretKey(agentId, name))?.[0];
      if (!newest) return undefined;
      const { at, outcome, reason, run } = newest;
      return { at, ...(outcome && { outcome }), ...(reason && { reason }), ...(run && { run }) };
    },
    listCalls(agentId: string, name: string): WebhookCall[] {
      return (history.get(webhookSecretKey(agentId, name)) ?? []).map((call) => ({ ...call }));
    },
    forgetCall(agentId: string, name: string) {
      if (history.delete(webhookSecretKey(agentId, name))) save();
    },
  };
}

const stores = new Map<string, ReturnType<typeof createWebhookCallStore>>();

export function startWebhookCallStore(dataDir: string, warn: (message: string) => void) {
  const store = createWebhookCallStore(dataDir, warn);
  stores.set(dataDir, store);
  return store;
}

export function getWebhookCallStore(dataDir: string) {
  return stores.get(dataDir);
}

export function stopWebhookCallStore(dataDir: string) {
  stores.delete(dataDir);
}
