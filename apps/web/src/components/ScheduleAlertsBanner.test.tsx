// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { createSignal, type JSX } from "solid-js";
import { ScheduleAlertsBanner } from "./ScheduleAlertsBanner";
import { refreshScheduleAlerts, useScheduleAlerts } from "../lib/schedule-alerts";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";

vi.mock("@solidjs/router", () => ({
  A: (props: { href: string; children?: JSX.Element; class?: string }) => <a href={props.href} class={props.class}>{props.children}</a>,
}));

const alert = (agentId = "scribe", jobId = "digest") => ({
  agentId, jobId, jobName: "Morning digest", mode: "owner",
  pausedReason: { kind: "credentials", integration: "Acme Mail", connectPath: "/agents/scribe/extensions/acme-mail", at: "2026-11-07T12:00:00Z" },
});

let container: HTMLElement;
let dispose: (() => void) | undefined;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(async () => {
  dispose?.();
  container.remove();
  fetchMock.mockResolvedValue(new Response("[]"));
  await refreshScheduleAlerts();
  resetCapabilitiesForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ScheduleAlertsBanner", () => {
  it("shows only this agent's paused jobs with the reconnect card", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify([alert(), { ...alert("other"), jobName: "Other digest" }])));
    await refreshScheduleAlerts();
    dispose = render(() => <ScheduleAlertsBanner agentId="scribe" />, container);
    expect(container.textContent).toContain("Morning digest is paused. Once Acme Mail is reconnected, this job runs again by itself.");
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).not.toContain("Other digest");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/agents/scribe/extensions/acme-mail");
  });

  it("reads the alerts again every 30 s while it has one, and stops when they are gone", async () => {
    vi.useFakeTimers();
    setCapabilitiesForTests({ extensions: { scheduler: true } });
    const Harness = () => {
      useScheduleAlerts(() => true, () => "scribe");
      return <ScheduleAlertsBanner agentId="scribe" />;
    };
    fetchMock.mockImplementation(async (url) => new Response(String(url).endsWith("/api/schedule-alerts") ? JSON.stringify([alert()]) : "{}"));
    dispose = render(Harness, container);
    await vi.advanceTimersByTimeAsync(0);
    const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/schedule-alerts")).length;
    const first = reads();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(reads()).toBe(first);
    fetchMock.mockImplementation(async (url) => new Response(String(url).endsWith("/api/schedule-alerts") ? "[]" : "{}"));
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toBe(first + 1);
    expect(container.querySelector('[aria-label="Paused scheduled jobs"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(reads()).toBe(first + 1);
  });

  it("falls back to the Connections panel when the connect path is missing or cannot be qualified", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([
      { ...alert(), pausedReason: { ...alert().pausedReason, connectPath: undefined } },
    ])));
    await refreshScheduleAlerts();
    dispose = render(() => <ScheduleAlertsBanner agentId="scribe" />, container);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/chat/scribe?panel=extensions&tab=connections");
    dispose?.();
    container.innerHTML = "";
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([
      { ...alert("assistant@east"), pausedReason: { ...alert().pausedReason, connectPath: "/agents/other/extensions/acme-mail" } },
    ])));
    await refreshScheduleAlerts("east");
    dispose = render(() => <ScheduleAlertsBanner agentId="assistant@east" gateway="east" />, container);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/chat/assistant%40east?panel=extensions&tab=connections");
  });

  it("caps the banner at three jobs and links remaining jobs to Jobs", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([
      alert("scribe", "one"), alert("scribe", "two"), alert("scribe", "three"), alert("scribe", "four"), alert("scribe", "five"),
    ])));
    await refreshScheduleAlerts();
    dispose = render(() => <ScheduleAlertsBanner agentId="scribe" schedulesAgentId="pool-scribe" />, container);
    expect(container.querySelectorAll(".schedule-alert-row")).toHaveLength(3);
    const more = Array.from(container.querySelectorAll("a")).find((link) => link.textContent === "+2 more, open Jobs");
    expect(more?.getAttribute("href")).toBe("/chat/pool-scribe?panel=jobs");
  });

  it("refreshes after sign-in, focus, OAuth return, and chat navigation", async () => {
    setCapabilitiesForTests({ extensions: { scheduler: true }, multiUser: true, user: { id: "owner", role: "user", name: "Owner" } });
    const [chat, setChat] = createSignal<string | null>("scribe");
    const Harness = () => {
      useScheduleAlerts(() => true, chat);
      return <ScheduleAlertsBanner agentId="scribe" />;
    };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([alert()])));
    dispose = render(Harness, container);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toContain("Morning digest is paused");
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([{ ...alert(), jobName: "Focused digest" }])));
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toContain("Focused digest is paused");
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([{ ...alert(), jobName: "Reconnected digest" }])));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "mage-oauth" } }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.textContent).toContain("Reconnected digest is paused");
    fetchMock.mockResolvedValueOnce(new Response("[]"));
    setChat(null);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.querySelector('[aria-label="Paused scheduled jobs"]')).toBeNull();
  });

  it("bounds a hung refresh, retains the alert, and permits another refresh", async () => {
    vi.useFakeTimers();
    setCapabilitiesForTests({ extensions: { scheduler: true } });
    const Harness = () => {
      useScheduleAlerts(() => true, () => "scribe");
      return <ScheduleAlertsBanner agentId="scribe" />;
    };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([alert()])));
    dispose = render(Harness, container);
    await vi.advanceTimersByTimeAsync(0);
    let cancelled = false;
    fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        cancelled = true;
        reject(new DOMException("Aborted", "AbortError"));
      });
    }));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(cancelled).toBe(true);
    expect(container.textContent).toContain("Morning digest is paused");
    fetchMock.mockResolvedValueOnce(new Response("[]"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector('[aria-label="Paused scheduled jobs"]')).toBeNull();
  });

  it("never restores the previous user's alerts from a late response", async () => {
    setCapabilitiesForTests({ extensions: { scheduler: true }, multiUser: true, user: { id: "first", role: "user", name: "First" } });
    const Harness = () => {
      useScheduleAlerts(() => true, () => "scribe");
      return <ScheduleAlertsBanner agentId="scribe" />;
    };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([alert()])));
    dispose = render(Harness, container);
    await new Promise((resolve) => setTimeout(resolve, 0));
    let finishOld!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    window.dispatchEvent(new Event("focus"));
    fetchMock.mockResolvedValueOnce(new Response("[]"));
    setCapabilitiesForTests({ extensions: { scheduler: true }, multiUser: true, user: { id: "second", role: "user", name: "Second" } });
    expect(container.querySelector('[aria-label="Paused scheduled jobs"]')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    finishOld(new Response(JSON.stringify([alert()])));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.querySelector('[aria-label="Paused scheduled jobs"]')).toBeNull();
  });

  it("clears alerts when the session loses access", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify([alert()])));
    await refreshScheduleAlerts();
    dispose = render(() => <ScheduleAlertsBanner agentId="scribe" />, container);
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 401 }));
    await refreshScheduleAlerts();
    expect(container.querySelector('[aria-label="Paused scheduled jobs"]')).toBeNull();
  });
});
