import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAddressCheck } from "./address-check.js";

/** ALG-1203: the address check with an injected fetch and a fake clock, from the Testing Decisions of the issue. */
const HOST = "desk.example.ts.net";

type Reply = (url: URL, init: RequestInit) => Response | Promise<Response>;
let reply: Reply;
let calls: { url: URL; init: RequestInit; at: number }[];
let check: ReturnType<typeof createAddressCheck>;

const right: Reply = (url) => Response.json({ answer: check.answer(url.searchParams.get("challenge")!) });
const wrong: Reply = () => Response.json({ answer: "no" });
/** An answer after `ms`, unless the try is aborted first. */
const after = (ms: number, next: Reply): Reply => (url, init) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => resolve(next(url, init)), ms);
  init.signal!.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal!.reason); });
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  reply = right;
  check = createAddressCheck({
    now: Date.now,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url, init: init!, at: Date.now() });
      return reply(url, init!);
    },
  });
});
afterEach(() => {
  check.stop();
  vi.useRealTimers();
});

describe("the address check", () => {
  it("passes on the right answer of its own host name, and the read does not wait", async () => {
    expect(check.read(HOST)).toBeNull();
    await pass(0);
    expect(check.read(HOST)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.href).toMatch(new RegExp(`^https://${HOST}/api/remote-access/ping\\?challenge=[A-Za-z0-9_-]+$`));
    expect(calls[0]!.init.redirect).toBe("manual");
  });

  it("gives a slow answer the time that is left, and shows no failure before 10 s", async () => {
    reply = after(9_000, right);
    check.read(HOST);
    await pass(8_999);
    expect(check.read(HOST)).toBeNull();
    await pass(1);
    expect(check.read(HOST)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it.each<[string, Reply]>([
    ["a wrong answer", wrong],
    ["a very long answer", (url) => Response.json({ answer: check.answer(url.searchParams.get("challenge")!), more: "x".repeat(5_000) })],
    ["a redirect", () => new Response(null, { status: 302, headers: { location: "https://other.example/" } })],
    ["an error status", () => Response.json({}, { status: 502 })],
    ["no connection", () => Promise.reject(new TypeError("fetch failed"))],
  ])("fails on %s after a try every 2 s for 10 s", async (_name, next) => {
    reply = next;
    const start = Date.now();
    check.read(HOST);
    await pass(9_999);
    expect(check.read(HOST)).toBeNull();
    expect(calls.map((call) => call.at - start)).toEqual([0, 2_000, 4_000, 6_000, 8_000]);
    await pass(1);
    expect(check.read(HOST)).toBe(false);
  });

  it("aborts a try that has no answer at 10 s", async () => {
    reply = after(60_000, right);
    check.read(HOST);
    await pass(10_000);
    expect(calls[0]!.init.signal!.aborted).toBe(true);
    expect(check.read(HOST)).toBe(false);
  });

  it("checks again after a failure, and stays false until a try passes", async () => {
    reply = wrong;
    check.read(HOST);
    await pass(10_000);
    reply = after(1_000, right);
    calls = [];
    await pass(55_000);
    expect(check.read(HOST)).toBe(false);
    await pass(500);
    expect(check.read(HOST)).toBe(false);
    expect(calls).toHaveLength(1);
    await pass(500);
    expect(check.read(HOST)).toBe(true);
  });

  it("starts no check without a read", async () => {
    reply = wrong;
    check.read(HOST);
    await pass(120_000);
    expect(calls).toHaveLength(5);
  });

  it("gives null after 60 s and checks again", async () => {
    check.read(HOST);
    await pass(59_999);
    expect(check.read(HOST)).toBe(true);
    expect(calls).toHaveLength(1);
    await pass(1);
    expect(check.read(HOST)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("drops a failure that is 60 s old", async () => {
    reply = wrong;
    check.read(HOST);
    await pass(70_000);
    expect(check.read(HOST)).toBeNull();
  });

  it("drops the result and the running check when the host name changes", async () => {
    reply = (url, init) => url.hostname === HOST
      // A late answer that ignores the abort.
      ? new Promise((resolve) => setTimeout(() => resolve(right(url, init)), 3_000))
      : wrong(url, init);
    check.read(HOST);
    expect(check.read("new.example.ts.net")).toBeNull();
    expect(calls[0]!.init.signal!.aborted).toBe(true);
    await pass(3_000);
    expect(check.read("new.example.ts.net")).toBeNull();
    await pass(7_000);
    expect(check.read("new.example.ts.net")).toBe(false);
    expect(check.read(null)).toBeNull();
    expect(check.read("new.example.ts.net")).toBeNull();
  });

  it("stops", async () => {
    reply = wrong;
    check.read(HOST);
    await pass(0);
    check.stop();
    await pass(20_000);
    expect(check.read(HOST)).toBeNull();
    expect(calls).toHaveLength(1);
  });
});
