import { afterEach, expect, it, vi } from "vitest";
import { fetchWebhookCalls } from "./webhooks";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const calls = [
  { id: "second", at: "2026-01-01T00:02:00.000Z", outcome: "running", run: "webhook:build:second" },
  { id: "first", at: "2026-01-01T00:01:00.000Z", outcome: "done", finishedAt: "2026-01-01T00:01:09.000Z" },
];

it("loads the calls of a local webhook and returns the list as sent", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ calls })));
  vi.stubGlobal("fetch", fetch);
  expect(await fetchWebhookCalls("pif agent", "build/main")).toEqual(calls);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/agents/pif%20agent/webhooks/build%2Fmain/calls");
});

it("loads the calls through the relay of a linked gateway", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ calls: [] })));
  vi.stubGlobal("fetch", fetch);
  expect(await fetchWebhookCalls("pif", "build", "east side")).toEqual([]);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/relay/gateways/east%20side/api/agents/pif/webhooks/build/calls");
});

it("shows the server's message, or the fallback copy when it sends none", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ error: "Only agent managers can change team webhooks" }, { status: 403 }))
    .mockResolvedValueOnce(new Response("boom", { status: 500 })));
  await expect(fetchWebhookCalls("pif", "build")).rejects.toThrow("Only agent managers can change team webhooks");
  await expect(fetchWebhookCalls("pif", "build")).rejects.toThrow("Failed to load webhook calls. Try again.");
});

it("gives up after 15 seconds with the timeout copy", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn((_path: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  })));
  const result = expect(fetchWebhookCalls("pif", "build")).rejects.toThrow("Loading webhook calls timed out. Try again.");
  await vi.advanceTimersByTimeAsync(15_000);
  await result;
});
