// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import type { RoomMention } from "@mage/shared/types";
import { afterEach, expect, it, vi } from "vitest";
import type { RoomAgentProfile } from "../../lib/room-agents";
import { formatElapsed, mentionStatusLine, RoomMessageContent } from "./MentionPill";

it("words the hover card status line", () => {
  expect(formatElapsed(48_900)).toBe("0:48");
  expect(formatElapsed(125_000)).toBe("2:05");
  expect(mentionStatusLine("working", { elapsed: 48_000 })).toBe("Working · 0:48");
  expect(mentionStatusLine("working")).toBe("Working");
  expect(mentionStatusLine("replied")).toBe("Replied");
  expect(mentionStatusLine("replied", { repliedAt: new Date(2026, 0, 1, 15, 5).getTime() })).toMatch(/^Replied · 3:05\s?PM$/);
  expect(mentionStatusLine("received")).toBe("Received · waiting to start");
  expect(mentionStatusLine("ended")).toBe("Ended");
});

const agents: RoomAgentProfile[] = [
  { id: "jony", name: "Jony", wireId: "jony" },
  { id: "gordon@Mac-Studio.local", name: "Gordon", wireId: "gordon@Mac-Studio.local", borrowed: true },
];

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function show(mention: RoomMention, options: { token?: string; viewerId?: string; onOpenRun?: (selection: unknown) => void } = {}) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 404 })));
  const root = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <RoomMessageContent room={{ id: "orchard" }} agents={agents} status={{ roomRuns: [] }} owner={false}
    viewerId={options.viewerId} onOpenRun={options.onOpenRun ?? (() => {})}
    item={{ id: "r_1", role: "user", sender: "Thinh", timestamp: Date.now(), text: `${options.token ?? "@jony"} check`, mentions: [mention] }} />, root);
  return within(root);
}
const startedBy = { id: "thinh", name: "Thinh" };
const card = (pill: HTMLElement) => {
  fireEvent.click(pill);
  return within(document.getElementById(pill.getAttribute("aria-controls")!)!);
};

it("keeps the hourglass while the run waits, although the agent already answered", () => {
  const onOpenRun = vi.fn();
  const view = show({ agentId: "jony", state: "replied", replyId: "r_2", agentRunId: "ar_1",
    live: { status: "waiting", waitingFor: [{ agentId: "lode", name: "Lode" }], startedBy } }, { viewerId: "thinh", onOpenRun });
  const popup = card(view.getByRole("button", { name: "@jony, Waiting" }));
  expect(popup.getByText("Waiting for Lode")).toBeTruthy();
  expect(popup.getByRole("button", { name: "Stop" })).toBeTruthy();
  fireEvent.click(popup.getByRole("button", { name: "Open run" }));
  expect(onOpenRun).toHaveBeenCalledWith({ agentId: "jony", name: "Jony", messageId: "r_1", agentRunId: "ar_1" });
});

it("offers no Stop to a member who did not start the run", () => {
  const popup = card(show({ agentId: "jony", state: "working", agentRunId: "ar_1", live: { status: "working", startedBy } },
    { viewerId: "morgan" }).getByRole("button", { name: "@jony, Working" }));
  expect(popup.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(popup.getByText("Only Thinh can stop it")).toBeTruthy();
});

it.each([
  ["offline", "Mac-Studio is offline. Gordon didn’t get this request.", "Offline"],
  ["hop_limit", "Pom and Jony used all 3 hops in this conversation.", "Not started"],
  ["not_allowed", "Thinh can’t use Jony.", "Not started"],
] as const)("says why a refused mention (%s) started nobody", (reason, text, label) => {
  const popup = card(show({ agentId: "jony", state: "ended", notStarted: { reason, text } }).getByRole("button", { name: `@jony, ${label}` }));
  expect(popup.getByText(text)).toBeTruthy();
  expect(popup.queryByRole("button")).toBeNull();
});

it("says that the agent may still work while the link to its gateway is down", () => {
  const popup = card(show({ agentId: "gordon@Mac-Studio.local", state: "working", agentRunId: "ar_1",
    live: { status: "working", offline: true, startedBy } }, { token: "@gordon" })
    .getByRole("button", { name: "@gordon, Offline" }));
  expect(popup.getByText("Mac-Studio is offline. Gordon may still be working there.")).toBeTruthy();
});

function showAgentMessage(text: string, mention: RoomMention, viewerId: string) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 404 })));
  const root = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <RoomMessageContent room={{ id: "orchard" }} agents={agents} status={{ roomRuns: [] }} owner={false}
    viewerId={viewerId} onOpenRun={() => {}}
    item={{ id: "r_2", role: "assistant", agentId: "pom", sender: "Pom", timestamp: Date.now(), toolCallCount: 0, text, mentions: [mention] }} />, root);
  return within(root);
}

it("offers Cancel on a queued request of an agent to the member who started the conversation", () => {
  const mention = { agentId: "jony", state: "received" as const, cancelBy: "morgan" };
  const popup = card(showAgentMessage("@jony check", mention, "morgan").getByRole("button", { name: "@Jony, Received" }));
  expect(popup.getByRole("button", { name: "Cancel request" })).toBeTruthy();
});

it("offers no Cancel on that request to another member", () => {
  const mention = { agentId: "jony", state: "received" as const, cancelBy: "morgan" };
  const popup = card(showAgentMessage("@jony check", mention, "riley").getByRole("button", { name: "@Jony, Received" }));
  expect(popup.queryByRole("button", { name: "Cancel request" })).toBeNull();
});

it("shows a message with the characters that mark a mention while it renders", () => {
  const view = showAgentMessage("@jony see \uE000999\uE001 and \uE0000\uE001", { agentId: "jony", state: "replied" }, "morgan");
  expect(view.getAllByRole("button", { name: "@Jony, Replied" })).toHaveLength(1);
  expect(document.body.textContent).toContain("999");
});

it("renders a message that writes the mention marks as HTML entities", () => {
  const view = showAgentMessage("&#xE000;999&#xE001; &#xE000;0&#xE001; @jony", { agentId: "jony", state: "replied" }, "morgan");
  expect(view.getAllByRole("button", { name: "@Jony, Replied" })).toHaveLength(1);
  expect(document.body.textContent).toContain("\uE000999\uE001 \uE0000\uE001 ");
});

it("draws a block of an agent message, with pills in the text before and after it", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 404 })));
  const root = document.body.appendChild(document.createElement("div"));
  const text = 'Ask @jony first.\n\n```openui-lang\nroot = Button("Plant @gordon")\n```\n\nThen @gordon digs.';
  dispose = render(() => <RoomMessageContent room={{ id: "orchard" }} agents={agents} status={{ roomRuns: [] }} owner={false}
    onOpenRun={() => {}}
    item={{ id: "r_2", role: "assistant", agentId: "iris", sender: "Iris", timestamp: Date.now(), toolCallCount: 0, text,
      mentions: [{ agentId: "jony", state: "replied" }, { agentId: "gordon@Mac-Studio.local", state: "replied" }] }} />, root);
  const view = within(root);
  const button = await view.findByRole("button", { name: "Plant @gordon" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  const jony = view.getByRole("button", { name: "@Jony, Replied" });
  const gordon = view.getByRole("button", { name: "@Gordon, Replied" });
  await waitFor(() => expect(jony.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  expect(button.compareDocumentPosition(gordon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(root.textContent).not.toContain("openui-lang");
});
