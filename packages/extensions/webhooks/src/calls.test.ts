import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createWebhookCallStore } from "./calls.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "webhook-calls-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const minute = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();

it("keeps each overlapping call's own outcome and lists newest first", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  store.recordCall("pif", "build", { id: "old", at: minute(0), outcome: "running" });
  store.recordCall("pif", "build", { id: "new", at: minute(1), outcome: "running" });
  vi.useFakeTimers({ now: new Date(minute(5)) });
  store.settleCall("pif", "build", "old", "done");
  vi.setSystemTime(new Date(minute(6)));
  store.settleCall("pif", "build", "new", "failed");
  vi.useRealTimers();

  expect(store.listCalls("pif", "build")).toEqual([
    { id: "new", at: minute(1), outcome: "failed", finishedAt: minute(6) },
    { id: "old", at: minute(0), outcome: "done", finishedAt: minute(5) },
  ]);
  expect(store.readCall("pif", "build")).toEqual({ at: minute(1), outcome: "failed" });
});

it("orders a late-recorded older call below the newer one", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  store.recordCall("pif", "build", { id: "b", at: minute(2), outcome: "running" });
  store.recordCall("pif", "build", { id: "a", at: minute(1), outcome: "running" });
  expect(store.listCalls("pif", "build").map((call) => call.id)).toEqual(["b", "a"]);
  expect(store.readCall("pif", "build")).toEqual({ at: minute(2), outcome: "running" });
});

it("treats the later record as the newest when two calls arrive at the same time", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  store.recordCall("pif", "build", { id: "first", at: minute(1), outcome: "done" });
  store.recordCall("pif", "build", { id: "second", at: minute(1), outcome: "running" });
  expect(store.listCalls("pif", "build").map((call) => call.id)).toEqual(["second", "first"]);
  expect(store.readCall("pif", "build")).toEqual({ at: minute(1), outcome: "running" });
});

it("saves the run key on a running call and shows it in the last call", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  store.recordCall("pif", "build", { id: "a", at: minute(1), outcome: "running" });
  store.setCallRun("pif", "build", "a", "webhook:build:a");
  expect(store.readCall("pif", "build")).toEqual({ at: minute(1), outcome: "running", run: "webhook:build:a" });
  store.settleCall("pif", "build", "a", "done");
  expect(store.readCall("pif", "build")).toEqual({ at: minute(1), outcome: "done", run: "webhook:build:a" });
});

it("ignores settling or setting a run on a call that is gone", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  store.recordCall("pif", "build", { id: "a", at: minute(1), outcome: "running" });
  store.settleCall("pif", "build", "gone", "done");
  store.setCallRun("pif", "build", "gone", "webhook:build:gone");
  expect(store.listCalls("pif", "build")).toEqual([{ id: "a", at: minute(1), outcome: "running" }]);
});

it("keeps at most 200 calls and drops the oldest first", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  for (let n = 0; n < 201; n += 1) {
    store.recordCall("pif", "build", { id: `call-${n}`, at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(), outcome: "done" });
  }
  const calls = store.listCalls("pif", "build");
  expect(calls).toHaveLength(200);
  expect(calls[0]!.id).toBe("call-200");
  expect(calls[199]!.id).toBe("call-1");
  store.settleCall("pif", "build", "call-0", "failed");
  expect(store.listCalls("pif", "build")).toHaveLength(200);
  expect(store.listCalls("pif", "build").some((call) => call.outcome === "failed")).toBe(false);
});

it("keeps the history across restart; a running call loses its outcome but keeps its run", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  store.recordCall("pif", "build", { id: "done-call", at: minute(0), outcome: "refused", reason: "bad_signature" });
  store.recordCall("pif", "build", { id: "live", at: minute(1), outcome: "running" });
  store.setCallRun("pif", "build", "live", "webhook:build:live");

  const restarted = createWebhookCallStore(dir, vi.fn());
  expect(restarted.listCalls("pif", "build")).toEqual([
    { id: "live", at: minute(1), run: "webhook:build:live" },
    { id: "done-call", at: minute(0), outcome: "refused", reason: "bad_signature" },
  ]);
  restarted.settleCall("pif", "build", "live", "done");
  expect(restarted.readCall("pif", "build")).toMatchObject({ outcome: "done", run: "webhook:build:live" });
});

it("forgets the whole history of one webhook only", () => {
  const store = createWebhookCallStore(dir, vi.fn());
  store.recordCall("pif", "build", { id: "a", at: minute(0), outcome: "done" });
  store.recordCall("pif", "other", { id: "b", at: minute(0), outcome: "done" });
  store.forgetCall("pif", "build");
  const restarted = createWebhookCallStore(dir, vi.fn());
  expect(restarted.listCalls("pif", "build")).toEqual([]);
  expect(restarted.readCall("pif", "build")).toBeUndefined();
  expect(restarted.listCalls("pif", "other")).toHaveLength(1);
});

it("treats a broken history file as empty, warns once and records subsequent calls", () => {
  fs.writeFileSync(path.join(dir, "webhook-call-history.json"), "{");
  const warn = vi.fn();
  const store = createWebhookCallStore(dir, warn);
  expect(store.readCall("pif", "build")).toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
  store.recordCall("pif", "build", { id: "a", at: minute(0), outcome: "refused", reason: "too_large" });
  expect(createWebhookCallStore(dir, vi.fn()).readCall("pif", "build")).toEqual({ at: minute(0), outcome: "refused", reason: "too_large" });
});

it("seeds the history from an old last-call file and leaves that file untouched", () => {
  const old = path.join(dir, "webhook-calls.json");
  const content = JSON.stringify({
    "pif:build": { at: minute(3), outcome: "done", requestId: "req-1" },
    "pif:live": { at: minute(4), outcome: "running", requestId: "req-2" },
    "pif:refusal": { at: minute(5), outcome: "refused", reason: "too_large" },
  });
  fs.writeFileSync(old, content);
  const warn = vi.fn();
  const store = createWebhookCallStore(dir, warn);

  expect(warn).not.toHaveBeenCalled();
  expect(store.readCall("pif", "build")).toEqual({ at: minute(3), outcome: "done" });
  expect(store.listCalls("pif", "build")).toEqual([{ id: "req-1", at: minute(3), outcome: "done" }]);
  expect(store.listCalls("pif", "live")).toEqual([{ id: "req-2", at: minute(4) }]);
  const [refusal] = store.listCalls("pif", "refusal");
  expect(refusal).toMatchObject({ at: minute(5), outcome: "refused", reason: "too_large" });
  expect(refusal!.id).toMatch(/^[0-9a-f-]{36}$/);

  store.recordCall("pif", "build", { id: "next", at: minute(9), outcome: "running" });
  expect(fs.readFileSync(old, "utf8")).toBe(content);
  expect(fs.existsSync(path.join(dir, "webhook-call-history.json"))).toBe(true);
});

it("does not reseed from the old file once a history file exists", () => {
  fs.writeFileSync(path.join(dir, "webhook-calls.json"), JSON.stringify({ "pif:build": { at: minute(3), outcome: "done" } }));
  const store = createWebhookCallStore(dir, vi.fn());
  store.forgetCall("pif", "build");
  expect(createWebhookCallStore(dir, vi.fn()).listCalls("pif", "build")).toEqual([]);
});
