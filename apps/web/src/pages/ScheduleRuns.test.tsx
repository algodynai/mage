// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Suspense } from "solid-js";
import { splitProps, type JSX } from "solid-js";
import type { ScheduleRun } from "@mage/shared/types";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";

const { fetchRunsMock, fetchJobsMock, runNowMock, ScheduleAlreadyRunningError } = vi.hoisted(() => ({
  fetchRunsMock: vi.fn(),
  fetchJobsMock: vi.fn(),
  runNowMock: vi.fn(),
  ScheduleAlreadyRunningError: class ScheduleAlreadyRunningError extends Error {},
}));
vi.mock("../api/schedules", () => ({
  fetchScheduleRuns: fetchRunsMock, fetchSchedules: fetchJobsMock, runScheduleNow: runNowMock, ScheduleAlreadyRunningError,
}));
vi.mock("../api/agents", () => ({ fetchAgents: () => Promise.resolve([]) }));
vi.mock("@solidjs/router", () => ({
  A: (props: JSX.AnchorHTMLAttributes<HTMLAnchorElement>) => {
    const [local, rest] = splitProps(props, ["children"]);
    return <a {...rest}>{local.children}</a>;
  },
  useParams: () => ({ agentId: "scribe", jobId: "once-job" }),
}));

import { ScheduleRuns } from "./ScheduleRuns";
import { PageToolbarSlot } from "../components/PageToolbar";

let container: HTMLElement;
let dispose: (() => void) | undefined;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const run = (patch: Partial<ScheduleRun>): ScheduleRun => ({
  id: "run-1", jobId: "once-job", agentId: "scribe", firedAt: "2026-10-05T08:00:00Z",
  startedAt: "2026-10-05T08:00:00Z", finishedAt: "2026-10-05T08:01:05Z",
  status: "ok", runKind: "woke_agent", prompt: "Send digest", storageOwnerId: null,
  ...patch,
});

const job = { id: "once-job", name: "Bank sync", enabled: true, schedule: { cron: "0 * * * *" }, payload: {} };
const runButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Run now"]');

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  setCapabilitiesForTests({ extensions: { scheduler: true }, enableCronMonitoring: true });
  fetchRunsMock.mockReset().mockResolvedValue([]);
  fetchJobsMock.mockReset().mockResolvedValue([]);
  runNowMock.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  resetCapabilitiesForTests();
  vi.useRealTimers();
});

describe("ScheduleRuns", () => {
  it("links Back to jobs and the Jobs breadcrumb to the Jobs panel", async () => {
    dispose = render(() => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><ScheduleRuns /></>}</PageToolbarSlot>, container);
    await settle();
    expect(container.querySelector<HTMLAnchorElement>('a[aria-label="Back to jobs"]')?.getAttribute("href")).toBe("/chat/scribe?panel=jobs");
    expect(Array.from(container.querySelectorAll<HTMLAnchorElement>("a")).find((a) => a.textContent === "Jobs")?.getAttribute("href")).toBe("/chat/scribe?panel=jobs");
  });

  it("shows the job name and script schedule in the header", async () => {
    fetchJobsMock.mockResolvedValue([{ id: "once-job", name: "Bank sync", schedule: { cron: "0 * * * *", tz: "Etc/GMT+11" }, payload: { script: "check" } }]);
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(container.querySelector("h1")?.textContent).toBe("Bank sync");
    expect(container.textContent).toContain("Every hour (Etc/GMT+11) · runs a check script first");
  });
  it("starts the job and immediately reloads a running row", async () => {
    fetchJobsMock.mockResolvedValue([job]);
    fetchRunsMock.mockResolvedValueOnce([]).mockResolvedValue([run({ status: "running" })]);
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(runButton()?.disabled).toBe(false);
    runButton()!.click();
    expect(runButton()?.disabled).toBe(true);
    await settle();
    expect(runNowMock).toHaveBeenCalledWith("scribe", "once-job", undefined);
    expect(fetchRunsMock).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[aria-label^="Running run of Bank sync,"]')).not.toBeNull();
    expect(runButton()?.disabled).toBe(true);
    expect(container.textContent).toContain("All 1 run.");
  });

  it.each([true, false])("applies the job owner rule when multi-user is %s", async (multiUser) => {
    setCapabilitiesForTests({ extensions: { scheduler: true }, enableCronMonitoring: true, multiUser });
    fetchJobsMock.mockResolvedValue([{ ...job, ownerUserId: "another-user" }]);
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(!!runButton()).toBe(!multiUser);
    expect(container.textContent?.includes("Use Run now to try it first.")).toBe(!multiUser);
  });

  it.each([
    [new ScheduleAlreadyRunningError(), "Bank sync is already running."],
    [new Error("Gateway refused the request."), "Gateway refused the request."],
    [null, "Failed to start the job."],
  ])("reports a failed start and refetches the runs", async (failure, message) => {
    fetchJobsMock.mockResolvedValue([job]);
    runNowMock.mockRejectedValueOnce(failure);
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    runButton()!.click();
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(message);
    expect(fetchRunsMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the job header and disables Run now while runs load, then shows the next run", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 18, 12) });
    let answer!: (runs: ScheduleRun[]) => void;
    fetchRunsMock.mockReturnValue(new Promise<ScheduleRun[]>((resolve) => { answer = resolve; }));
    fetchJobsMock.mockResolvedValue([{ ...job, state: { nextRunAtMs: new Date(2026, 11, 24, 7).getTime() } }]);
    dispose = render(() => <ScheduleRuns />, container);
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector("h1")?.textContent).toBe("Bank sync");
    expect(runButton()?.disabled).toBe(true);
    answer([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(container.textContent).toMatch(/Bank sync runs next on Thursday at 0?7:00(?: AM)?\. Use Run now to try it first\./);
  });

  it("falls back to the route id and omits the empty state body if the job is absent", async () => {
    fetchJobsMock.mockRejectedValueOnce(new Error("Schedule list failed"));
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(container.querySelector("h1")?.textContent).toBe("once-job");
    expect(container.querySelector("h2")?.textContent).toBe("No runs yet");
    expect(container.querySelector("p")).toBeNull();
    expect(runButton()).toBeNull();
  });

  it("shows monitoring-off instructions for the gateway admin in multi-user mode", async () => {
    setCapabilitiesForTests({ extensions: { scheduler: true }, enableCronMonitoring: false, multiUser: true });
    fetchJobsMock.mockResolvedValue([job]);
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(container.querySelector("h1")?.textContent).toBe("Bank sync");
    expect(container.textContent).toContain("The gateway admin can turn it on with enableCronMonitoring");
    expect(runButton()).toBeNull();
  });

  it("keeps the run list visible inside Suspense while a background poll is pending", async () => {
    vi.useFakeTimers();
    let resolve!: (value: ScheduleRun[]) => void;
    fetchRunsMock.mockResolvedValueOnce([run({})])
      .mockReturnValueOnce(new Promise<ScheduleRun[]>((done) => { resolve = done; }));
    dispose = render(() => <Suspense fallback={<p data-poll-fallback>Loading app</p>}><ScheduleRuns /></Suspense>, container);
    await vi.advanceTimersByTimeAsync(0);
    const row = container.querySelector(".schedule-run")!;
    expect(row).not.toBeNull();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(fetchRunsMock).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-poll-fallback]")).toBeNull();
    expect(container.querySelector(".schedule-run")).toBe(row);
    resolve([run({}), run({ id: "new", status: "running", finishedAt: undefined })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelectorAll(".schedule-run")).toHaveLength(2);
    expect(container.querySelector(".schedule-run")!.getAttribute("data-status")).toBe("running");
  });

  it("polls new runs into the list, pins running first, and stops polling on disposal", async () => {
    vi.useFakeTimers();
    fetchRunsMock.mockResolvedValueOnce([run({ id: "finished" })])
      .mockResolvedValue([run({ id: "finished" }), run({ id: "new", status: "running", finishedAt: undefined })]);
    dispose = render(() => <ScheduleRuns />, container);
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelectorAll(".schedule-run")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    const rows = container.querySelectorAll(".schedule-run");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.getAttribute("data-status")).toBe("running");
    expect(rows[0]!.querySelector(".schedule-run-status")!.textContent).toBe("Running");
    dispose();
    dispose = undefined;
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fetchRunsMock).toHaveBeenCalledTimes(2);
  });

  it("keeps runs visible through poll failures and does not overlap pending polls", async () => {
    vi.useFakeTimers();
    let reject!: (cause: Error) => void;
    fetchRunsMock.mockResolvedValueOnce([run({})])
      .mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }))
      .mockResolvedValueOnce([run({}), run({ id: "new" })]);
    dispose = render(() => <ScheduleRuns />, container);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(fetchRunsMock).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll(".schedule-run")).toHaveLength(1);
    reject(new Error("Loading run history timed out. Try again."));
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelectorAll(".schedule-run")).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("Couldn’t refresh the runs. These may be out of date.");
    expect(container.querySelector('[role="alert"] button')?.textContent).toBe("Try again");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelectorAll(".schedule-run")).toHaveLength(2);
  });

  it("loads per-job history, orders running first then newest, and displays outcomes", async () => {
    fetchRunsMock.mockResolvedValue([
      run({ id: "old", runKind: "silent_tick", gateOutput: "No updates", exitCode: 0 }),
      run({ id: "interrupted", startedAt: "2026-10-05T10:00:00Z", finishedAt: "2026-10-05T10:00:02Z", status: "interrupted", error: "Gateway restarted" }),
      run({ id: "running", startedAt: "2026-10-05T07:00:00Z", finishedAt: undefined, status: "running" }),
      run({ id: "failed", startedAt: "2026-10-05T09:00:00Z", finishedAt: "2026-10-05T09:00:03Z", status: "error", runKind: "script_only", exitCode: 1, gateOutput: "<script>unsafe</script>", error: "\nScript failed\nFull error details" }),
    ]);
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(fetchRunsMock).toHaveBeenCalledWith("scribe", "once-job", undefined);
    const rows = container.querySelectorAll(".schedule-run");
    expect(Array.from(rows, (row) => row.getAttribute("data-status"))).toEqual(["running", "interrupted", "error", "ok"]);
    expect(rows[0]!.textContent).not.toContain("(ongoing)");
    expect(rows[1]!.textContent).not.toContain("Gateway restarted");
    expect(rows[2]!.textContent).toContain("Script failed");
    expect(rows[2]!.textContent).not.toContain("Full error details");
    expect(rows[2]!.textContent).not.toContain("unsafe");
    expect(rows[3]!.textContent).toContain("1m 5s");
    expect(rows[3]!.textContent).toContain("Skipped: nothing new");
    expect(rows[3]!.textContent).not.toContain("No updates");
    expect(rows[3]!.querySelector("time")!.dateTime).toBe("2026-10-05T08:00:00Z");
    expect(rows[0]!.getAttribute("href")).toBe("/agents/scribe/schedules/once-job/runs/running");
    expect(container.textContent).toContain("All 4 runs.");
  });

  it.each([undefined, false])("does not fetch history when monitoring is %s", async (enabled) => {
    setCapabilitiesForTests({ extensions: { scheduler: true }, enableCronMonitoring: enabled });
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(fetchRunsMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Run history is off");
    expect(container.textContent).toContain("You can turn it on");
  });

  it("does not fetch history when the scheduler is disabled", async () => {
    setCapabilitiesForTests({ enableCronMonitoring: true, extensions: {} });
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(fetchRunsMock).not.toHaveBeenCalled();
    expect(container.querySelector("h2")?.textContent).toBe("Run history is unavailable.");
    expect(runButton()).toBeNull();
  });

  it("shows loading without an empty result while a request is pending", async () => {
    let resolve!: (runs: ScheduleRun[]) => void;
    fetchRunsMock.mockReturnValue(new Promise<ScheduleRun[]>((done) => { resolve = done; }));
    dispose = render(() => <ScheduleRuns />, container);
    expect(container.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Loading run history");
    expect(container.textContent).not.toContain("No runs yet");
    resolve([]);
    await settle();
    expect(container.textContent).toContain("No runs yet");
  });

  it("recovers from a failed request using Try again", async () => {
    fetchRunsMock.mockRejectedValueOnce(new Error("Loading run history timed out. Try again."));
    dispose = render(() => <ScheduleRuns />, container);
    await settle();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("timed out");
    const retry = container.querySelector("button")!;
    expect(retry.textContent).toBe("Try again");
    expect(retry.disabled).toBe(false);
    fetchRunsMock.mockResolvedValue([run({})]);
    retry.click();
    await settle();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelectorAll(".schedule-run")).toHaveLength(1);
  });

  it("refreshes a running outcome on the next poll", async () => {
    vi.useFakeTimers();
    fetchRunsMock.mockResolvedValueOnce([run({ status: "running", finishedAt: undefined })]);
    dispose = render(() => <ScheduleRuns />, container);
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector('.schedule-run[data-status="running"]')).not.toBeNull();
    fetchRunsMock.mockResolvedValue([run({ status: "ok" })]);
    expect(container.textContent).not.toContain("Refresh");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(container.querySelector('.schedule-run[data-status="ok"]')).not.toBeNull();
    expect(fetchRunsMock).toHaveBeenCalledTimes(2);
  });
});
