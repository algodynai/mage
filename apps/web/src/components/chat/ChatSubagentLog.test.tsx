// @vitest-environment jsdom
import { fireEvent, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import type { SubagentRun } from "@mage/shared/types";
import { ChatSubagentLog } from "./ChatSubagentLog";
import type { ChatSubagents } from "./chat-subagents";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

const run: SubagentRun = { id: "run-1", label: "Survey", status: "running", mode: "async", cwd: "/tmp", prompt: "Count.",
  startedAt: "2026-10-01T10:00:00.000Z", updates: [] };

/** Shows a log of 1,000 px in a 200 px body. `arrive` adds one entry and makes the log `height` px long. */
async function open() {
  let height = 1_000;
  let text = "First entry";
  let reads = 0;
  let answer!: () => void;
  const first = new Promise<void>((resolve) => { answer = resolve; });
  vi.stubGlobal("fetch", vi.fn(async () => {
    if (!reads) await first;
    return Response.json({ events: [{ type: "assistant", text }], cursor: ++reads });
  }));
  const [logRevision, setLogRevision] = createSignal(0);
  const chat = { agentId: "lead", logRevision, openLog: vi.fn() } as unknown as ChatSubagents;
  dispose = render(() => <ChatSubagentLog chat={chat} run={run} />, document.body);
  const view = within(document.body);
  const body = view.getByRole("status").parentElement!;
  // As a browser does, the body keeps the position between the top and the end.
  let top = 0;
  Object.defineProperties(body, {
    scrollHeight: { get: () => height }, clientHeight: { value: 200 },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 200)); } },
  });
  answer();
  await view.findByText("First entry");
  return {
    view, body,
    async arrive(entry: string, next: number) {
      height = next;
      text = entry;
      setLogRevision((value) => value + 1);
      await view.findByText(entry);
    },
    scrollTo(top: number) {
      body.scrollTop = top;
      fireEvent.scroll(body);
    },
  };
}

it("opens at the latest entry", async () => {
  const { body } = await open();
  expect(body.scrollTop).toBe(800);
});

it("keeps new entries in view while the reader is within 64 px of the end", async () => {
  const { body, arrive, scrollTo } = await open();
  await arrive("Second entry", 1_400);
  expect(body.scrollTop).toBe(1_200);
  // 64 px above the end: 1,400 - 200 - 64.
  scrollTo(1_136);
  await arrive("Third entry", 1_600);
  expect(body.scrollTop).toBe(1_400);
});

it("stays in place after a scroll up, and follows again after a scroll to the end", async () => {
  const { body, arrive, scrollTo } = await open();
  // 65 px above the end: 1,000 - 200 - 65.
  scrollTo(735);
  await arrive("Second entry", 1_400);
  expect(body.scrollTop).toBe(735);
  scrollTo(1_200);
  await arrive("Third entry", 1_600);
  expect(body.scrollTop).toBe(1_400);
});

it("offers Jump to latest only after a scroll up, and the press goes to the end and follows again", async () => {
  const { view, body, arrive, scrollTo } = await open();
  const jump = () => view.queryByRole("button", { name: "Jump to latest" });
  expect(jump()).toBeNull();
  scrollTo(100);
  await arrive("Second entry", 1_400);
  fireEvent.click(jump()!);
  expect(body.scrollTop).toBe(1_200);
  expect(jump()).toBeNull();
  await arrive("Third entry", 1_600);
  expect(body.scrollTop).toBe(1_400);
});
