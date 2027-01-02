// @vitest-environment jsdom
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { fireEvent, getAllByRole, getByRole, getByText, queryByRole } from "@testing-library/dom";
import { Suspense } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuotaLogin } from "../../api/model-quota";

const m = vi.hoisted(() => ({ fetchModelQuota: vi.fn() }));
vi.mock("../../api/model-quota", () => m);
const { default: Quota } = await import("./Quota");
const { setCapabilitiesForTests, resetCapabilitiesForTests } = await import("../../lib/capabilities");
const now = 1800000000;
const claude: QuotaLogin = {
  provider: "anthropic", accountRef: "host", plan: "Max", source: "usage-endpoint", updatedAt: now - 60,
  stale: false, error: null, fiveHour: { usedPercent: 42, resetAt: now + 3600 }, weekly: null, monthly: null,
  weeklyPace: null, fiveHourState: "ok",
};
const grok: QuotaLogin = {
  ...claude, provider: "grok", plan: "Premium", accountRef: "cli", source: "grok-billing",
  fiveHour: null, monthly: { usedPercent: 42, resetAt: 0 }, fiveHourState: "absent",
};
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

describe("Quota", () => {
  let dispose: () => void;
  const mount = (caps: Record<string, unknown> = { multiUser: false }) => {
    setCapabilitiesForTests(caps as never);
    const container = document.body.appendChild(document.createElement("div"));
    const history = createMemoryHistory();
    history.set({ value: "/settings/quota", replace: true });
    dispose = render(() => <MemoryRouter history={history} root={(props) => <Suspense fallback={<p>Loading page…</p>}>{props.children}</Suspense>}>
      <Route path="/settings/quota" component={Quota} />
      <Route path="/settings/general" component={() => <h1>General</h1>} />
    </MemoryRouter>, container);
    return container;
  };
  afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.resetAllMocks(); vi.useRealTimers(); resetCapabilitiesForTests(); });

  it("selects and focuses tabs with arrows, Home and End and preserves selection across refreshes", async () => {
    vi.useFakeTimers();
    const response = { generatedAt: now, pollingEnabled: false, logins: [grok, claude] };
    m.fetchModelQuota.mockResolvedValueOnce(response).mockResolvedValue({
      ...response, logins: [{ ...grok, accountRef: "cli" }, claude],
    });
    const container = mount(); await flush();
    const [claudeTab, grokTab] = getAllByRole(getByRole(container, "tablist", { name: "Logins" }), "tab");
    expect(getByRole(container, "tabpanel", { name: "Claude" }).textContent).toContain("Max plan · Account host");
    expect(claudeTab.tabIndex).toBe(0);
    expect(grokTab.tabIndex).toBe(-1);
    expect(claudeTab.getAttribute("aria-controls")).toBe(getByRole(container, "tabpanel").id);

    for (const [from, key, to, name] of [
      [claudeTab, "ArrowLeft", grokTab, "Grok"], [grokTab, "ArrowRight", claudeTab, "Claude"],
      [claudeTab, "End", grokTab, "Grok"], [grokTab, "Home", claudeTab, "Claude"],
    ] as const) {
      fireEvent.keyDown(from, { key });
      expect(document.activeElement).toBe(to);
      expect(to.getAttribute("aria-selected")).toBe("true");
      expect(to.tabIndex).toBe(0);
      expect(getByRole(container, "tabpanel", { name })).toBeTruthy();
    }
    fireEvent.click(grokTab);
    expect(getByRole(container, "tabpanel", { name: "Grok" }).textContent).toContain("Updated 1 min ago from the Grok billing endpoint");
    await vi.advanceTimersByTimeAsync(20000);
    expect(getByRole(container, "tab", { selected: true })).toBe(grokTab);
    m.fetchModelQuota.mockResolvedValue({ ...response, logins: [claude] });
    await vi.advanceTimersByTimeAsync(20000);
    expect(getByRole(container, "tab", { selected: true, name: "Claude" })).toBe(claudeTab);
  });

  it.each([[undefined, "42", "42% used"], ["left", "58", "58% left"]])(
    "announces percentages in %s mode", async (display, percent, text) => {
      m.fetchModelQuota.mockResolvedValue({ generatedAt: now, pollingEnabled: true, display, logins: [claude] });
      const container = mount(); await flush();
      const bar = getByRole(container, "progressbar", { name: "5-hour window" });
      expect(bar.getAttribute("aria-valuenow")).toBe(percent);
      expect(bar.getAttribute("aria-valuetext")).toBe(text);
      expect(bar.getAttribute("aria-valuemin")).toBe("0");
      expect(bar.getAttribute("aria-valuemax")).toBe("100");
      expect(getByText(container, "Resets in 1h 0m").getAttribute("title")).toBeTruthy();
    },
  );

  it("announces an unavailable tab and shows the Grok sign-in command inline", async () => {
    m.fetchModelQuota.mockResolvedValue({ generatedAt: now, pollingEnabled: true, logins: [
      { ...grok, error: "token_error" },
    ] });
    const container = mount({ multiUser: true, user: { role: "superadmin" } }); await flush();
    expect(getByRole(container, "tab", { name: "Grok Usage unavailable" })).toBeTruthy();
    expect(getByRole(container, "alert").textContent).toBe("Grok sign-in expired. Run grok login on this machine to see usage.");
    expect(getByText(container, "grok login").tagName).toBe("CODE");
    expect(queryByRole(container, "progressbar")).toBeNull();
  });

  it("shows loading before the first result and guides users to General when polling is off", async () => {
    let finish!: (value: unknown) => void;
    m.fetchModelQuota.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const container = mount();
    expect(getByRole(container, "status", { name: "Loading quota" })).toBeTruthy();
    finish({ generatedAt: now, pollingEnabled: false, logins: [] }); await flush();
    expect(getByRole(container, "heading", { name: "No quota readings yet" })).toBeTruthy();
    expect(container.textContent).toContain("Usage limits are off, so Mage doesn’t read your subscriptions. Turn them on in General.");
    fireEvent.click(getByRole(container, "button", { name: "Open General" }));
    await flush();
    expect(getByRole(container, "heading", { name: "General" })).toBeTruthy();
  });

  it("shows only the empty-state title with polling on", async () => {
    m.fetchModelQuota.mockResolvedValue({ generatedAt: now, pollingEnabled: true, logins: [] });
    const container = mount(); await flush();
    expect(getByRole(container, "heading", { name: "No quota readings yet" })).toBeTruthy();
    expect(container.textContent).not.toContain("Usage limits are off");
    expect(queryByRole(container, "button", { name: "Open General" })).toBeNull();
  });

  it("offers a retry on first-load failure without showing tabs", async () => {
    m.fetchModelQuota.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
      generatedAt: now, pollingEnabled: true, logins: [claude],
    });
    const container = mount(); await flush();
    expect(getByRole(container, "alert").textContent).toContain("Couldn’t load usage.");
    expect(queryByRole(container, "tablist")).toBeNull();
    fireEvent.click(getByRole(container, "button", { name: "Retry" }));
    await flush();
    expect(getByRole(container, "tab", { name: "Claude" })).toBeTruthy();
  });
  it("polls every 20 seconds, skips pending work, retains data on failure and stops after unmount", async () => {
    vi.useFakeTimers();
    m.fetchModelQuota.mockResolvedValueOnce({ generatedAt: 1800000000, pollingEnabled: true, logins: [{ provider: "anthropic", accountRef: "retained", source: "usage-endpoint", updatedAt: 1800000000, stale: false, error: null, fiveHour: null, weekly: null, weeklyPace: null, fiveHourState: "unknown" }] });
    const container = mount(); await flush();
    let reject!: (cause: Error) => void;
    m.fetchModelQuota.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    await vi.advanceTimersByTimeAsync(19999); expect(m.fetchModelQuota).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(m.fetchModelQuota).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20000); expect(m.fetchModelQuota).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("retained");
    reject(new Error("Network timeout")); await flush();
    expect(container.textContent).toContain("retained"); expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t refresh usage. Showing the last readings.");
    m.fetchModelQuota.mockResolvedValue({ generatedAt: 1800000000, pollingEnabled: true, logins: [] });
    const retry = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Retry")!;
    retry.click(); await flush(); expect(m.fetchModelQuota).toHaveBeenCalledTimes(3); expect(container.querySelector('[role="alert"]')).toBeNull();
    dispose(); await vi.advanceTimersByTimeAsync(40000); expect(m.fetchModelQuota).toHaveBeenCalledTimes(3);
  });
  it("recovers from a hung refresh, ignores its late response and ends a pending request at its deadline", async () => {
    vi.useFakeTimers();
    const initial = { generatedAt: 1800000000, pollingEnabled: true, logins: [{ provider: "anthropic", accountRef: "last-good", source: "headers", updatedAt: 1800000000, stale: false, error: null, fiveHour: null, weekly: null, weeklyPace: null, fiveHourState: "unknown" }] };
    m.fetchModelQuota.mockResolvedValueOnce(initial);
    const container = mount(); await flush();
    let late!: (value: unknown) => void;
    m.fetchModelQuota.mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
    await vi.advanceTimersByTimeAsync(20000);
    await vi.advanceTimersByTimeAsync(30000);
    expect(container.textContent).toContain("last-good");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t refresh usage. Showing the last readings.");
    m.fetchModelQuota.mockResolvedValueOnce({ ...initial, logins: [] });
    await vi.advanceTimersByTimeAsync(10000); expect(m.fetchModelQuota).toHaveBeenCalledTimes(3);
    expect(container.textContent).toContain("No quota readings yet");
    late(initial); await flush(); expect(container.textContent).not.toContain("last-good");
    m.fetchModelQuota.mockReturnValueOnce(new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(20000);
    const pendingSignal = m.fetchModelQuota.mock.calls[3][0] as AbortSignal;
    dispose();
    // The read is shared with the next visit, so it outlives the page until its deadline. The polls stop.
    await vi.advanceTimersByTimeAsync(30000);
    expect(pendingSignal.aborted).toBe(true); expect(vi.getTimerCount()).toBe(0);
    expect(m.fetchModelQuota).toHaveBeenCalledTimes(4);
  });
  it("denies admins, members and anonymous users without reading quota", async () => {
    for (const role of ["admin", "member", undefined]) {
      const container = mount({ multiUser: true, user: role ? { role } : undefined });
      await flush(); expect(container.textContent).toContain("Superadmin access required.");
      expect(m.fetchModelQuota).not.toHaveBeenCalled(); dispose(); container.remove();
    }
  });
});

// ALG-1308: seams from the issue "Testing Decisions".
describe("an expired sign-in on the Quota page", () => {
  let dispose: () => void;
  const failed: QuotaLogin = { ...claude, error: "token_error", stale: true, fiveHour: null, fiveHourState: "unknown" };
  const mount = async (reading: QuotaLogin, caps: Record<string, unknown>) => {
    setCapabilitiesForTests(caps as never);
    m.fetchModelQuota.mockResolvedValue({ generatedAt: now, pollingEnabled: true, logins: [reading] });
    const container = document.body.appendChild(document.createElement("div"));
    const history = createMemoryHistory();
    history.set({ value: "/settings/quota", replace: true });
    dispose = render(() => <MemoryRouter history={history} root={(props) => <Suspense>{props.children}</Suspense>}>
      <Route path="/settings/quota" component={Quota} />
      <Route path="/settings/providers" component={() => <h1>Providers</h1>} />
    </MemoryRouter>, container);
    await flush();
    return { container, history };
  };
  afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.resetAllMocks(); resetCapabilitiesForTests(); });

  it("names the login, keeps the account line and opens Providers", async () => {
    const { container, history } = await mount({ ...failed, managed: true }, { desktopSetup: true });
    const alert = getByRole(container, "alert");
    expect(alert.querySelector("p")?.textContent).toBe("Sign-in expired. Sign in to Claude again to see usage.");
    expect(alert.querySelector("strong")?.textContent).toBe("Sign-in expired.");
    expect(alert.getAttribute("data-tone")).toBe("crit");
    expect(container.textContent).toContain("Max plan · Account host");
    expect(queryByRole(container, "progressbar")).toBeNull();
    const link = getByRole(alert, "link", { name: "Open Providers" });
    expect(link.getAttribute("href")).toBe("/settings/providers");
    fireEvent.click(link);
    await vi.waitFor(() => expect(history.get()).toBe("/settings/providers"));
  });

  it("offers Open Providers to a multi-user superadmin who has the page", async () => {
    const { container } = await mount({ ...failed, managed: true }, { multiUser: true, modelAccess: true, user: { id: "u", role: "superadmin" } });
    expect(getByRole(getByRole(container, "alert"), "link", { name: "Open Providers" }).getAttribute("href")).toBe("/settings/providers");
  });

  it.each([
    { case: "a CLI login", caps: { desktopSetup: true }, over: {} },
    { case: "a multi-user superadmin", caps: { desktopSetup: true, multiUser: true, user: { id: "u", role: "superadmin" } }, over: { managed: true as const } },
    { case: "no desktop setup", caps: {}, over: { managed: true as const } },
  ])("shows the text without the button for $case", async ({ caps, over }) => {
    const { container } = await mount({ ...failed, ...over }, caps);
    expect(getByRole(container, "alert").textContent).toBe("Sign-in expired. Sign in to Claude again to see usage.");
    expect(queryByRole(container, "link", { name: "Open Providers" })).toBeNull();
  });
});
