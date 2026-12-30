import { onCleanup, onMount, Show } from "solid-js";
import "./Toast.css";

export type ToastVariant = "error" | "info" | "success" | "warning";

export function ToastNotification(props: {
  message: string;
  variant?: ToastVariant;
  onClose?: () => void;
  onBottomChange?: (bottom: number) => void;
}) {
  let root: HTMLDivElement | undefined;
  const variant = () => props.variant ?? "info";
  const tone = () => {
    switch (variant()) {
      case "error":
        return { background: "var(--danger)", color: "var(--on-danger)" };
      case "success":
        return { background: "var(--success)", color: "var(--on-ink)" };
      case "warning":
        return { background: "var(--warning)", color: "var(--on-ink)" };
      case "info":
      default:
        return { background: "var(--ink)", color: "var(--on-ink)" };
    }
  };

  onMount(() => {
    const measure = () => {
      if (!root) return;
      const rect = root.getBoundingClientRect();
      props.onBottomChange?.(rect.bottom);
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" && root ? new ResizeObserver(measure) : undefined;
    if (observer && root) observer.observe(root);
    const timer = setTimeout(() => props.onClose?.(), 3000);
    onCleanup(() => {
      observer?.disconnect();
      clearTimeout(timer);
      props.onBottomChange?.(0);
    });
  });

  return (
    <div
      ref={root}
      data-testid={`toast-${variant()}`}
      role={variant() === "error" ? "alert" : undefined}
      style={{
        position: "fixed",
        top: "24px",
        right: "24px",
        "z-index": 9999,
        background: tone().background,
        color: tone().color,
        padding: "10px 18px",
        "border-radius": "6px",
        "font-size": "13px",
        "box-shadow": "var(--elev-3)",
        display: "flex",
        gap: "10px",
        "align-items": "center",
        "max-width": "420px",
      }}
    >
      <span aria-hidden="true">{variant() === "success" ? "✓" : null}</span>
      <span>{props.message}</span>
      <button
        data-testid="toast-close"
        onClick={props.onClose}
        style={{
          background: "none",
          border: "none",
          color: tone().color,
          cursor: "pointer",
          padding: "0 4px",
          "font-size": "16px",
        }}
      >
        ×
      </button>
    </div>
  );
}

/** How long the message stays, when it has neither the focus nor the pointer. */
const noticeStayMs = 6000;

/** The message after a change that a person can take back. */
export function ToastNotice(props: { message: string; action?: { label: string; run: () => void }; onClose: () => void }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let focused = false;
  let pointed = false;
  const wait = () => {
    clearTimeout(timer);
    if (!focused && !pointed) timer = setTimeout(() => props.onClose(), noticeStayMs);
  };
  const act = () => {
    const { run } = props.action!;
    props.onClose();
    run();
  };
  // Command or Control Z, except in a field with text: there it takes back the typing.
  const keys = (event: KeyboardEvent) => {
    if (!props.action || event.defaultPrevented || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey)
      || event.key.toLowerCase() !== "z") return;
    const field = event.target instanceof Element
      ? event.target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])') : null;
    if (field && ((field as HTMLInputElement).value || field.textContent)) return;
    event.preventDefault();
    act();
  };
  wait();
  window.addEventListener("keydown", keys);
  onCleanup(() => {
    clearTimeout(timer);
    window.removeEventListener("keydown", keys);
  });
  return (
    <div class="toast-notice" data-testid="toast-notice"
      onPointerEnter={() => { pointed = true; wait(); }} onPointerLeave={() => { pointed = false; wait(); }}
      onFocusIn={() => { focused = true; wait(); }} onFocusOut={() => { focused = false; wait(); }}>
      <span>{props.message}</span>
      <Show when={props.action}>{(action) => <button type="button" onClick={act}>{action().label}</button>}</Show>
    </div>
  );
}
