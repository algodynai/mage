import { Button } from "./Button";
import { Icon } from "./Icon";
import "./DialogSheet.css";
import { createSignal, createEffect, onCleanup, Show, createUniqueId, type JSX } from "solid-js";

type ConfirmDialogProps = {
  title: string;
  description?: string;
  descriptionId?: string;
  cancelLabel?: string;
  confirmLabel: string;
  /** The confirm label while the action runs. Defaults to an ellipsis. */
  loadingLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  error?: string;
  dismissible?: boolean;
  disabled?: boolean;
  children?: JSX.Element;
  class?: string;
  /** The overhaul look: raised panel, 17 px title, 32 px buttons, and a bottom sheet on a phone. */
  sheet?: boolean;
  /** Shows a close icon button in the header. */
  closeButton?: boolean;
  /** Accessible name of the close button. */
  closeLabel?: string;
};

export function ConfirmDialog(props: ConfirmDialogProps) {
  const [confirming, setConfirming] = createSignal(false);
  let cancelRef: HTMLButtonElement | undefined;
  let dialogRef: HTMLDivElement | undefined;
  const dismissible = () => (props.dismissible ?? true) && !confirming();
  const titleId = createUniqueId();
  const descId = createUniqueId();
  let previousActiveElement: Element | null = null;

  const getFocusableElements = (): HTMLElement[] => {
    if (!dialogRef) return [];
    return Array.from(
      dialogRef.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )
    );
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      if (dismissible()) props.onCancel();
      return;
    }

    if (event.key === "Tab") {
      const focusable = getFocusableElements();
      if (!focusable.length || document.activeElement === dialogRef) {
        event.preventDefault();
        (focusable[event.shiftKey ? focusable.length - 1 : 0] ?? dialogRef)?.focus();
        return;
      }

      const firstFocusable = focusable[0];
      const lastFocusable = focusable[focusable.length - 1];
      const activeElement = document.activeElement;

      if (event.shiftKey) {
        if (activeElement === firstFocusable) {
          event.preventDefault();
          lastFocusable.focus();
        }
      } else {
        if (activeElement === lastFocusable) {
          event.preventDefault();
          firstFocusable.focus();
        }
      }
    }
  };

  createEffect(() => {
    previousActiveElement = document.activeElement;
    window.addEventListener("keydown", handleKeyDown, true);
    onCleanup(() => {
      window.removeEventListener("keydown", handleKeyDown, true);
      if (previousActiveElement instanceof HTMLElement) {
        previousActiveElement.focus();
      }
    });
    queueMicrotask(() => cancelRef?.focus());
  });

  const handleConfirm = async () => {
    if (confirming() || props.disabled) return;
    setConfirming(true);
    dialogRef?.focus();
    try {
      await props.onConfirm();
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div
      class="ui-confirm-backdrop"
      onMouseDown={(event) => {
        if (dismissible() && event.target === event.currentTarget) {
          props.onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        class={`ui-confirm-dialog ${props.class ?? ""}`}
        classList={{ "ui-confirm-dialog--sheet": props.sheet }}
        role="alertdialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={props.descriptionId ?? (props.description ? descId : undefined)}
      >
        <div class="ui-confirm-header">
          <h3 id={titleId}>{props.title}</h3>
          <Show when={props.closeButton}>
            <button
              type="button"
              class="ui-confirm-close"
              aria-label={props.closeLabel ?? "Close"}
              disabled={confirming()}
              onClick={props.onCancel}
            >
              <Icon name="x" aria-hidden="true" />
            </button>
          </Show>
        </div>
        <Show when={props.description}><p id={descId}>{props.description}</p></Show>
        {props.children}
        <Show when={props.error}>
          {(message) => <p class="ui-confirm-error" role="alert">{message()}</p>}
        </Show>
        <div class="ui-confirm-actions">
          <Button
            variant="secondary"
            size={props.sheet ? "md" : undefined}
            ref={cancelRef}
            disabled={confirming()}
            onClick={props.onCancel}
          >
            {props.cancelLabel ?? "Cancel"}
          </Button>
          <Button
            variant={props.danger ? "danger" : "primary"}
            size={props.sheet ? "md" : undefined}
            disabled={confirming() || props.disabled}
            onClick={() => void handleConfirm()}
          >
            {confirming() ? (props.loadingLabel ?? "…") : props.confirmLabel}
          </Button>
        </div>
      </div>
      <style>{`
        .ui-confirm-backdrop {
          position: fixed;
          inset: 0;
          z-index: 1200;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 24px;
          background: var(--scrim);
        }

        .ui-confirm-dialog {
          width: min(420px, 100%);
          border: 1px solid var(--line-control);
          border-radius: 10px;
          background: var(--surface);
          color: var(--ink);
          padding: 18px 20px;
          box-shadow: var(--elev-2);
        }

        .ui-confirm-dialog h3 {
          margin: 0 0 8px;
          font-size: 15px;
          font-weight: 650;
          color: var(--ink);
        }

        .ui-confirm-dialog p {
          margin: 0 0 16px;
          font-size: 13px;
          line-height: 1.55;
          color: var(--ink-muted);
        }

        .ui-confirm-header {
          display: flex;
          align-items: center;
          gap: 10px;
        }

        .ui-confirm-header h3 {
          flex: 1;
          min-width: 0;
        }

        .ui-confirm-close {
          display: inline-grid;
          flex: none;
          place-items: center;
          width: 30px;
          height: 30px;
          padding: 0;
          border: 0;
          border-radius: var(--r-md);
          background: transparent;
          color: var(--ink-muted);
          cursor: pointer;
        }

        .ui-confirm-close:hover:not(:disabled) {
          background: var(--hover);
          color: var(--ink);
        }

        .ui-confirm-close .lucide {
          width: 16px;
          height: 16px;
        }

        .ui-confirm-error {
          color: var(--danger) !important;
        }

        .ui-confirm-actions {
          display: flex;
          justify-content: flex-end;
          gap: 8px;
          margin-top: 20px;
        }
      `}</style>
    </div>
  );
}
