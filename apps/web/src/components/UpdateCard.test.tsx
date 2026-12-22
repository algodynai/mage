// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route } from "@solidjs/router";
import { UpdateCard } from "./UpdateCard";
import { SidebarAccountMenu } from "./SidebarAccountMenu";
import { setConnectPromptOpen } from "./connect-prompt-state";
import {
  collectUnsentDrafts,
  hasRestoredDraft,
  registerDraftSource,
  resetDesktopUpdateForTests,
  seedRestoredDrafts,
  setAccountMenuOpen,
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
    markArrivalPlayed: vi.fn(async () => {
      if (current) {
        current = { ...current, arrivalPending: false };
        for (const listener of listeners) listener(current);
      }
      return current;
    }),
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
    setConnectPromptOpen(false);
    document.querySelectorAll(".update-arrival").forEach((el) => el.remove());
    delete window.mageDesktopUpdate;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

  function stubArrivalEnvironment(options: { reducedMotion?: boolean; webgl?: boolean; throwOnDraw?: boolean } = {}) {
    const loseContexts: ReturnType<typeof vi.fn>[] = [];
    const makeWebgl = () => {
      if (options.webgl === false) return null;
      const loseContext = vi.fn();
      loseContexts.push(loseContext);
      const gl: Partial<WebGLRenderingContext> = {
        createShader: () => ({}),
        shaderSource() {},
        compileShader() {},
        getShaderParameter: () => true,
        createProgram: () => ({}),
        attachShader() {},
        linkProgram() {},
        getProgramParameter: () => true,
        deleteShader() {},
        deleteProgram() {},
        deleteBuffer() {},
        useProgram() {},
        createBuffer: () => ({}),
        bindBuffer() {},
        bufferData() {},
        getAttribLocation: () => 0,
        enableVertexAttribArray() {},
        vertexAttribPointer() {},
        getUniformLocation: () => ({}),
        clearColor() {},
        viewport() {},
        clear() {},
        uniform1f() {},
        uniform2f() {},
        uniform3fv() {},
        drawArrays: () => {
          if (options.throwOnDraw) throw new Error("webgl draw boom");
        },
        getExtension: ((name: string) => name === "WEBGL_lose_context" ? { loseContext } : null) as WebGLRenderingContext["getExtension"],
      };
      return gl as WebGLRenderingContext;
    };
    const grad: Partial<CanvasGradient> = { addColorStop() {} };
    const ctx2d: Partial<CanvasRenderingContext2D> = {
      clearRect() {},
      fillRect() {},
      createRadialGradient: () => grad as CanvasGradient,
      getImageData: () => ({ data: new Uint8ClampedArray([242, 104, 28, 255]) } as ImageData),
      setTransform() {},
      drawImage() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      arc() {},
      fill() {},
      stroke() {},
      fillStyle: "",
      strokeStyle: "",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (kind) => kind === "webgl" ? makeWebgl() : ctx2d as CanvasRenderingContext2D
    );
    vi.stubGlobal("matchMedia", () => ({
      matches: Boolean(options.reducedMotion),
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.set(++nextId, cb);
      return nextId;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => { frames.delete(id); });
    const stepTo = (ms: number) => {
      now = ms;
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((cb) => cb(ms));
    };
    return { loseContexts, frames, stepTo };
  }

  it("plays the arrival once when pending, holds the card until 2.75s, opens with pop, and frees contexts at 3.7s", async () => {
    const env = stubArrivalEnvironment();
    const fake = createFakeBridge({
      current: "0.31.1",
      version: "0.31.2",
      phase: "available",
      card: true,
      arrivalPending: true,
    });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    dispose = render(() => <UpdateCard />, container);

    await vi.waitFor(() => expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1));
    const layer = document.querySelector(".update-arrival");
    expect(layer).not.toBeNull();
    expect(layer?.getAttribute("aria-hidden")).toBe("true");
    expect(env.loseContexts).toHaveLength(2);
    // Card stays hidden until 2.75 s even after arrivalPending flips false.
    expect(queryByRole(container, "status")).toBeNull();

    env.stepTo(2700);
    expect(queryByRole(container, "status")).toBeNull();
    expect(document.querySelector(".update-arrival")).not.toBeNull();

    env.stepTo(2750);
    const card = getByRole(container, "status");
    expect(card.textContent).toContain("Mage 0.31.2 is available");
    expect(card.classList.contains("pop")).toBe(true);
    expect(document.querySelector(".update-arrival")).not.toBeNull();

    env.stepTo(3700);
    expect(document.querySelector(".update-arrival")).toBeNull();
    expect(env.loseContexts[0]).toHaveBeenCalledTimes(1);
    expect(env.loseContexts[1]).toHaveBeenCalledTimes(1);
    expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1);
    // Keep .pop on the visible card so the 1.62s edge light finishes uninterrupted.
    expect(getByRole(container, "status").classList.contains("pop")).toBe(true);

    // Closing and reopening via the gear menu must not replay .pop.
    setAccountMenuOpen(true);
    expect(queryByRole(container, "status")).toBeNull();
    setAccountMenuOpen(false);
    expect(getByRole(container, "status").className).toBe("update-card");
  });

  it("waits for page visibility, window focus, and ConnectToolsPrompt to close before playing", async () => {
    const env = stubArrivalEnvironment();
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    setConnectPromptOpen(true);

    const fake = createFakeBridge({
      current: "0.31.1",
      version: "0.31.2",
      phase: "notInApplications",
      card: true,
      arrivalPending: true,
    });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    dispose = render(() => <UpdateCard />, container);
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.bridge.markArrivalPlayed).not.toHaveBeenCalled();
    expect(document.querySelector(".update-arrival")).toBeNull();
    expect(queryByRole(container, "alert")).toBeNull();

    // Visible, still unfocused and modal open.
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(fake.bridge.markArrivalPlayed).not.toHaveBeenCalled();

    // Focused, still modal open.
    hasFocus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(fake.bridge.markArrivalPlayed).not.toHaveBeenCalled();

    // Modal closes -> arrival starts.
    setConnectPromptOpen(false);
    await vi.waitFor(() => expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1));
    expect(document.querySelector(".update-arrival")).not.toBeNull();
    expect(queryByRole(container, "alert")).toBeNull();

    // Losing focus after start does not stop the arrival.
    hasFocus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    env.stepTo(2750);
    expect(getByRole(container, "alert").textContent).toContain("Move Mage to Applications");
    expect(getByRole(container, "alert").classList.contains("pop")).toBe(true);
  });

  it("shows the card immediately with no arrival layer under reduced motion and marks played", async () => {
    stubArrivalEnvironment({ reducedMotion: true });
    const fake = createFakeBridge({
      current: "0.31.1",
      version: "0.31.2",
      phase: "available",
      card: true,
      arrivalPending: true,
    });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    dispose = render(() => <UpdateCard />, container);
    await vi.waitFor(() => expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1));
    const card = getByRole(container, "status");
    expect(card.textContent).toContain("Mage 0.31.2 is available");
    expect(card.classList.contains("pop")).toBe(false);
    expect(document.querySelector(".update-arrival")).toBeNull();
    expect(document.querySelectorAll("canvas")).toHaveLength(0);
  });

  it("still plays the 2D part and opens the card at 2.75s without WebGL", async () => {
    const env = stubArrivalEnvironment({ webgl: false });
    const fake = createFakeBridge({
      current: "0.31.1",
      version: "0.31.2",
      phase: "available",
      card: true,
      arrivalPending: true,
    });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    dispose = render(() => <UpdateCard />, container);
    await vi.waitFor(() => expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1));
    expect(document.querySelector(".update-arrival")).not.toBeNull();
    expect(env.loseContexts).toHaveLength(0);
    expect(queryByRole(container, "status")).toBeNull();

    env.stepTo(2750);
    expect(getByRole(container, "status").classList.contains("pop")).toBe(true);
    env.stepTo(3700);
    expect(document.querySelector(".update-arrival")).toBeNull();
  });

  it("stops the arrival, frees contexts, and shows the card normally when drawing throws", async () => {
    const env = stubArrivalEnvironment({ throwOnDraw: true });
    const fake = createFakeBridge({
      current: "0.31.1",
      version: "0.31.2",
      phase: "available",
      card: true,
      arrivalPending: true,
    });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    dispose = render(() => <UpdateCard />, container);
    await vi.waitFor(() => expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1));
    env.stepTo(100);
    const card = getByRole(container, "status");
    expect(card.textContent).toContain("Mage 0.31.2 is available");
    expect(card.classList.contains("pop")).toBe(false);
    expect(document.querySelector(".update-arrival")).toBeNull();
    expect(env.loseContexts[0]).toHaveBeenCalledTimes(1);
    expect(env.loseContexts[1]).toHaveBeenCalledTimes(1);
  });

  it("removes the layer, cancels frames, and frees both WebGL contexts on unmount", async () => {
    const env = stubArrivalEnvironment();
    const fake = createFakeBridge({
      current: "0.31.1",
      version: "0.31.2",
      phase: "available",
      card: true,
      arrivalPending: true,
    });
    window.mageDesktopUpdate = fake.bridge;
    setNavRailMounted(true);

    dispose = render(() => <UpdateCard />, container);
    await vi.waitFor(() => expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1));
    expect(document.querySelector(".update-arrival")).not.toBeNull();
    expect(env.frames.size).toBe(1);

    dispose();
    dispose = undefined;
    expect(document.querySelector(".update-arrival")).toBeNull();
    expect(env.frames.size).toBe(0);
    expect(env.loseContexts[0]).toHaveBeenCalledTimes(1);
    expect(env.loseContexts[1]).toHaveBeenCalledTimes(1);
  });

  it("animates each sidebar and toolbar agent avatar only once and cancels animations on stop", async () => {
    const env = stubArrivalEnvironment();
    const sidebar = document.createElement("aside");
    sidebar.className = "agent-sidebar";
    const list = document.createElement("div");
    list.className = "durable-agent-list";
    const outerAvatar = document.createElement("span");
    outerAvatar.className = "durable-agent-avatar";
    const innerAvatar = document.createElement("span");
    innerAvatar.className = "session-avatar";
    outerAvatar.append(innerAvatar);
    list.append(outerAvatar);
    sidebar.append(list);

    const toolbar = document.createElement("div");
    toolbar.className = "chat-toolbar";
    const toolbarAvatar = document.createElement("div");
    toolbarAvatar.className = "agent-avatar";
    toolbar.append(toolbarAvatar);
    document.body.append(sidebar, toolbar);

    const nearRect = () => ({ left: 180, top: 660, right: 208, bottom: 688, width: 28, height: 28, x: 180, y: 660, toJSON: () => ({}) } as DOMRect);
    const cancels: ReturnType<typeof vi.fn>[] = [];
    const makeAnimate = () => vi.fn(() => {
      const cancel = vi.fn();
      cancels.push(cancel);
      return { cancel } as unknown as Animation;
    });
    const outerAnimate = makeAnimate();
    const innerAnimate = makeAnimate();
    const toolbarAnimate = makeAnimate();
    for (const [el, animate] of [
      [outerAvatar, outerAnimate],
      [innerAvatar, innerAnimate],
      [toolbarAvatar, toolbarAnimate],
    ] as const) {
      el.getBoundingClientRect = nearRect;
      el.animate = animate;
    }

    try {
      const fake = createFakeBridge({
        current: "0.31.1",
        version: "0.31.2",
        phase: "available",
        card: true,
        arrivalPending: true,
      });
      window.mageDesktopUpdate = fake.bridge;
      setNavRailMounted(true);

      dispose = render(() => <UpdateCard />, container);
      await vi.waitFor(() => expect(fake.bridge.markArrivalPlayed).toHaveBeenCalledTimes(1));

      expect(outerAnimate.mock.calls.length + innerAnimate.mock.calls.length).toBe(1);
      expect(toolbarAnimate).toHaveBeenCalledTimes(1);

      env.stepTo(3700);
      expect(cancels).toHaveLength(2);
      for (const cancel of cancels) expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      sidebar.remove();
      toolbar.remove();
    }
  });
});
