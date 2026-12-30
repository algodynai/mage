// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "solid-js/web";
import { showToast, ToastHost } from "./toast";

describe("toast", () => {
  let container: HTMLDivElement;
  let dispose: (() => void) | undefined;

  afterEach(() => {
    dispose?.();
    container?.remove();
    document.body.innerHTML = "";
  });

  it("renders ToastHost and shows toast when showToast is called", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <ToastHost />, container);

    expect(container.querySelector('[data-testid="toast-info"]')).toBeNull();

    showToast("Test message", "info");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const toast = container.querySelector('[data-testid="toast-info"]');
    expect(toast).toBeTruthy();
    expect(toast?.textContent).toContain("Test message");
  });

  it("shows success variant toast", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <ToastHost />, container);

    showToast("Success message", "success");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const toast = container.querySelector('[data-testid="toast-success"]');
    expect(toast).toBeTruthy();
    expect(toast?.textContent).toContain("Success message");
  });

  it("closes toast on close button click", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <ToastHost />, container);

    showToast("Close me", "info");
    await new Promise((resolve) => setTimeout(resolve, 0));

    let toast = container.querySelector('[data-testid="toast-info"]');
    expect(toast).toBeTruthy();

    const closeButton = container.querySelector('[data-testid="toast-close"]') as HTMLButtonElement;
    expect(closeButton).toBeTruthy();
    closeButton.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    toast = container.querySelector('[data-testid="toast-info"]');
    expect(toast).toBeNull();
  });

  it("auto-dismisses toast after 3 seconds", async () => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <ToastHost />, container);

    showToast("Auto dismiss", "info");
    await vi.advanceTimersByTimeAsync(0);

    let toast = container.querySelector('[data-testid="toast-info"]');
    expect(toast).toBeTruthy();

    await vi.advanceTimersByTimeAsync(3000);

    toast = container.querySelector('[data-testid="toast-info"]');
    expect(toast).toBeNull();

    vi.useRealTimers();
  });

  it("replaces previous toast with new one", async () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <ToastHost />, container);

    showToast("First toast", "info");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(container.textContent).toContain("First toast");

    showToast("Second toast", "success");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(container.textContent).not.toContain("First toast");
    expect(container.textContent).toContain("Second toast");
    expect(container.querySelector('[data-testid="toast-success"]')).toBeTruthy();
  });
});

describe("toast after a close", () => {
  let container: HTMLDivElement;
  let dispose: () => void;
  const mount = () => {
    vi.useFakeTimers();
    container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <ToastHost />, container);
  };
  afterEach(() => {
    dispose();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });
  const notice = () => container.querySelector('[data-testid="toast-notice"]');
  const undo = () => [...container.querySelectorAll("button")].find((entry) => entry.textContent === "Undo")!;
  const key = (target: Element, modifier: "metaKey" | "ctrlKey") =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "z", [modifier]: true, bubbles: true, cancelable: true }));

  it("runs its action once from the button, and tells a screen reader the message", async () => {
    mount();
    const run = vi.fn();
    showToast("Closed “Notes”", "info", { notice: { label: "Undo", run } });
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("Closed “Notes”");
    undo().click();
    expect(run).toHaveBeenCalledTimes(1);
    expect(notice()).toBeNull();
  });

  it("stays 6 seconds, and longer while the pointer or the focus is on it", async () => {
    mount();
    showToast("Closed “Notes”", "info", { notice: { label: "Undo", run() {} } });
    await vi.advanceTimersByTimeAsync(5900);
    notice()!.dispatchEvent(new Event("pointerenter"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(notice()).toBeTruthy();
    notice()!.dispatchEvent(new Event("pointerleave"));
    undo().focus();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(notice()).toBeTruthy();
    undo().blur();
    await vi.advanceTimersByTimeAsync(5900);
    expect(notice()).toBeTruthy();
    await vi.advanceTimersByTimeAsync(200);
    expect(notice()).toBeNull();
  });

  it("shows without a button when there is no action", () => {
    mount();
    showToast("Closed “Empty”", "info", { notice: {} });
    expect(notice()?.textContent).toBe("Closed “Empty”");
    expect(notice()?.querySelector("button")).toBeNull();
  });

  it.each(["metaKey", "ctrlKey"] as const)("runs the action on Z with %s, but not in a field with text", (modifier) => {
    mount();
    const run = vi.fn();
    const field = document.body.appendChild(document.createElement("input"));
    field.value = "draft";
    showToast("Closed “Notes”", "info", { notice: { label: "Undo", run } });
    key(field, modifier);
    expect(run).not.toHaveBeenCalled();
    field.value = "";
    key(field, modifier);
    expect(run).toHaveBeenCalledTimes(1);
    key(field, modifier);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
