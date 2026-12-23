// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JSX } from "solid-js";
import { render } from "solid-js/web";
import { getByRole, getByTestId, getByTitle, queryAllByText, queryAllByTitle, queryByRole, queryByTitle, within } from "@testing-library/dom";
import type { Agent } from "../api/types";

// ── Mocks ─────────────────────────────────────────────────────────────────────

const {
  fetchAgentsMock,
  subscribeToRealtimeMock,
  fetchMainAgentPreferenceMock,
  saveMainAgentPreferenceMock,
  navigateMock,
  fetchCreationGatewaysMock,
  isDesktopWindowMock,
} = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  fetchCreationGatewaysMock: vi.fn(),
  isDesktopWindowMock: vi.fn(() => false),
  fetchMainAgentPreferenceMock: vi.fn(),
  saveMainAgentPreferenceMock: vi.fn(),
  fetchAgentsMock: vi.fn(),
  subscribeToRealtimeMock: vi.fn(() => () => undefined),
}));

vi.mock("../api", () => ({
  fetchAgents: fetchAgentsMock,
}));

vi.mock("../api/main-agent", () => ({
  fetchMainAgentPreference: fetchMainAgentPreferenceMock,
  saveMainAgentPreference: saveMainAgentPreferenceMock,
}));

vi.mock("../api/agent-management", () => ({ fetchCreationGateways: fetchCreationGatewaysMock }));
vi.mock("../lib/desktop-window", () => ({ isDesktopWindow: isDesktopWindowMock }));
vi.mock("../api/realtime-client", () => ({ subscribeToRealtime: subscribeToRealtimeMock }));

vi.mock("@solidjs/router", () => ({
  A: (props: {
    href: string;
    class?: string;
    "aria-label"?: string;
    children: JSX.Element;
    onClick?: (e: MouseEvent) => void;
  }) => <a href={props.href} class={props.class} aria-label={props["aria-label"]} onClick={props.onClick}>{props.children}</a>,
  useNavigate: () => navigateMock,
}));

import { AgentCatalog } from "./AgentCatalog";
import { ToastHost } from "../lib/toast";
import { defaultAvatarSources, defaultAvatarUrl } from "../lib/default-avatar.fixture";
import { refreshScheduleAlerts } from "../lib/schedule-alerts";
import {
  resetCapabilitiesForTests,
  setCapabilitiesForTests,
} from "../lib/capabilities";

// ── Helpers ───────────────────────────────────────────────────────────────────

function agent(id: string): Agent {
  return { id, name: id } as Agent;
}

let container: HTMLElement;
let dispose: () => void;

async function mountCatalog() {
  dispose = render(() => <AgentCatalog />, container);
  // Let the createResource promises resolve + render.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  fetchAgentsMock.mockReset();
  subscribeToRealtimeMock.mockReset();
  subscribeToRealtimeMock.mockReturnValue(() => undefined);
  setCapabilitiesForTests({ multiUser: true });
  fetchCreationGatewaysMock.mockReset();
  fetchCreationGatewaysMock.mockResolvedValue([]);
  isDesktopWindowMock.mockReset();
  isDesktopWindowMock.mockReturnValue(false);
  fetchMainAgentPreferenceMock.mockReset();
  fetchMainAgentPreferenceMock.mockResolvedValue({ mainAgentId: null, accessible: false, pickerDismissedAt: null });
  saveMainAgentPreferenceMock.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  dispose?.();
  container.remove();
  resetCapabilitiesForTests();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

const rowsOf = (root: HTMLElement) => within(root).getAllByRole("listitem");

describe("AgentCatalog rows", () => {
  it("labels CLI agents with either avatar and leaves Pi and older linked agents unlabeled", async () => {
    fetchAgentsMock.mockResolvedValue([
      { id: "coder", name: "Coder", avatar: "🌱", sdk: "example", runtimeName: "Example CLI" },
      { id: "helper", name: "Helper", sdk: "tooling", runtimeName: "Tooling CLI" },
      { id: "built-in", name: "Built-in", sdk: "pi", runtimeName: "Pi Agent" },
      { id: "linked", name: "Linked", sdk: "example", gateway: "orchard" },
    ]);
    await mountCatalog();

    expect(getByTitle(container, "Runs on Example CLI").textContent).toBe("Example CLI");
    expect(getByTitle(container, "Runs on Tooling CLI").textContent).toBe("Tooling CLI");
    expect(queryByTitle(container, "Runs on Pi Agent")).toBeNull();
    expect(queryAllByTitle(container, /^Runs on (?!.*\(linked gateway\)$)/)).toHaveLength(2);
  });

  it("shows the role on an agent card and falls back to description for older agents", async () => {
    fetchAgentsMock.mockResolvedValue([
      { id: "harbor", name: "Harbor", description: "Plans dock arrivals.", role: "Dock Coordinator" },
      { id: "orchard", name: "Orchard", description: "Tracks growing conditions." },
    ]);
    await mountCatalog();

    expect(queryAllByText(container, "Harbor")).toHaveLength(1);
    expect(queryAllByText(container, "Dock Coordinator")).toHaveLength(1);
    expect(queryAllByText(container, "Tracks growing conditions.")).toHaveLength(1);
    expect(queryAllByText(container, "Plans dock arrivals.")).toHaveLength(0);
  });

  it("marks a remote agent row with its gateway and leaves a local row unmarked", async () => {
    fetchAgentsMock.mockResolvedValue([agent("pom"), { id: "pom@ams", name: "Pom (remote)", gateway: "ams" } as Agent]);
    await mountCatalog();
    const rows = rowsOf(container);
    expect(rows).toHaveLength(2);
    expect(queryAllByText(rows[0]!, "@ams")).toHaveLength(0);
    expect(queryAllByText(rows[1]!, "@ams")).toHaveLength(1);
  });

  it("marks the agent card with a credential alert", async () => {
    fetchAgentsMock.mockResolvedValue([agent("scribe"), agent("helper")]);
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify([{
      agentId: "scribe", jobId: "digest", jobName: "Digest", mode: "owner",
      pausedReason: { kind: "credentials", integration: "Acme Mail", at: "2026-11-07T12:00:00Z" },
    }])));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await refreshScheduleAlerts();
      await mountCatalog();
      const rows = rowsOf(container);
      expect(rows[0]?.querySelector('[aria-label="Jobs paused for credentials"]')).not.toBeNull();
      expect(rows[1]?.querySelector('[aria-label="Jobs paused for credentials"]')).toBeNull();
    } finally {
      fetchMock.mockResolvedValue(new Response("[]"));
      await refreshScheduleAlerts();
      vi.unstubAllGlobals();
    }
  });

  it("shows the default avatar on the card of an agent with no avatar", async () => {
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();
    expect(defaultAvatarSources(container)).toContain(defaultAvatarUrl("scribe"));
  });

  it("rotates to a fresh non-main session key on every click of an agent's row link", async () => {
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();

    const chat = getByRole(container, "link", { name: "Chat with scribe" });
    localStorage.setItem("mage:sessionKey:scribe", "main");

    chat!.click();
    const first = localStorage.getItem("mage:sessionKey:scribe");
    expect(first).not.toBe("main");
    expect(first).toMatch(/^web-/);

    chat!.click();
    expect(localStorage.getItem("mage:sessionKey:scribe")).not.toBe(first);
  });

  it("links each available agent's name to a new chat, with no Chat button and no edit link", async () => {
    setCapabilitiesForTests({ multiUser: true });
    fetchAgentsMock.mockResolvedValue([agent("local")]);
    await mountCatalog();

    expect(fetchAgentsMock).toHaveBeenCalledOnce();

    const chat = getByRole(container, "link", { name: "Chat with local" });
    expect(chat.getAttribute("href")).toBe("/chat/local");
    expect(chat.textContent).toBe("local");
    expect(queryByRole(container, "link", { name: /edit/i })).toBeNull();
    expect(container.querySelector('a[href$="/edit"]')).toBeNull();
    expect(queryAllByText(container, "Chat")).toHaveLength(0);
  });

  it("refreshes visible agents when membership changes in realtime", async () => {
    setCapabilitiesForTests({ multiUser: true });
    fetchAgentsMock.mockResolvedValueOnce([agent("scribe")]).mockResolvedValueOnce([]);
    await mountCatalog();
    expect(container.querySelector('a[href="/chat/scribe"]')).not.toBeNull();
    const calls = subscribeToRealtimeMock.mock.calls as unknown as Array<[
      { onEvent: (event: { type: string; projectId?: string }) => void }
    ]>;
    const options = calls[0]?.[0];
    if (!options) throw new Error("expected realtime subscription");
    options.onEvent({ type: "agent_changed", projectId: "membership" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.querySelector('a[href="/chat/scribe"]')).toBeNull();
  });

  it("closes its realtime subscription when unmounted", async () => {
    const unsubscribe = vi.fn();
    subscribeToRealtimeMock.mockReturnValue(unsubscribe);
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();
    dispose();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

describe("AgentCatalog main agent", () => {
  const byLabel = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const buttonText = (text: string) => Array.from(container.ownerDocument.querySelectorAll("button")).find((b) => b.textContent === text)!;

  async function mountWithMain(mainAgentId: string | null) {
    fetchAgentsMock.mockResolvedValue([agent("alpha"), agent("beta"), agent("gamma")]);
    fetchMainAgentPreferenceMock.mockResolvedValue({ mainAgentId, accessible: !!mainAgentId, pickerDismissedAt: null });
    await mountCatalog();
  }

  it("lists the main agent first and marks its star pressed", async () => {
    await mountWithMain("gamma");
    const names = within(container).getAllByRole("link").map((link) => link.getAttribute("aria-label"));
    expect(names).toEqual(["Chat with gamma", "Chat with alpha", "Chat with beta"]);
    expect(byLabel("gamma is your main agent")?.getAttribute("aria-pressed")).toBe("true");
    expect(byLabel("Make alpha your main agent")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("saves a new main agent only after confirming", async () => {
    await mountWithMain("gamma");
    saveMainAgentPreferenceMock.mockResolvedValue({ mainAgentId: "beta", accessible: true, pickerDismissedAt: null });
    byLabel("Make beta your main agent")!.click();
    expect(document.body.textContent).toContain("Make beta your main agent?");
    expect(saveMainAgentPreferenceMock).not.toHaveBeenCalled();
    buttonText("Make main agent").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saveMainAgentPreferenceMock).toHaveBeenCalledWith({ mainAgentId: "beta" });
    expect(document.body.textContent).not.toContain("Make beta your main agent?");
    expect(byLabel("beta is your main agent")).not.toBeNull();
  });

  it("tells the person with a success toast once the new main agent is saved", async () => {
    const disposeToasts = render(() => <ToastHost />, document.body.appendChild(document.createElement("div")));
    try {
      await mountWithMain("gamma");
      saveMainAgentPreferenceMock.mockResolvedValue({ mainAgentId: "alpha", accessible: true, pickerDismissedAt: null });
      byLabel("Make alpha your main agent")!.click();
      expect(document.body.textContent).not.toContain("alpha is your main agent");
      buttonText("Make main agent").click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(getByTestId(document.body, "toast-success").textContent).toContain("alpha is your main agent");
    } finally {
      disposeToasts();
    }
  });

  it("does not save when the confirmation is cancelled", async () => {
    await mountWithMain("gamma");
    byLabel("Make alpha your main agent")!.click();
    buttonText("Cancel").click();
    expect(saveMainAgentPreferenceMock).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Make alpha your main agent?");
  });

  it("keeps the confirmation open and shows the error when saving fails", async () => {
    await mountWithMain("gamma");
    saveMainAgentPreferenceMock.mockRejectedValue(new Error("Could not save your main agent. Try again."));
    byLabel("Make alpha your main agent")!.click();
    buttonText("Make main agent").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.body.textContent).toContain("Make alpha your main agent?");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not save your main agent");
  });
});

describe("AgentCatalog stars", () => {
  it("gives linked agents no star and keeps stars on local agents", async () => {
    fetchAgentsMock.mockResolvedValue([agent("pom"), { id: "dale@mac", name: "Dale", gateway: "mac" } as Agent]);
    await mountCatalog();

    expect(container.querySelector('button[aria-label="Make pom your main agent"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label*="Dale"]')).toBeNull();
    expect(getByRole(container, "link", { name: "Chat with Dale" })).toBeTruthy();
  });

  it("keeps the main agent's star pressed and not clickable", async () => {
    fetchAgentsMock.mockResolvedValue([agent("alpha"), agent("beta")]);
    fetchMainAgentPreferenceMock.mockResolvedValue({ mainAgentId: "beta", accessible: true, pickerDismissedAt: null });
    await mountCatalog();

    const main = getByRole(container, "button", { name: "beta is your main agent" });
    expect(main.getAttribute("aria-pressed")).toBe("true");
    main.click();
    expect(document.body.textContent).not.toContain("your main agent?");
  });
});

describe("AgentCatalog header", () => {
  const newAgent = () => queryByRole(container, "link", { name: "New agent" }) ?? queryByRole(container, "button", { name: "New agent" });
  const heading = () => getByRole(container, "heading", { level: 1 });

  it("names the page and says what a click does", async () => {
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();
    expect(heading().textContent).toBe("Agents");
    expect(container.textContent).toContain("Pick an agent to start a new chat with it.");
  });

  it("shows New agent once the gateways say this person may create agents", async () => {
    fetchCreationGatewaysMock.mockResolvedValue([{ label: "This computer" }]);
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();
    newAgent()!.click();
    expect(navigateMock).toHaveBeenCalledWith("/agents/new");
  });

  it("shows no New agent when no gateway lets this person create agents", async () => {
    fetchCreationGatewaysMock.mockResolvedValue([]);
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();
    expect(newAgent()).toBeNull();
  });

  it("keeps New agent hidden while the permission check runs, then shows it", async () => {
    let answer!: (gateways: { label: string }[]) => void;
    fetchCreationGatewaysMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();
    expect(newAgent()).toBeNull();
    answer([{ label: "This computer" }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(newAgent()).not.toBeNull();
  });

  it("shows New agent at once in the desktop window without waiting for the check", async () => {
    isDesktopWindowMock.mockReturnValue(true);
    fetchCreationGatewaysMock.mockReturnValue(new Promise(() => undefined));
    fetchAgentsMock.mockResolvedValue([agent("scribe")]);
    await mountCatalog();
    expect(newAgent()).not.toBeNull();
  });

  it("leaves New agent to the empty state when the list is empty", async () => {
    isDesktopWindowMock.mockReturnValue(true);
    setCapabilitiesForTests({ multiUser: true });
    fetchAgentsMock.mockResolvedValue([]);
    await mountCatalog();
    expect(within(container).getAllByRole("button", { name: "New agent" })).toHaveLength(1);
    expect(heading().parentElement?.parentElement?.querySelector("button")).toBeNull();
  });
});

describe("AgentCatalog loading and error", () => {
  it("announces Loading agents and shows no list while the list loads", async () => {
    fetchAgentsMock.mockReturnValue(new Promise(() => undefined));
    await mountCatalog();
    getByRole(container, "status", { name: "Loading agents" });
    expect(queryByRole(container, "list")).toBeNull();
  });

  it("shows a notice with Retry when the list fails, and Retry loads it again", async () => {
    fetchAgentsMock.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([agent("scribe")]);
    await mountCatalog();
    const notice = getByRole(container, "alert");
    expect(notice.textContent).toContain("Couldn’t load your agents.");
    expect(queryByRole(container, "list")).toBeNull();

    within(notice).getByRole("button", { name: "Retry" }).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(fetchAgentsMock).toHaveBeenCalledTimes(2);
    expect(queryByRole(container, "alert")).toBeNull();
    expect(getByRole(container, "link", { name: "Chat with scribe" })).toBeTruthy();
  });
});

describe("AgentCatalog empty list", () => {
  const empty = () => getByRole(container, "heading", { level: 2 });
  const body = () => empty().parentElement!;

  beforeEach(() => fetchAgentsMock.mockResolvedValue([]));

  it("sends a desktop single-user owner to the setup wizard", async () => {
    setCapabilitiesForTests({ multiUser: false, desktopSetup: true });
    await mountCatalog();
    expect(empty().textContent).toBe("Create your first agent");
    expect(body().textContent).toContain("Give it a name and a job. You can chat with it right after.");
    within(body()).getByRole("button", { name: "Create agent" }).click();
    expect(navigateMock).toHaveBeenCalledWith("/setup?step=agent&return=%2Fagents");
  });

  it("offers New agent to someone who can create", async () => {
    fetchCreationGatewaysMock.mockResolvedValue([{ label: "This computer" }]);
    setCapabilitiesForTests({ multiUser: false });
    await mountCatalog();
    expect(empty().textContent).toBe("No agents yet");
    expect(body().textContent).toContain("Create one to start chatting.");
    within(body()).getByRole("button", { name: "New agent" }).click();
    expect(navigateMock).toHaveBeenCalledWith("/agents/new");
  });

  it("tells a team member who cannot create to ask an admin, with no button", async () => {
    setCapabilitiesForTests({ multiUser: true });
    await mountCatalog();
    expect(empty().textContent).toBe("No agents for you yet");
    expect(body().textContent).toContain("An admin can share an agent with you or add it to one of your teams.");
    expect(within(body()).queryByRole("button")).toBeNull();
  });

  it("says only No agents yet to a single-user visitor who cannot create", async () => {
    setCapabilitiesForTests({ multiUser: false });
    await mountCatalog();
    expect(empty().textContent).toBe("No agents yet");
    expect(body().querySelector("p")).toBeNull();
    expect(within(body()).queryByRole("button")).toBeNull();
  });

  it("keeps the skeleton until the permission check answers, so no wrong variant shows", async () => {
    let answer!: (gateways: { label: string }[]) => void;
    fetchCreationGatewaysMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    setCapabilitiesForTests({ multiUser: true });
    await mountCatalog();
    expect(getByRole(container, "status", { name: "Loading agents" })).toBeTruthy();
    expect(queryByRole(container, "heading", { level: 2 })).toBeNull();

    answer([{ label: "This computer" }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(empty().textContent).toBe("No agents yet");
    expect(queryByRole(container, "status")).toBeNull();
  });
});

describe("AgentCatalog order", () => {
  const names = () => within(container).getAllByRole("link").map((link) => link.getAttribute("aria-label"));

  it("does not move a row after it shows, and starts the next visit with the last list", async () => {
    vi.useFakeTimers();
    try {
      const main = Promise.withResolvers<unknown>();
      fetchAgentsMock.mockResolvedValue([agent("alpha"), agent("gamma")]);
      fetchMainAgentPreferenceMock.mockReturnValueOnce(main.promise);
      dispose = render(() => <AgentCatalog />, container);
      await vi.advanceTimersByTimeAsync(0);
      expect(within(container).queryAllByRole("link")).toEqual([]);
      await vi.advanceTimersByTimeAsync(400);
      expect(names()).toEqual(["Chat with alpha", "Chat with gamma"]);
      main.resolve({ mainAgentId: "gamma", accessible: true, pickerDismissedAt: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(container.querySelector('[aria-label="gamma is your main agent"]')).not.toBeNull();
      expect(names()).toEqual(["Chat with alpha", "Chat with gamma"]);

      dispose();
      fetchAgentsMock.mockReturnValue(new Promise(() => {}));
      fetchMainAgentPreferenceMock.mockReturnValue(new Promise(() => {}));
      dispose = render(() => <AgentCatalog />, container);
      expect(names()).toEqual(["Chat with gamma", "Chat with alpha"]);
    } finally { vi.useRealTimers(); }
  });
});
