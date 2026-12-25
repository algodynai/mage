import { expect, it } from "vitest";
import { activityLiveLabel, summarizeActivity, stepLabel, thoughtLabel, toolResultSummary, formatStepDuration, formatElapsedTimer } from "./activity-summary.js";

it("resolves one-line activity labels from explicit intent, reasoning, and tool details", () => {
  const thought = "Opening notes\n\n**Check September totals**\n\nThen compare the statement.";
  const step = { name: "read_file", arguments: { path: "september.csv" } };
  expect(stepLabel({ ...step, label: "Checking the statement" }, thought)).toBe("Checking the statement");
  expect(stepLabel(step, thought)).toBe("Check September totals");
  expect(stepLabel(step, "No heading here")).toBe("Reading september.csv");
  expect(stepLabel({ name: "get_invoice", arguments: { id: "S42" } })).toBe("Get invoice · S42");
  expect(thoughtLabel(thought)).toBe("Check September totals");
  expect(thoughtLabel(thought + "\n# Reviewing the draft", { live: true })).toBe("Check September totals");
  expect(thoughtLabel(thought + "\n# Reviewing the draft\n", { live: true })).toBe("Reviewing the draft");
  expect(thoughtLabel("  ")).toBeNull();
  expect(thoughtLabel("Electing to check the totals for all reconciled September invoices before replying")).toBe(
    "Electing to check the totals for all reconciled September…",
  );
});

it("previews tool output and formats elapsed time for the rail", () => {
  expect(toolResultSummary("read_file", { text: "A\n\nB\n" })).toEqual({ text: "3 lines" });
  expect(toolResultSummary("str_replace_editor", { diff: "--- old\n+++ new\n@@\n-old\n+one\n+two" })).toEqual({ text: "+2 -1" });
  expect(toolResultSummary("write", {})).toEqual({ text: "Saved" });
  expect(toolResultSummary("rg", { text: "a:5\n\nb:7" })).toEqual({ text: "2 matches" });
  expect(toolResultSummary("grep", { text: "" })).toEqual({ text: "No matches" });
  expect(toolResultSummary("glob", { text: "a.csv\nb.csv" })).toEqual({ text: "2 files" });
  expect(toolResultSummary("ls", { text: "" })).toEqual({ text: "No files" });
  expect(toolResultSummary("bash", { text: "Report ready" })).toEqual({ text: "Report ready" });
  expect(toolResultSummary("bash", { text: '{"ok":true}' })).toEqual({});
  expect(toolResultSummary("bash", { text: "a".repeat(41) })).toEqual({});
  expect(toolResultSummary("run_command", {
    isError: true, text: "\nTool error: Could not write the September report before the cutoff\n    at fn",
  })).toEqual({ failed: true, text: "Could not write the September report…" });
  expect([400, 38000, 130000].map(formatStepDuration)).toEqual(["0.4s", "38s", "2m 10s"]);
});

it("counts nested calls and retries while folding parallel work in Simple mode", () => {
  const calls = [
    { id: "1", name: "export", arguments: { path: "a.csv", page: 1 }, status: "error", startedAt: 10, endedAt: 410 },
    { id: "2", name: "export", arguments: { page: 1, path: "a.csv" }, status: "done", startedAt: 510, endedAt: 1010 },
    { id: "3", name: "batch", label: "Read statements", status: "done" },
    { id: "4", name: "read", parentToolCallId: "3", status: "error" },
    { id: "5", name: "batch", label: "Read statements", status: "done" },
    { id: "6", name: "bash", status: "error", stopped: true },
  ] as const;
  expect(summarizeActivity(calls)).toMatchObject({ calls: 6, retries: 1, failed: 1, steps: 3 });
});

it("uses the current Activity progress, tool, pending label, thought, or fallback in order", () => {
  const thought = { type: "thinking", active: true, content: "**Checking the orchard**" } as const;
  const read = { type: "tool", name: "read_file", arguments: { path: "logging.ts" }, status: "running" } as const;
  expect(activityLiveLabel([{ ...read, progress: "Indexing 3 files..." }], "Waiting")).toBe("Indexing 3 files…");
  expect(activityLiveLabel([read, thought], "Waiting")).toBe("Reading logging.ts…");
  expect(activityLiveLabel([{ ...read, status: "error" }, read])).toBe("Retrying Reading logging.ts…");
  expect(activityLiveLabel([{ ...read, label: "Checking logs" }, { ...read, label: "Checking logs" }]))
    .toBe("Checking logs (2)…");
  expect(activityLiveLabel([thought], "Waiting")).toBe("Waiting…");
  expect(activityLiveLabel([thought])).toBe("Checking the orchard…");
  expect(activityLiveLabel([])).toBe("Thinking…");
});

it("counts questions to agents apart from tool calls and never folds them", () => {
  const ask = { name: "ask_agent", arguments: { action: "start", agent: "pom" }, label: "Asking" } as const;
  const model = summarizeActivity([
    { ...ask, id: "1", status: "error" }, { ...ask, id: "2", status: "done" }, { ...ask, id: "3", status: "done" },
    { id: "4", name: "read", status: "done" },
  ]);
  expect(model).toMatchObject({ calls: 1, steps: 1, retries: 0, failed: 1 });
  expect(model.rows.map((row) => row.length)).toEqual([1, 1, 1, 1]);
  expect([65_000, 3_723_000].map(formatElapsedTimer)).toEqual(["1:05", "1:02:03"]);
});
