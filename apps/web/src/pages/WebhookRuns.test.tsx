// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { createSignal, splitProps, type JSX } from "solid-js";
import type { WebhookCall } from "@mage/shared/types";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";

vi.hoisted(() => { process.env.TZ = "UTC"; });
const { fetchCallsMock, fetchAgentsMock, route } = vi.hoisted(() => ({
  fetchCallsMock: vi.fn(),
  fetchAgentsMock: vi.fn(),
  route: {
    agentId: undefined as (() => string) | undefined,
    name: undefined as (() => string) | undefined,
  },
}));
vi.mock("../api/webhooks", () => ({ fetchWebhookCalls: fetchCallsMock }));
vi.mock("../api/agents", () => ({ fetchAgents: fetchAgentsMock }));
vi.mock("@solidjs/router", () => ({
  A: (props: JSX.AnchorHTMLAttributes<HTMLAnchorElement>) => {
    const [local, rest] = splitProps(props, ["children"]);
    return <a {...rest}>{local.children}</a>;
  },
  useParams: () => ({
    get agentId() { return route.agentId?.() ?? "pif"; },
    get name() { return route.name?.() ?? "revolut-statement"; },
  }),
}));

import { PageToolbarSlot } from "../components/PageToolbar";
import { WebhookRuns } from "./WebhookRuns";

let container: HTMLElement;
let dispose: (() => void) | undefined;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const call = (patch: Partial<WebhookCall> = {}): WebhookCall => ({
  id: "call-1",
  at: "2026-11-30T11:14:00.000Z",
  outcome: "done",
  finishedAt: "2026-11-30T11:14:46.000Z",
  run: "webhook:revolut-statement:call-1",
  ...patch,
});

const rows = () => Array.from(container.querySelectorAll<HTMLElement>('[role="listitem"]'));

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  setCapabilitiesForTests({ extensions: {} });
  route.agentId = undefined;
  route.name = undefined;
  fetchCallsMock.mockReset().mockResolvedValue([]);
  fetchAgentsMock.mockReset().mockResolvedValue([{ id: "pif", name: "Pif" }]);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  resetCapabilitiesForTests();
  vi.useRealTimers();
});

describe("WebhookRuns", () => {
  it("links Back to webhooks to the Webhooks panel", async () => {
    dispose = render(() => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><WebhookRuns /></>}</PageToolbarSlot>, container);
    await settle();
    expect(container.querySelector('a[aria-label="Back to webhooks"]')?.getAttribute("href")).toBe("/chat/pif?panel=webhooks");
  });

  it("shows the webhook name, lead line and crumbs, with no Run now action", async () => {
    fetchCallsMock.mockResolvedValue([call()]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(container.querySelector("h1")?.textContent).toBe("revolut-statement");
    expect(container.textContent).toContain("Webhook · each call starts a run of Pif");
    const nav = container.querySelector('nav[aria-label="Breadcrumb"]')!;
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((link) => link.textContent)).toEqual(["Pif", "Webhooks"]);
    expect(links[0]!.getAttribute("href")).toBe("/chat/pif");
    expect(links[1]!.getAttribute("href")).toBe("/chat/pif?panel=webhooks");
    expect(container.querySelector('button[aria-label="Run now"]')).toBeNull();
  });

  it.each([
    ["done", "Done"],
    ["failed", "Failed"],
    ["stopped", "Stopped"],
    ["skipped", "Skipped"],
    ["refused", "Refused"],
    ["running", "Running"],
    [undefined, "Unknown"],
  ] as const)("labels outcome %s as %s", async (outcome, word) => {
    fetchCallsMock.mockResolvedValue([call({ outcome, finishedAt: outcome === "running" ? undefined : call().finishedAt })]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    const row = rows()[0]!;
    expect(row.querySelector(".schedule-run-status")?.textContent).toBe(word);
    expect(row.getAttribute("aria-label")).toMatch(new RegExp(`^${word} call to revolut-statement, `));
  });

  it("shows the check-script and duplicate copy for skipped calls and each refusal reason", async () => {
    const expected: Array<[Partial<WebhookCall>, string | undefined]> = [
      [{ outcome: "skipped", reason: "duplicate" }, "Same call already received"],
      [{ outcome: "skipped", reason: undefined }, "The check script didn’t wake Pif"],
      [{ outcome: "refused", reason: "bad_signature" }, "The signature didn’t match"],
      [{ outcome: "refused", reason: "too_large" }, "Over the size limit"],
      [{ outcome: "refused", reason: "owner_missing" }, "The webhook has no owner"],
      [{ outcome: "refused", reason: "owner_needs_multi_user" }, "Mine needs multi-user mode"],
      [{ outcome: "refused", reason: undefined }, undefined],
    ];
    fetchCallsMock.mockResolvedValue(expected.map(([patch], index) => call({
      id: `call-${index}`, finishedAt: undefined, run: undefined, ...patch,
    })));
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(rows().map((row) => row.querySelector(".schedule-run-text")?.textContent)).toEqual(
      expected.map(([, text]) => text),
    );
  });

  it("links calls with a run key and leaves key-less calls alone", async () => {
    fetchCallsMock.mockResolvedValue([
      call({ id: "linked", run: "webhook:revolut-statement:linked" }),
      call({ id: "skipped", outcome: "skipped", reason: "duplicate", finishedAt: undefined, run: undefined }),
      call({ id: "refused", outcome: "refused", reason: "bad_signature", finishedAt: undefined, run: undefined }),
      call({ id: "legacy", outcome: "done", run: undefined }),
      call({ id: "unknown", outcome: undefined, run: "webhook:revolut-statement:unknown" }),
    ]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    const list = container.querySelector('[role="list"]')!;
    expect(container.querySelectorAll('[role="list"]')).toHaveLength(1);
    expect(list.querySelectorAll('[role="listitem"]')).toHaveLength(5);
    const [linked, skipped, refused, legacy, unknown] = rows();
    for (const row of [linked!, unknown!]) {
      expect(row.tagName).toBe("A");
      expect(row.querySelector("svg.lucide-chevron-right")).not.toBeNull();
    }
    expect(linked!.getAttribute("href")).toBe("/chat/pif?run=webhook%3Arevolut-statement%3Alinked");
    expect(unknown!.getAttribute("href")).toBe("/chat/pif?run=webhook%3Arevolut-statement%3Aunknown");
    for (const row of [skipped!, refused!, legacy!]) {
      expect(row.tagName).toBe("DIV");
      expect(row.getAttribute("href")).toBeNull();
      expect(row.querySelector("svg.lucide-chevron-right")).toBeNull();
    }
    expect(linked!.querySelector("time")?.getAttribute("datetime")).toBe("2026-11-30T11:14:00.000Z");
    expect(linked!.querySelector("time")?.textContent).toBe("Mon 30 Nov, 11:14 AM");
    expect(linked!.getAttribute("aria-label")).toBe("Done call to revolut-statement, Mon 30 Nov, 11:14 AM");
    expect(container.querySelector(".schedule-run-columns")?.textContent).toBe("StartedResultTime");
  });

  it("shows the duration for timed calls and time so far for a running call", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-30T11:14:12.000Z") });
    fetchCallsMock.mockResolvedValue([
      call({ id: "done", finishedAt: "2026-11-30T11:14:46.000Z" }),
      call({ id: "slow", outcome: "failed", finishedAt: "2026-11-30T11:15:04.000Z" }),
      call({ id: "stopped", outcome: "stopped", finishedAt: "2026-11-30T11:14:12.000Z" }),
      call({ id: "running", outcome: "running", finishedAt: undefined }),
      call({ id: "skipped", outcome: "skipped", reason: "duplicate", finishedAt: "2026-11-30T11:14:01.000Z" }),
      call({ id: "refused", outcome: "refused", reason: "too_large", finishedAt: "2026-11-30T11:14:01.000Z" }),
      call({ id: "unknown", outcome: undefined, finishedAt: "2026-11-30T11:14:01.000Z" }),
      call({ id: "no-finish", outcome: "done", finishedAt: undefined }),
    ]);
    dispose = render(() => <WebhookRuns />, container);
    await vi.advanceTimersByTimeAsync(0);
    expect(rows().map((row) => row.querySelector(".schedule-run-duration")?.textContent)).toEqual([
      "46s", "1m 4s", "12s", "12s", "", "", "", "",
    ]);
    expect(rows()[3]!.querySelector(".schedule-run-status i")).not.toBeNull();
  });

  it("shows the note with the right singular", async () => {
    fetchCallsMock.mockResolvedValue([call(), call({ id: "two" }), call({ id: "three" }), call({ id: "four" }), call({ id: "five" })]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(container.querySelector(".schedule-run-count")?.textContent).toBe(
      "All 5 calls. Skipped and refused calls didn’t start a run.",
    );
    dispose();
    dispose = undefined;
    fetchCallsMock.mockResolvedValue([call()]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(container.querySelector(".schedule-run-count")?.textContent).toBe(
      "All 1 call. Skipped and refused calls didn’t start a run.",
    );
  });

  it("shows loading skeletons, then the empty state with no button", async () => {
    let resolve!: (calls: WebhookCall[]) => void;
    fetchCallsMock.mockReturnValue(new Promise<WebhookCall[]>((done) => { resolve = done; }));
    dispose = render(() => <WebhookRuns />, container);
    expect(container.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Loading run history");
    expect(container.querySelectorAll(".ui-skeleton-row")).toHaveLength(4);
    expect(container.textContent).not.toContain("No runs yet");
    resolve([]);
    await settle();
    expect(container.querySelector("h2")?.textContent).toBe("No runs yet");
    expect(container.textContent).toContain("Each call to this webhook’s URL shows up here, including refused ones.");
    expect(container.querySelector(".ui-empty-state button")).toBeNull();
  });

  it("keeps rows visible on a refresh failure and retries", async () => {
    vi.useFakeTimers();
    fetchCallsMock.mockResolvedValueOnce([call({ id: "old" })])
      .mockRejectedValueOnce(new Error("Failed to load webhook calls. Try again."))
      .mockResolvedValueOnce([call({ id: "old" }), call({ id: "new", run: "webhook:revolut-statement:new" })]);
    dispose = render(() => <WebhookRuns />, container);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(rows()).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t refresh the runs. These may be out of date.");
    const retry = container.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry.textContent).toBe("Try again");
    retry.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(rows()).toHaveLength(2);
  });

  it.each([
    "Webhook not found",
    "Only the owner can change this webhook",
    "Only agent managers can change team webhooks",
    "Loading webhook calls timed out. Try again.",
  ])("shows the first load error message as is: %s", async (message) => {
    fetchCallsMock.mockRejectedValueOnce(new Error(message));
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(message);
    expect(rows()).toHaveLength(0);
    const retry = container.querySelector<HTMLButtonElement>('[role="alert"] button')!;
    expect(retry.textContent).toBe("Try again");
    fetchCallsMock.mockResolvedValue([call()]);
    retry.click();
    await settle();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(rows()).toHaveLength(1);
  });

  it("resolves a linked agent's gateway and passes it to fetchWebhookCalls", async () => {
    route.agentId = () => "pif@mac-studio";
    fetchAgentsMock.mockResolvedValue([{ id: "pif@mac-studio", name: "Pif", gateway: "mac-studio" }]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(fetchCallsMock).toHaveBeenCalledWith("pif@mac-studio", "revolut-statement", "mac-studio");
    expect(container.querySelector("h1")?.textContent).toBe("revolut-statement");
    expect(container.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href")).toBe("/chat/pif%40mac-studio");
  });

  it("links the Webhooks breadcrumb of a linked agent to its Webhooks panel", async () => {
    route.agentId = () => "pom@ams";
    fetchAgentsMock.mockResolvedValue([{ id: "pom@ams", name: "Pom", gateway: "ams" }]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    const links = Array.from(container.querySelectorAll('nav[aria-label="Breadcrumb"] a'));
    expect(links.find((link) => link.textContent === "Webhooks")?.getAttribute("href")).toBe("/chat/pom%40ams?panel=webhooks");
  });

  it("shows the agent-unavailable notice with Retry when a linked gateway has no such agent", async () => {
    route.agentId = () => "pif@missing";
    fetchAgentsMock.mockResolvedValue([]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(fetchCallsMock).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "This agent is unavailable. Check that its gateway is online.",
    );
    expect(container.querySelector('[role="alert"] button')?.textContent).toBe("Retry");
  });

  it("drops a late answer for a previous webhook", async () => {
    const [name, setName] = createSignal("first");
    route.name = name;
    let resolveFirst!: (calls: WebhookCall[]) => void;
    fetchCallsMock.mockImplementationOnce(() => new Promise<WebhookCall[]>((resolve) => { resolveFirst = resolve; }));
    fetchCallsMock.mockResolvedValueOnce([call({ id: "second", run: "webhook:second:call" })]);
    dispose = render(() => <WebhookRuns />, container);
    await settle();
    expect(fetchCallsMock).toHaveBeenCalledTimes(1);
    setName("second");
    await settle();
    expect(fetchCallsMock).toHaveBeenCalledWith("pif", "second", undefined);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.getAttribute("href")).toBe("/chat/pif?run=webhook%3Asecond%3Acall");
    resolveFirst([call({ id: "first", run: "webhook:first:call" })]);
    await settle();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.getAttribute("href")).toBe("/chat/pif?run=webhook%3Asecond%3Acall");
  });
});
