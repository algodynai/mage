import { Show, createSignal } from "solid-js";
import { ToastNotice, ToastNotification, type ToastVariant } from "../components/ui/Toast";

type ToastState = {
  id: number;
  message: string;
  variant: ToastVariant;
  options?: ToastOptions;
} | null;

export type ToastOptions = {
  /** The message after a change, at the bottom, with its action when the change can be taken back. */
  notice?: { label?: string; run?: () => void };
  /** A screen reader hears the message. A notice has this always. */
  announce?: boolean;
};

let toastIdCounter = 0;
const [toast, setToast] = createSignal<ToastState>(null);
const toastBottoms = new Map<symbol, number>();
const [toastBottom, setToastBottom] = createSignal(0);
const hostToastKey = Symbol("toast-host");

export { toastBottom };

export function reportToastBottom(key: symbol, bottom: number): void {
  if (bottom > 0) toastBottoms.set(key, bottom);
  else toastBottoms.delete(key);
  let max = 0;
  for (const value of toastBottoms.values()) if (value > max) max = value;
  setToastBottom(max);
}

/** A message stays when its host goes. A test starts without one. */
export const dismissToastForTests = () => close();

export function setToastBottomForTests(bottom: number): void {
  toastBottoms.clear();
  if (bottom > 0) toastBottoms.set(hostToastKey, bottom);
  setToastBottom(bottom);
}

export function showToast(message: string, variant: ToastVariant = "info", options?: ToastOptions) {
  setToast({
    id: ++toastIdCounter,
    message,
    variant,
    options,
  });
}

function close() {
  reportToastBottom(hostToastKey, 0);
  setToast(null);
}

export function ToastHost() {
  const spoken = () => {
    const current = toast();
    return current?.options?.notice || current?.options?.announce ? current.message : "";
  };
  return (
    <>
      {/* It is in the page before the message, so that a screen reader hears the change of its text. */}
      <span aria-live="polite" aria-atomic="true" style={{ position: "fixed", width: "1px", height: "1px", overflow: "hidden", "clip-path": "inset(50%)" }}>
        {spoken()}
      </span>
      <Show when={toast()} keyed>
        {(currentToast) => (
          <Show when={currentToast.options?.notice} fallback={
            <ToastNotification
              message={currentToast.message}
              variant={currentToast.variant}
              onBottomChange={(bottom) => reportToastBottom(hostToastKey, bottom)}
              onClose={close}
            />
          }>
            {(notice) => <ToastNotice message={currentToast.message} onClose={close}
              action={notice().run ? { label: notice().label!, run: notice().run! } : undefined} />}
          </Show>
        )}
      </Show>
    </>
  );
}
