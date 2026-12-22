import { onCleanup, onMount } from "solid-js";

export type ToastVariant = "error" | "info" | "success" | "warning";

export function ToastNotification(props: {
  message: string;
  variant?: ToastVariant;
  onClose?: () => void;
}) {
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
    const timer = setTimeout(() => props.onClose?.(), 3000);
    onCleanup(() => clearTimeout(timer));
  });

  return (
    <div
      data-testid={`toast-${variant()}`}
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
