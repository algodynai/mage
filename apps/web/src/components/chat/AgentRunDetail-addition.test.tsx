// @vitest-environment jsdom
import { fireEvent } from "@testing-library/dom";
import type { AgentRunDetail as Detail } from "@mage/shared/types";
import { render } from "solid-js/web";
import { expect, it } from "vitest";
import { AgentRunDetail } from "./AgentRunDetail";

const call = (id: string, name: string, startedAt: number) => ({ type: "tool" as const,
  call: { id, name, arguments: {}, status: "done" as const, isError: false, startedAt, endedAt: startedAt + 10 } });
const round = (id: string, timestamp: number, text: string, tool: string) => ({
  id, role: "assistant" as const, timestamp, text, toolCallCount: 1, reasoning: [], toolCalls: [],
  parts: [{ type: "text" as const, text, timestamp }, call(id + "-call", tool, timestamp + 10)],
});

const detail = (patch: Partial<Detail>): Detail => ({
  id: "run-1", conversationId: "c1", parentRunId: null, agentId: "grug", name: "Grug", callerAgentId: "pom", callerName: "Pom",
  toolCallId: "ask-grug", origin: { kind: "chat", agentId: "pom", conversation: "main", request: "Rebase" },
  task: "Rebase the PR", status: "working", waits: [], startedAt: 1_000, hop: 1,
  steps: { items: [round("m_1", 2_000, "Rebasing now.", "git"), round("m_2", 6_000, "Writing the changelog.", "edit")], live: null },
  ...patch,
});

function withRun(run: Detail, check: (root: HTMLElement) => void) {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <AgentRunDetail run={run} detail={run} disclosures={new Map()} mode="full"
    onBack={() => {}} onClose={() => {}} onRetry={() => {}} onOpenRun={() => {}} />, root);
  try {
    root.querySelectorAll("details > summary").forEach((summary) => fireEvent.click(summary));
    check(root);
  } finally {
    dispose();
    root.remove();
  }
}

const order = (root: HTMLElement, ...texts: string[]) => {
  const all = root.textContent ?? "";
  const positions = texts.map((text) => all.indexOf(text));
  expect(positions).not.toContain(-1);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
};

it("shows an addition between the steps where the agent got it", () => {
  withRun(detail({ additions: [{ id: "a1", text: "Also update the changelog.", sentAt: 3_000, readAt: 4_000 }] }), (root) => {
    order(root, "Rebasing now.", "Added by Pom", "Also update the changelog.", "Writing the changelog.");
    expect(root.textContent).not.toContain("Not read");
  });
});

it.each([["working", "Not read yet"], ["stopped", "Not read"]] as const)(
  "shows an unread addition of a %s run after the last step", (status, note) => {
    withRun(detail({ status, additions: [{ id: "a1", text: "Also update the changelog.", sentAt: 3_000 }] }), (root) => {
      order(root, "Writing the changelog.", "Added by Pom", note, "Also update the changelog.");
      if (status === "stopped") expect(root.textContent).not.toContain("Not read yet");
    });
  });

it("says that an addition of a live run waits for your OK", () => {
  withRun(detail({ additions: [{ id: "a1", text: "Also update the changelog.", sentAt: 3_000, waitsForOk: true }] }), (root) => {
    order(root, "Writing the changelog.", "Added by Pom", "Waiting for your OK", "Also update the changelog.");
    expect(root.textContent).not.toContain("Not read yet");
  });
});

it("says why an addition was not delivered", () => {
  withRun(detail({ status: "done", additions: [{ id: "a1", text: "Also update the changelog.", sentAt: 3_000,
    error: "Grug had already finished." }] }), (root) => {
    order(root, "Added by Pom", "Not delivered: Grug had already finished.", "Also update the changelog.");
    expect(root.textContent).not.toContain("Not read");
  });
});

it("shows the time when the agent read an addition, not the time when it was sent", () => {
  const sentAt = new Date(2026, 0, 1, 10, 40).getTime();
  const readAt = new Date(2026, 0, 1, 10, 41).getTime();
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  withRun(detail({ additions: [{ id: "a1", text: "Also update the changelog.", sentAt, readAt }] }), (root) => {
    const header = [...root.querySelectorAll("span")].find((span) => span.textContent?.startsWith("Added by"));
    expect(header?.textContent).toContain(clock.format(readAt));
    expect(header?.textContent).not.toContain(clock.format(sentAt));
  });
});
