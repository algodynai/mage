// @vitest-environment jsdom
import { getByRole, queryByRole, queryByText, waitFor, fireEvent, getByText } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it } from "vitest";
import type { FullHistoryMessage, HistoryViewMode } from "../../api/types";
import { ChatTranscript, type ChatTranscriptSession } from "./ChatTranscript";
import { createAppViews } from "./appViews";
import type { SimpleViewMessage } from "./chat-history";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });

const reply = "Before.\n\n```openui-lang\nroot = Heading(\"Seed order\")\n```\n\nAfter.";
const at = Date.UTC(2026, 9, 1, 10, 0);

function mountFailure(mode: HistoryViewMode, providersLink: boolean | string, asked?: string) {
  const meta = { stopReason: "error", failure: { kind: "generic" as const, page: "providers" as const } };
  const text = "Mage can’t use your Claude subscription. Sign in again, or pick another model.";
  const question: SimpleViewMessage[] = asked ? [{ id: "q", role: "user", content: asked, timestamp: at }] : [];
  const stored: FullHistoryMessage[] = asked ? [{ role: "user", content: [{ type: "text", text: asked }], timestamp: at }] : [];
  mount(mode, "stored", [...question, { id: "f", role: "assistant", content: text, timestamp: at, meta }],
    [...stored, { role: "assistant", content: [{ type: "text", text }], timestamp: at, meta }], providersLink);
}

function mount(mode: HistoryViewMode, history: "stored" | "live", messages?: SimpleViewMessage[], stored?: FullHistoryMessage[], providersLink?: boolean | string) {
  const [text, setText] = createSignal(history === "live" ? "```openui-lang\nroot = Stack([h])\n" : "");
  const simple: SimpleViewMessage[] = messages ?? (history === "stored" ? [{ id: "a", role: "assistant", content: reply, timestamp: at }] : []);
  const full: FullHistoryMessage[] = stored ?? (history === "stored"
    ? [{ role: "assistant", content: [{ type: "text", text: reply }], timestamp: at }] : []);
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
  dispose = render(() => <ChatTranscript agentId="orchard" session={session} viewMode={() => mode} providersLink={providersLink}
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
  mount("simple", "stored", [message]);
  const toggle = await waitFor(() => getByRole<HTMLInputElement>(document.body, "checkbox", { name: "Trash" }));
  expect([toggle.checked, toggle.disabled]).toEqual([true, true]);
  fireEvent.click(getByText(document.body, "Why"));
  await waitFor(() => expect(document.querySelector("details")!.open).toBe(true));
});

// ALG-1308: seams from the issue "Testing Decisions".
const failure = "Mage can’t use your Claude subscription. Sign in again, or pick another model.";
it.each(["simple", "full"] as const)("keeps a read-only chat at the text of a failed login in the %s view", (mode) => {
  setCapabilitiesForTests({ desktopSetup: true });
  try {
    mountFailure(mode, false);
    const row = getByRole(document.body, "status");
    expect(row.textContent).toBe(failure);
    expect(queryByRole(row, "link")).toBeNull();
  } finally {
    resetCapabilitiesForTests();
  }
});

it.each(["simple", "full"] as const)("opens Providers from a failed login of the agent chat in the %s view", (mode) => {
  setCapabilitiesForTests({ desktopSetup: true });
  try {
    mountFailure(mode, true);
    const row = getByRole(document.body, "status");
    expect(row.textContent).toBe(failure + "Open Providers");
    expect(getByRole(row, "link", { name: "Open Providers" }).getAttribute("href")).toBe("/settings/providers");
  } finally {
    resetCapabilitiesForTests();
  }
});

// This computer has no Providers here: the page is the one of the linked gateway.
it.each(["simple", "full"] as const)("opens Providers of the linked gateway of the agent in the %s view", (mode) => {
  mountFailure(mode, "Harbor");
  const row = getByRole(document.body, "status");
  expect(getByRole(row, "link", { name: "Open Providers" }).getAttribute("href")).toBe("/settings/admin/providers?gateway=Harbor");
});

it.each(["simple", "full"] as const)("keeps the time of a failed login with its row, apart from other messages, in the %s view", (mode) => {
  mountFailure(mode, true, "Water the beds.");
  const row = getByRole(document.body, "status");
  const group = row.parentElement!;
  expect(group.textContent).toMatch(/^Mage can’t use your Claude subscription\..*\d{1,2}:\d{2}/);
  expect(group.textContent).not.toContain("Water the beds.");
});

it.each(["simple", "full"] as const)("opens Providers for a multi-user superadmin who has the page, in the %s view", (mode) => {
  setCapabilitiesForTests({ multiUser: true, modelAccess: true, user: { id: "u", role: "superadmin" } as never });
  try {
    mountFailure(mode, true);
    expect(getByRole(getByRole(document.body, "status"), "link", { name: "Open Providers" }).getAttribute("href")).toBe("/settings/providers");
  } finally {
    resetCapabilitiesForTests();
  }
});
