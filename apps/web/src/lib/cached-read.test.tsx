// @vitest-environment jsdom
import { Suspense, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { dropCached, peekCached, putCached } from "../api/cache";
import { createCachedRead, keepEqual } from "./cached-read";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

function show(read: () => Promise<string>, key = () => "[\"page\"]") {
  let state!: ReturnType<typeof createCachedRead<string>>;
  dispose = render(() => {
    const Page = () => {
      state = createCachedRead(() => ({ key: key(), read }));
      return <p>{state.data() ?? "skeleton"}{state.error() ? " failed" : ""}</p>;
    };
    return <Suspense fallback="page gone"><Page /></Suspense>;
  }, document.body);
  return state;
}
const text = () => document.body.textContent;

it("shows the last answer in the first frame and keeps it after a failed refresh", async () => {
  const answer = Promise.withResolvers<string>();
  putCached("[\"page\"]", "old");
  const state = show(() => answer.promise);
  expect(text()).toBe("old");
  answer.reject(new Error("offline"));
  await vi.waitFor(() => expect(text()).toBe("old failed"));
  await state.refetch(async () => "new");
  expect(text()).toBe("new");
});

it("shows the page's own skeleton on the first read, not the Suspense fallback", async () => {
  const answer = Promise.withResolvers<string>();
  show(() => answer.promise);
  expect(text()).toBe("skeleton");
  answer.resolve("first");
  await vi.waitFor(() => expect(text()).toBe("first"));
});

it("forgets data that the gateway refuses", async () => {
  putCached("[\"page\"]", "private");
  show(() => Promise.reject(Object.assign(new Error("Forbidden"), { status: 403 })));
  await vi.waitFor(() => expect(text()).toBe("skeleton failed"));
  expect(peekCached("[\"page\"]")).toBeUndefined();
});

it("keeps a change over an older read, and reads again after it", async () => {
  const older = Promise.withResolvers<string>();
  putCached("[\"page\"]", "off");
  const read = vi.fn(() => older.promise);
  const state = show(read);
  await Promise.resolve();
  state.mutate(() => "on");
  expect(text()).toBe("on");
  const newer = Promise.withResolvers<string>();
  read.mockReturnValueOnce(newer.promise);
  const done = state.refetch();
  expect(read).toHaveBeenCalledTimes(2);
  older.resolve("off");
  await Promise.resolve();
  expect(text()).toBe("on");
  newer.resolve("on, confirmed");
  await done;
  expect(text()).toBe("on, confirmed");
});

it("never shows the data of one key under another key", async () => {
  const [key, setKey] = createSignal("[\"a\"]");
  putCached("[\"a\"]", "first room");
  show(() => new Promise(() => {}), key);
  expect(text()).toBe("first room");
  setKey("[\"b\"]");
  expect(text()).toBe("skeleton");
  setKey("[\"a\"]");
  expect(text()).toBe("first room");
});

it("reuses the rows that did not change", () => {
  const before = { rows: [{ id: "a", tags: ["x"] }, { id: "b", tags: [] }] };
  const same = keepEqual(before, structuredClone(before));
  expect(same).toBe(before);
  const after = keepEqual(before, { rows: [{ id: "b", tags: [] }, { id: "a", tags: ["y"] }] });
  expect(after).toEqual({ rows: [{ id: "b", tags: [] }, { id: "a", tags: ["y"] }] });
  expect(after.rows[0]).toBe(before.rows[1]);
  expect(keepEqual({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 });
});

it("shows the answer of another reader, and ends its own failure", async () => {
  const state = show(() => Promise.reject(new Error("offline")), () => "[\"shared\"]");
  await vi.waitFor(() => expect(text()).toBe("skeleton failed"));
  putCached("[\"shared\"]", "from the sidebar");
  expect(text()).toBe("from the sidebar");
  await state.refetch();
  expect(text()).toBe("from the sidebar failed");
  state.mutate(() => "edited");
  expect(text()).toBe("edited failed");
});

it("reads again when a write elsewhere drops the first answer on its way", async () => {
  const first = Promise.withResolvers<string>();
  const read = vi.fn(() => Promise.resolve("new"));
  read.mockReturnValueOnce(first.promise);
  show(read, () => "[\"dropped\"]");
  dropCached("[\"dropped\"]");
  first.resolve("old");
  await vi.waitFor(() => expect(text()).toBe("new"));
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not read again for a closed page", async () => {
  const answer = Promise.withResolvers<string>();
  const read = vi.fn(() => answer.promise);
  show(read, () => "[\"closed\"]");
  dispose!();
  dropCached("[\"closed\"]");
  answer.resolve("late");
  await new Promise((done) => setTimeout(done));
  expect(read).toHaveBeenCalledTimes(1);
});

it("ignores the late failure of a read that another key replaced", async () => {
  const [key, setKey] = createSignal("[\"old key\"]");
  const old = Promise.withResolvers<string>();
  const next = Promise.withResolvers<string>();
  putCached("[\"new key\"]", "second room");
  const read = vi.fn(() => next.promise);
  read.mockReturnValueOnce(old.promise);
  const state = show(read, key);
  setKey("[\"new key\"]");
  next.reject(new Error("offline"));
  await vi.waitFor(() => expect(text()).toBe("second room failed"));
  putCached("[\"old key\"]", "first room");
  old.reject(new Error("offline"));
  await new Promise((done) => setTimeout(done));
  expect(state.error()).toBeInstanceOf(Error);
});

it("keeps a newer answer when the read that it replaced is refused", async () => {
  const old = Promise.withResolvers<string>();
  const read = vi.fn(() => old.promise);
  const state = show(read, () => "[\"twice\"]");
  await Promise.resolve();
  await state.refetch(async () => "good");
  old.reject(Object.assign(new Error("Forbidden"), { status: 403 }));
  await new Promise((done) => setTimeout(done));
  expect(peekCached("[\"twice\"]")).toBe("good");
  expect(text()).toBe("good");
});
