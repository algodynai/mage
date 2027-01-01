// @vitest-environment jsdom
import { getByRole, queryByRole, queryByText, waitFor, fireEvent, getByText } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it } from "vitest";
import type { FullHistoryMessage, HistoryViewMode } from "../../api/types";
import { ChatTranscript, type ChatTranscriptSession } from "./ChatTranscript";
import { createAppViews } from "./appViews";
import type { SimpleViewMessage } from "./chat-history";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

const reply = "Before.\n\n```openui-lang\nroot = Heading(\"Seed order\")\n```\n\nAfter.";
const at = Date.UTC(2026, 9, 1, 10, 0);

function mount(mode: HistoryViewMode, history: "stored" | "live", message?: SimpleViewMessage) {
  const [text, setText] = createSignal(history === "live" ? "```openui-lang\nroot = Stack([h])\n" : "");
  const simple: SimpleViewMessage[] = message ? [message] : history === "stored" ? [{ id: "a", role: "assistant", content: reply, timestamp: at }] : [];
  const full: FullHistoryMessage[] = history === "stored"
    ? [{ role: "assistant", content: [{ type: "text", text: reply }], timestamp: at }] : [];
  const session: ChatTranscriptSession = {
    appSessionId: () => "orchard",
    simpleMessages: () => simple,
    fullMessages: () => full,
    streamingBlocks: () => history === "live" ? [{ type: "text", text: text(), timestamp: at }] : [],
    streamingText: () => "",
    streamingThinking: () => "",
    streamingToolCalls: () => [],
    streamingFiles: () => [],
    streamingTextAt: () => null,
    streamingStartedAt: () => null,
    isStreaming: () => history === "live",
    streamingFinished: () => false,
    showInterrupted: () => false,
    activeTools: () => [],
    historyCursor: () => undefined,
    loadingEarlier: () => false,
    historyError: () => "",
    compactStatusForCurrentSession: () => undefined,
    copyTurnFor: () => undefined,
    shouldAnimate: () => false,
    loadEarlierHistory: async () => {},
  };
  dispose = render(() => <ChatTranscript agentId="orchard" session={session} viewMode={() => mode}
    appViews={createAppViews(() => "orchard", () => [])} />, document.body);
  return { setText };
}

it.each(["simple", "full"] as const)("draws the block of a stored reply in the %s view", async (mode) => {
  mount(mode, "stored");
  await waitFor(() => getByRole(document.body, "heading", { name: "Seed order" }));
});

it.each(["simple", "full"] as const)("draws the block of a live reply in the %s view, without its source", async (mode) => {
  const { setText } = mount(mode, "live");
  await waitFor(() => expect(queryByText(document.body, "Drawing…")).toBeTruthy());
  setText("```openui-lang\nroot = Stack([h])\nh = Heading(\"Seed order\")\n``");
  await waitFor(() => getByRole(document.body, "heading", { name: "Seed order" }));
  expect(document.body.textContent).not.toMatch(/root|`/);
  expect(queryByRole(document.body, "button", { name: "Copy code" })).toBeNull();
});

it("draws the controls of a stored reply off", async () => {
  const content = '```openui-lang\nroot = Stack([c, d])\n$on = true\nc = Toggle("Trash", $on)\nd = Details([why], "Why")\nwhy = Text("Frost.")\n```';
  const message: SimpleViewMessage = { id: "a", role: "assistant", content, timestamp: at };
  mount("simple", "stored", message);
  const toggle = await waitFor(() => getByRole<HTMLInputElement>(document.body, "checkbox", { name: "Trash" }));
  expect([toggle.checked, toggle.disabled]).toEqual([true, true]);
  fireEvent.click(getByText(document.body, "Why"));
  await waitFor(() => expect(document.querySelector("details")!.open).toBe(true));
});
