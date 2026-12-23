import { createRoot } from "solid-js";
import { afterEach, expect, test, vi } from "vitest";
import { clearCached, dropCached, dropCachedKey, loadCached, peekCached, prefetchCached, putCached, setCacheViewer } from "./cache";

afterEach(clearCached);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("keeps the last answer and shares one request", async () => {
  const answer = deferred<string>();
  const read = vi.fn(() => answer.promise);
  const both = Promise.all([loadCached("a", read), loadCached("a", read)]);
  expect(peekCached("a")).toBeUndefined();
  answer.resolve("one");
  expect(await both).toEqual(["one", "one"]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(peekCached("a")).toBe("one");
  expect(await loadCached("a", read, 1_000)).toBe("one");
  expect(read).toHaveBeenCalledTimes(1);
});

test("a write wins over an older read, and a dropped key stays empty", async () => {
  const slow = deferred<string>();
  const first = loadCached("a", () => slow.promise);
  putCached("a", "written");
  slow.resolve("old");
  await first;
  expect(peekCached("a")).toBe("written");

  const late = deferred<string>();
  const second = loadCached("a", () => late.promise);
  dropCached("a");
  late.resolve("old");
  await second;
  expect(peekCached("a")).toBeUndefined();
});

test("a failed read keeps the last answer and can run again", async () => {
  putCached("a", "good");
  await expect(loadCached("a", () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
  expect(peekCached("a")).toBe("good");
  expect(await loadCached("a", () => Promise.resolve("new"))).toBe("new");
});

test("a closed page settles its wait while the shared read continues", async () => {
  const answer = deferred<string>();
  let waiting!: Promise<string>;
  const dispose = createRoot((dispose) => {
    waiting = loadCached("a", () => answer.promise);
    return dispose;
  });
  dispose();
  await expect(waiting).rejects.toThrow("The page was closed");
  answer.resolve("kept");
  await vi.waitFor(() => expect(peekCached("a")).toBe("kept"));
});

test("a prefetch failure is silent", async () => {
  prefetchCached("a", () => Promise.reject(new Error("offline")));
  await Promise.resolve();
  expect(peekCached("a")).toBeUndefined();
});

test("a new viewer starts with an empty cache", () => {
  setCacheViewer("ada");
  putCached("a", "private");
  setCacheViewer("ada");
  expect(peekCached("a")).toBe("private");
  setCacheViewer("grace");
  expect(peekCached("a")).toBeUndefined();
});

test("forgets one agent without its namesakes", () => {
  putCached("agent:main", "local");
  putCached("agent:main@studio", "linked");
  dropCachedKey("agent:main");
  expect(peekCached("agent:main")).toBeUndefined();
  expect(peekCached("agent:main@studio")).toBe("linked");
});
