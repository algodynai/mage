import { afterEach, describe, expect, it, vi } from "vitest";
import { StreamingDisplay } from "./streaming-display.js";

const GARDEN_BLOCK = '```openui-lang\nroot = Compare([{name: "Raised bed"}], [{point: "Drainage", values: ["good: fast"]}])\n```';

describe("StreamingDisplay", () => {
  afterEach(() => vi.useRealTimers());

  it("posts on first text, edits the complete reply, and rolls over chunks", async () => {
    const client = { rest: { post: vi.fn().mockResolvedValueOnce({ id: "one" }).mockResolvedValueOnce({ id: "two" }), patch: vi.fn() } };
    const first = vi.fn();
    const display = new StreamingDisplay(client as never, "channel", first, 60_000);
    display.append("hello");
    await display.finalize();
    expect(client.rest.post).toHaveBeenCalledWith("/channels/channel/messages", { body: { content: "hello" } });
    expect(first).toHaveBeenCalledOnce();
    expect(client.rest.patch).toHaveBeenCalledWith("/channels/channel/messages/one", { body: { content: "hello" } });
    display.append("ignored");
  });

  it("never shows source of a drawn block while a reply grows", async () => {
    const contents: string[] = [];
    const write = async (_path: string, { body }: { body: { content: string } }) => { contents.push(body.content); return { id: "one" }; };
    const display = new StreamingDisplay({ rest: { post: vi.fn(write), patch: vi.fn(write) } } as never, "channel", vi.fn(), 0);
    for (const character of `Before.\n\n${GARDEN_BLOCK}\n\nAfter.`) {
      display.append(character);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    await display.finalize();
    expect(contents.join("\n")).not.toMatch(/`|~|openui|Compare/);
    expect(contents.every((content) => content.trim())).toBe(true);
    expect(contents.at(-1)).toBe("Before.\n\n**Raised bed**\n- Drainage: ✓ fast\n\nAfter.");
  });

  it("throttles edits and posts continuation chunks", async () => {
    vi.useFakeTimers();
    const client = { rest: { post: vi.fn().mockResolvedValueOnce({ id: "one" }).mockResolvedValueOnce({ id: "two" }), patch: vi.fn().mockResolvedValue(undefined) } };
    const display = new StreamingDisplay(client as never, "channel", vi.fn(), 100);

    display.append("first");
    await vi.runAllTimersAsync();
    display.append(" second");
    display.append(" third");
    expect(client.rest.patch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(client.rest.patch).toHaveBeenCalledTimes(1);

    display.append("x".repeat(2_000));
    await display.finalize();
    expect(client.rest.post).toHaveBeenCalledTimes(2);
  });

  it("does not post after abort and keeps concurrent displays isolated", async () => {
    const firstClient = { rest: { post: vi.fn().mockResolvedValue({ id: "first" }), patch: vi.fn() } };
    const secondClient = { rest: { post: vi.fn().mockResolvedValue({ id: "second" }), patch: vi.fn() } };
    const first = new StreamingDisplay(firstClient as never, "one", vi.fn());
    const second = new StreamingDisplay(secondClient as never, "two", vi.fn());
    await first.abort();
    first.append("ignored");
    second.append("visible");
    await second.finalize();
    expect(firstClient.rest.post).not.toHaveBeenCalled();
    expect(secondClient.rest.post).toHaveBeenCalledWith("/channels/two/messages", { body: { content: "visible" } });
  });

  it("handles a failed timer render without an unhandled rejection", async () => {
    vi.useFakeTimers();
    const failure = new Error("Discord unavailable");
    const client = { rest: { post: vi.fn().mockResolvedValue({ id: "one" }), patch: vi.fn().mockRejectedValue(failure) } };
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);

    try {
      const display = new StreamingDisplay(client as never, "channel", vi.fn(), 100, undefined, undefined, cleanup);
      display.append("first");
      await vi.waitFor(() => expect(client.rest.post).toHaveBeenCalledOnce());
      display.append(" second");
      await vi.advanceTimersByTimeAsync(100);
      await Promise.resolve();

      expect(unhandled).not.toHaveBeenCalled();
      expect(cleanup).toHaveBeenCalledOnce();
      await expect(display.abort()).rejects.toBe(failure);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("handles a failed first post and runs failure cleanup", async () => {
    const client = { rest: { post: vi.fn().mockRejectedValue(new Error("Discord unavailable")), patch: vi.fn() } };
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const display = new StreamingDisplay(client as never, "channel", vi.fn(), 60_000, undefined, undefined, cleanup);

    display.append("hello");
    await expect(display.finalize()).rejects.toThrow("Discord unavailable");
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
