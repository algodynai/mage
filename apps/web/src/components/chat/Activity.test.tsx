import { fireEvent, getByRole, getByText, queryAllByText, queryByText, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { expect, it } from "vitest";
import { Activity, type ActivityStep } from "./Activity";

it("keeps activity closed until requested and keeps disclosures open when live progress settles", () => {
  const root = document.createElement("div");
  const [steps, setSteps] = createSignal<ActivityStep[]>([]);
  const [running, setRunning] = createSignal(true);
  const call = { type: "tool", id: "read", name: "read", arguments: { path: "september.csv" },
    label: "Checking the statement", startedAt: 100 } as const;
  const dispose = render(() => <Activity steps={steps()} mode="full" running={running()}
    pendingLabel={running() ? "Finding the statement" : undefined} />, root);
  try {
    const summary = getByText(root, "Finding the statement…").closest("summary")!;
    expect(summary.parentElement?.hasAttribute("open")).toBe(false);
    expect(queryByText(root, "Checking the statement")).toBeNull();
    setSteps([{ ...call, status: "running", progress: "Reading the second page" }]);
    expect(getByText(root, "Reading the second page…").closest("summary")).toBe(summary);
    expect(summary.parentElement?.hasAttribute("open")).toBe(false);
    expect(queryByText(root, "Checking the statement")).toBeNull();
    fireEvent.click(summary);
    fireEvent.click(getByText(root, "Checking the statement"));
    setSteps([{ ...call, status: "done", endedAt: 500, result: { text: "September" } }]);
    setRunning(false);
    expect(getByText(root, "Worked for 0.4s · 1 tool call")).toBeTruthy();
    expect(summary.parentElement?.hasAttribute("open")).toBe(true);
    expect(getByText(root, "September").closest("details")?.hasAttribute("open")).toBe(true);
  } finally {
    dispose();
  }
});

it("shows failed output, successful retries and nested results in Full, then folds them in Simple", () => {
  const root = document.createElement("div");
  const [mode, setMode] = createSignal<"simple" | "full">("full");
  const steps: ActivityStep[] = [
    { type: "thinking", content: "**Check statements**\n\nCompare the September totals.", startedAt: 0, endedAt: 100 },
    { type: "tool", id: "failed", name: "bash", arguments: { command: "export-report" }, label: "Exporting totals",
      status: "error", result: { text: "Error: Missing folder" }, startedAt: 100, endedAt: 400 },
    { type: "tool", id: "retry", name: "bash", arguments: { command: "export-report" },
      status: "done", result: { text: "Exported" }, startedAt: 500, endedAt: 1000 },
    { type: "tool", id: "child", parentToolCallId: "retry", name: "write_file", status: "done", result: { text: "OK" } },
  ];
  const dispose = render(() => <Activity steps={steps} mode={mode()} />, root);
  try {
    fireEvent.click(getByText(root, "Worked for 1.0s · 3 tool calls · 1 retry"));
    fireEvent.click(getByText(root, "Exporting totals"));
    expect(getByText(root, "Failed")).toBeTruthy();
    expect(getByText(root, /Missing folder/, { selector: "pre" })).toBeTruthy();
    expect(within(getByText(root, "Exporting totals").closest("details")!).getByText("Shell")).toBeTruthy();
    expect(getByText(root, "retry bash")).toBeTruthy();
    expect(getByText(root, "write_file")).toBeTruthy();
    fireEvent.click(getByText(root, "Check statements"));
    expect(getByText(root, /Compare the September totals/)).toBeTruthy();
    setMode("simple");
    expect(getByText(root, "Worked for 1.0s · 1 step")).toBeTruthy();
    expect(getByText(root, "Exporting totals")).toBeTruthy();
    for (const hidden of ["retry bash", "write_file", "Check statements", "Shell", "Failed"]) {
      expect(queryByText(root, hidden)).toBeNull();
    }
  } finally {
    dispose();
  }
});

it("shows parallel intent once, exposes the diff, and reserves the group error for an unanswered failure", () => {
  const root = document.createElement("div");
  const [unanswered, setUnanswered] = createSignal(false);
  const steps: ActivityStep[] = [
    { type: "tool", id: "edit-one", name: "edit", arguments: { path: "july.csv" }, label: "Correcting totals",
      status: "done", result: { text: "Corrected", diff: "-4\n+5" } },
    { type: "tool", id: "edit-two", name: "edit", arguments: { path: "august.csv" }, label: "Correcting totals",
      status: "error", result: { text: "Error: Read-only file" } },
  ];
  const dispose = render(() => <Activity steps={steps} mode="full" failedWithoutReply={unanswered()} />, root);
  try {
    const summary = getByText(root, "Worked · 2 tool calls · 1 failed").closest("summary")!;
    expect(within(summary).getByRole("img", { name: "Completed" })).toBeTruthy();
    fireEvent.click(summary);
    expect(queryAllByText(root, "Correcting totals")).toHaveLength(1);
    expect(getByText(root, "august.csv")).toBeTruthy();
    const edit = getByText(root, "Correcting totals").closest("summary")!;
    fireEvent.click(edit);
    const well = within(edit.closest("details")!);
    expect(well.getByText("Diff")).toBeTruthy();
    expect(well.getByText("-4 +5", { selector: "pre" })).toBeTruthy();
    setUnanswered(true);
    expect(getByRole(summary, "img", { name: "Error" })).toBeTruthy();
  } finally {
    dispose();
  }
});
