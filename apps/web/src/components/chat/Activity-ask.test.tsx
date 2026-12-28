import { fireEvent, getByRole, getByText, queryByText } from "@testing-library/dom";
import type { AgentRun } from "@mage/shared/types";
import { render } from "solid-js/web";
import { expect, it } from "vitest";
import { Activity, type ActivityStep, type AgentRunMaps } from "./Activity";

const run = (patch: Partial<AgentRun> = {}): AgentRun => ({
  id: "run-pom", conversationId: "c1", parentRunId: null, agentId: "pom", name: "Pom", callerAgentId: "lead",
  callerName: "Lead", toolCallId: "ask-pom", origin: { kind: "chat", agentId: "lead", conversation: "main", request: "r" },
  task: "Check the roadmap", status: "done", waits: [], startedAt: 1_000, endedAt: 63_000, hop: 1, ...patch,
});
const maps = (...runs: AgentRun[]): AgentRunMaps => ({
  byCall: () => new Map(runs.map((item) => [item.toolCallId, item])),
  byId: () => new Map(runs.map((item) => [item.id, item])),
});
const ask = (patch: Partial<Extract<ActivityStep, { type: "tool" }>> = {}): ActivityStep => ({
  type: "tool", id: "ask-pom", name: "ask_agent", status: "done",
  arguments: { action: "start", agent: "pom", message: "Check the roadmap" }, ...patch,
});

function withActivity(steps: ActivityStep[], agentRuns: AgentRunMaps | undefined,
  check: (root: HTMLElement) => void, options: { running?: boolean; mode?: "simple" | "full" } = {}) {
  const root = document.createElement("div");
  const dispose = render(() => <Activity steps={steps} mode={options.mode ?? "full"} running={options.running}
    agentRuns={agentRuns} />, root);
  try {
    fireEvent.click(root.querySelector("summary")!);
    check(root);
  } finally {
    dispose();
  }
}

const box = (root: HTMLElement) => root.querySelector<HTMLElement>(".yp-askbox")!;

it.each([
  ["working", { status: "working", endedAt: undefined, startedAt: Date.now() - 65_000 }, "Working", /^1:0\d$/],
  ["waiting", { status: "waiting", endedAt: undefined,
    waitingFor: [{ runId: "a", agentId: "connie", name: "Connie" }, { runId: "b", agentId: "sam", name: "Sam" }] },
  "Waiting", "Waiting for Connie, Sam"],
  ["done", { status: "done" }, "Done", "Done in 1:02"],
  ["done after an hour", { status: "done", endedAt: 3_724_000 }, "Done", "Done in 1:02:03"],
  ["failed", { status: "failed" }, "Failed", "Failed"],
  ["stopped", { status: "stopped" }, "Stopped", "Stopped"],
] as const)("shows a %s question in both modes", (_name, patch, glyph, status) => {
  for (const mode of ["full", "simple"] as const) {
    withActivity([ask()], maps(run(patch as Partial<AgentRun>)), (root) => {
      expect(getByText(root, "Asking Pom")).toBeTruthy();
      expect(getByText(box(root), "Check the roadmap")).toBeTruthy();
      expect(getByRole(box(root), "img", { name: glyph })).toBeTruthy();
      expect(getByText(box(root), status)).toBeTruthy();
      expect(root.querySelector(".yp-activity__node [aria-label='Completed']")).toBeTruthy();
    }, { mode });
  }
});

it.each(["start", "resume"])("shows why a %s was refused, without the box, in both modes", (action) => {
  const reason = "No agent \"ghost\". You can ask: connie, sam, alexander.";
  for (const mode of ["full", "simple"] as const) {
    withActivity([ask({ status: "error", arguments: { action, agent: "ghost", message: "Count" },
      result: { text: JSON.stringify({ isError: true, error: reason }, null, 2), isError: true } })], maps(), (root) => {
      expect(getByText(root, "Worked · 1 failed", { exact: false })).toBeTruthy();
      expect(getByText(root, "Failed")).toBeTruthy();
      expect(getByText(root, reason, { ignore: "pre" })).toBeTruthy();
      expect(box(root)).toBeNull();
      expect(queryByText(root, /Asking/)).toBeNull();
    }, { mode });
  }
});

it("takes the question from the call when no run is known", () => {
  withActivity([ask({ startedAt: 1_000, endedAt: 5_000 })], undefined, (root) => {
    expect(getByText(root, "Asking pom")).toBeTruthy();
    expect(getByText(box(root), "Check the roadmap")).toBeTruthy();
    expect(getByText(box(root), "Done in 0:04")).toBeTruthy();
  });
});

it("hides repeated status checks and counts asked agents apart from tool calls", () => {
  const status = { arguments: { action: "status", runId: "run-pom", wait: true } };
  const connie = run({ id: "run-connie", toolCallId: "ask-connie", agentId: "connie", name: "Connie" });
  withActivity([
    ask(), ask({ id: "check-pom", ...status }), { type: "tool", id: "read", name: "read", status: "done" },
    ask({ id: "ask-connie", arguments: { action: "start", agent: "connie", message: "Check the budget" } }),
  ], maps(run(), connie), (root) => {
    expect(getByText(root, "Worked · 1 tool call · 2 agents asked")).toBeTruthy();
    expect(root.querySelectorAll(".yp-askbox")).toHaveLength(2);
    expect(queryByText(root, "ask_agent")).toBeNull();
  });
});

it("shows a status check as the question when its call is not in the answer", () => {
  withActivity([ask({ id: "check-pom", arguments: { action: "status", runId: "run-pom" } })], maps(run()), (root) => {
    expect(getByText(root, "Worked · 1 agent asked")).toBeTruthy();
    expect(getByText(root, "Asking Pom")).toBeTruthy();
  });
});

it("names only the agents that still work while the only live call checks asked agents", () => {
  const connie = run({ id: "run-connie", toolCallId: "ask-connie", agentId: "connie", name: "Connie", status: "working" });
  withActivity([
    ask(), ask({ id: "ask-connie", arguments: { action: "start", agent: "connie", message: "Check the budget" } }),
    ask({ id: "check", status: "running", arguments: { action: "status", runId: "run-connie", wait: true } }),
  ], maps(run(), connie), (root) => {
    const summary = getByText(root, "Waiting for Connie · 2 agents asked").closest("summary")!;
    expect(getByRole(summary, "img", { name: "Waiting" })).toBeTruthy();
    // The waiting line stays muted: no sweep and no running ink.
    expect(summary.querySelector(".yp-thinking__text")).toBeNull();
    expect(summary.closest(".yp-activity")!.getAttribute("data-state")).toBe("wait");
  }, { running: true });
});

it("does not count a question that the user stopped as a failed call", () => {
  withActivity([ask({ status: "error", result: { text: "", isError: true }, startedAt: 1_000, endedAt: 5_000 })],
    maps(run({ status: "stopped" })), (root) => {
      expect(getByText(root, "Worked for 4.0s · 1 agent asked")).toBeTruthy();
    });
});

it.each(["working", "waiting"] as const)("shows that the gateway of a %s question is offline, in both modes", (status) => {
  const remote = run({ agentId: "pom@Mac-Studio", gateway: "Mac-Studio", offlineSince: Date.now(), status, endedAt: undefined });
  for (const mode of ["full", "simple"] as const) {
    withActivity([ask()], maps(remote), (root) => {
      expect(getByText(root, "Asking Pom")).toBeTruthy();
      expect(getByText(box(root), "Check the roadmap")).toBeTruthy();
      expect(getByRole(box(root), "img", { name: "Offline" })).toBeTruthy();
      expect(getByText(box(root), "Mac-Studio is offline")).toBeTruthy();
    }, { mode });
  }
});

it("says Needs your OK on the Asking box of a run that waits for the user", () => {
  withActivity([ask({ status: "running" })], maps(run({ status: "waiting", endedAt: undefined, needsOk: true })), (root) => {
    expect(getByRole(box(root), "img", { name: "Waiting" })).toBeTruthy();
    expect(getByText(box(root), "Needs your OK")).toBeTruthy();
  }, { running: true });
});

it("shows an addition as a row of its own, in both modes", () => {
  for (const mode of ["full", "simple"] as const) {
    withActivity([ask({ id: "add", arguments: { action: "steer", runId: "run-pom", message: "Also check the budget" },
      result: { text: JSON.stringify({ runId: "run-pom", agent: "pom", addition: "next_step" }) } })], maps(run()), (root) => {
      expect(getByText(root, "Added to Pom's request")).toBeTruthy();
      expect(getByText(root, "Also check the budget", { ignore: "pre" })).toBeTruthy();
      expect(queryByText(root, /agents? asked/)).toBeNull();
    }, { mode });
  }
});

it("shows why an addition was refused", () => {
  const reason = "That run ended. Nothing was sent.";
  withActivity([ask({ status: "error", arguments: { action: "steer", runId: "run-pom", message: "Also check the budget" },
    result: { text: JSON.stringify({ isError: true, error: reason }), isError: true } })], maps(run()), (root) => {
    expect(getByText(root, reason, { ignore: "pre" })).toBeTruthy();
    expect(queryByText(root, /Added to/)).toBeNull();
  });
});

it("says that it asked to add when the link did not confirm the addition", () => {
  withActivity([ask({ id: "add", arguments: { action: "steer", runId: "run-pom", message: "Also check the budget" },
    result: { text: JSON.stringify({ runId: "run-pom", agent: "pom@ridge", addition: "not_confirmed" }) } })], maps(run()), (root) => {
    expect(getByText(root, "Asked to add to Pom's request")).toBeTruthy();
    expect(queryByText(root, "Added to Pom's request")).toBeNull();
  });
});

it("says that it asked to add while the addition waits for the OK", () => {
  withActivity([ask({ id: "add", arguments: { action: "steer", runId: "run-pom", message: "Also check the budget" },
    result: { text: JSON.stringify({ runId: "run-pom", agent: "pom@ridge", addition: "waiting_for_ok" }) } })], maps(run()), (root) => {
    expect(getByText(root, "Asked to add to Pom's request")).toBeTruthy();
    expect(queryByText(root, "Added to Pom's request")).toBeNull();
  });
});
