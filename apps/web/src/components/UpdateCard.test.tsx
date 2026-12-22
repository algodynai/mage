// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route } from "@solidjs/router";
import { UpdateCard } from "./UpdateCard";
import { SidebarAccountMenu } from "./SidebarAccountMenu";
import {
  collectUnsentDrafts,
  hasRestoredDraft,
  registerDraftSource,
  resetDesktopUpdateForTests,
  seedRestoredDrafts,
  setNavRailMounted,
  takeRestoredDraft,
  type DesktopUpdateBridge,
  type UpdateState,
} from "../lib/desktop-update";

function createFakeBridge(initial: UpdateState | null) {
  let current = initial;
  const listeners = new Set<(state: UpdateState | null) => void>();
  let collector: (() => unknown) | undefined;
  const push = (next: UpdateState | null) => {
    current = next;
    for (const listener of listeners) listener(next);
  };
  const bridge: DesktopUpdateBridge = {
    getState: vi.fn(async () => current),
    subscribe: vi.fn((listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }),
    check: vi.fn(async () => current),
    update: vi.fn(async () => current),
    cancel: vi.fn(async () => current),
    later: vi.fn(async () => current),
    openCard: vi.fn(async () => current),
    restartNow: vi.fn(async () => current),
    moveToApplications: vi.fn(async () => current),
    close: vi.fn(async () => current),
    openReleaseNotes: vi.fn(async () => null),
    takeDrafts: vi.fn(async () => ({})),
    onCaptureRequest: vi.fn((cb) => {
      collector = cb;
      return () => { collector = undefined; };
    }),
  };
  return { bridge, push, capture: () => collector?.() };
}

vi.mock("../api", () => ({
  fetchAgents: vi.fn(async () => [
    { id: "pif", name: "Pif" },
    { id: "lode", name: "Lode" },
    { id: "cloud", name: "Cloud" },
  ]),
}));

describe("UpdateCard and SidebarAccountMenu update UI", () => {
  let container: HTMLDivElement;
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    resetDesktopUpdateForTests();
    delete window.mageDesktopUpdate;
    container = document.createElement("div");
    document.body.append(container);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    container.remove();
    resetDesktopUpdateForTests();
    delete window.mageDesktopUpdate;
  });

  it("renders nothing in a browser without a bridge", () => {
    setNavRailMounted(true);
    dispose = render(() => (
      <MemoryRouter>
        <Route path="/" component={() => (
          <>
            <SidebarAccountMenu avatar={<span />} name="Ada" />
            <UpdateCard />
          </>
        )} />
      </MemoryRouter>
    ), container);
    expect(queryByRole(container, "status")).toBeNull();
    expect(queryByRole(container, "alert")).toBeNull();
    const gear = getByRole(container, "button", { name: "Settings" });
    expect(gear.querySelector(".account-update-dot")).toBeNull();
    fireEvent.click(gear);
    expect(container.textContent).not.toContain("Check for updates");
  });

  it("renders every card state with exact copy, roles, and no focus steal", async () => {
    const fake = createFakeBridge({
      current: "0.31.1",
      version: "0.31.2",
      phase: "available",
      card: true,
    });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    const focusInput = document.createElement("input");
    document.body.append(focusInput);
    focusInput.focus();

    dispose = render(() => <UpdateCard />, container);

    await vi.waitFor(() => expect(getByRole(container, "status").textContent).toContain("Mage 0.31.2 is available"));
    expect(getByRole(container, "status").textContent).toContain("You have 0.31.1. Mage restarts to finish the update.");
    expect(getByRole(container, "status").textContent).toContain("What's new");
    expect(getByRole(container, "button", { name: "Update and restart" })).toBeTruthy();
    expect(getByRole(container, "button", { name: "Later" })).toBeTruthy();
    expect(document.activeElement).toBe(focusInput);

    // Downloading
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "downloading", card: true, progress: { done: 97_000_000, total: 231_000_000 } });
    expect(getByRole(container, "status").textContent).toContain("Downloading Mage 0.31.2");
    expect(getByRole(container, "status").textContent).toContain("97 of 231 MB. Keep working, Mage restarts when it's ready.");
    expect(getByRole(container, "button", { name: "Cancel" })).toBeTruthy();

    // Verifying (checking)
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "verifying", card: true });
    expect(getByRole(container, "status").textContent).toContain("Checking the download…");
    expect(getByRole(container, "status").textContent).toContain("Mage restarts next.");
    expect(container.querySelectorAll("button")).toHaveLength(0);

    // Waiting (1 agent, resumable)
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "waiting", card: true, waitingFor: { agentIds: ["pif"], losesReply: false } });
    await vi.waitFor(() => expect(getByRole(container, "status").textContent).toContain("Mage restarts when Pif finishes"));
    expect(getByRole(container, "status").textContent).toContain("If you restart now, Pif drops its current step, then carries on.");

    // Waiting (1 agent, loses reply)
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "waiting", card: true, waitingFor: { agentIds: ["pif"], losesReply: true } });
    expect(getByRole(container, "status").textContent).toContain("If you restart now, Pif's current reply is lost.");

    // Waiting (multiple agents)
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "waiting", card: true, waitingFor: { agentIds: ["pif", "lode", "cloud"], losesReply: true } });
    expect(getByRole(container, "status").textContent).toContain("Mage restarts when 3 agents finish");
    expect(getByRole(container, "status").textContent).toContain("If you restart now, their current replies are lost.");

    // Waiting (no agentId)
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "waiting", card: true, waitingFor: { agentIds: [], losesReply: true } });
    expect(getByRole(container, "status").textContent).toContain("Mage restarts when running work finishes");
    expect(getByRole(container, "status").textContent).toContain("If you restart now, that work stops.");

    // Updated
    fake.push({ current: "0.31.2", version: "0.31.2", phase: "updated", card: true });
    expect(getByRole(container, "status").textContent).toContain("Mage is now 0.31.2");
    expect(getByRole(container, "button", { name: "Close" })).toBeTruthy();

    // Failures use role="alert"
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "downloadFailed", card: true });
    expect(getByRole(container, "alert").textContent).toContain("The download stopped");
    expect(getByRole(container, "button", { name: "Try again" })).toBeTruthy();

    fake.push({ current: "0.31.1", version: "0.31.2", phase: "damaged", card: true });
    expect(getByRole(container, "alert").textContent).toContain("The download is damaged");
    expect(getByRole(container, "button", { name: "Download again" })).toBeTruthy();

    fake.push({ current: "0.31.1", version: "0.31.2", phase: "installFailed", card: true });
    expect(getByRole(container, "alert").textContent).toContain("Mage 0.31.2 didn't install");

    fake.push({ current: "0.31.1", version: "0.31.2", phase: "notInApplications", card: true });
    expect(getByRole(container, "alert").textContent).toContain("Move Mage to Applications");
    expect(getByRole(container, "button", { name: "Move and restart" })).toBeTruthy();

    focusInput.remove();
  });

  it("hides the card while the gear menu is open, keeps the menu open on check, and shows the gear dot after Later", async () => {
    const fake = createFakeBridge({ current: "0.31.1", phase: "idle", card: false });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    dispose = render(() => (
      <MemoryRouter>
        <Route path="/" component={() => (
          <>
            <SidebarAccountMenu avatar={<span />} name="Ada" />
            <UpdateCard />
          </>
        )} />
      </MemoryRouter>
    ), container);

    const gear = await vi.waitFor(() => getByRole(container, "button", { name: "Settings" }));
    fireEvent.click(gear);
    const checkItem = getByRole(container, "menuitem", { name: /Check for updates/ });
    expect(checkItem.textContent).toContain("0.31.1");
    fireEvent.click(checkItem);
    expect(fake.bridge.check).toHaveBeenCalledTimes(1);
    // Menu stays open when clicking Check for updates.
    expect(getByRole(container, "menu", { name: "Settings" })).toBeTruthy();

    fake.push({ current: "0.31.1", phase: "upToDate", card: false });
    expect(container.textContent).toContain("Mage is up to date");

    fake.push({ current: "0.31.1", phase: "checkFailed", card: false });
    expect(container.textContent).toContain("Couldn't check. Try again");

    // Available with card true -> card hidden while menu is open.
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "available", card: true });
    expect(queryByRole(container, "status")).toBeNull();

    // After Later -> dot on gear and aria-label updated.
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "available", card: false });
    const dotGear = getByRole(container, "button", { name: "Settings, update available" });
    expect(dotGear.querySelector(".account-update-dot")).toBeTruthy();
    expect(container.textContent).toContain("Update to 0.31.2");
    expect(container.textContent).toContain("Restarts Mage");

    // Downloaded then Later -> Restart to update.
    fake.push({ current: "0.31.1", version: "0.31.2", phase: "waiting", card: false, waitingFor: { agentIds: ["pif"], losesReply: false } });
    expect(container.textContent).toContain("Restart to update");
  });

  it("collects and restores non-empty unsent drafts", () => {
    const offA = registerDraftSource("chat:pif::", () => "hello main");
    const offB = registerDraftSource("chat:pif::draft", () => "");
    const offC = registerDraftSource("room::r1:t1", () => "room thread reply");
    expect(collectUnsentDrafts()).toEqual({
      "chat:pif::": "hello main",
      "room::r1:t1": "room thread reply",
    });
    offA();
    offB();
    offC();

    seedRestoredDrafts({ "chat:pif::draft": "saved new thread", "room::r1:room": "hello room" });
    expect(hasRestoredDraft("chat:pif::draft")).toBe(true);
    expect(takeRestoredDraft("chat:pif::draft")).toBe("saved new thread");
    expect(takeRestoredDraft("chat:pif::draft")).toBeUndefined();
    expect(hasRestoredDraft("chat:pif::draft")).toBe(false);
    expect(takeRestoredDraft("room::r1:room")).toBe("hello room");
  });
});
