import { Show, createSignal } from "solid-js";
import { ToastNotification, type ToastVariant } from "../components/ui/Toast";

type ToastState = {
  id: number;
  message: string;
  variant: ToastVariant;
} | null;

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

export function setToastBottomForTests(bottom: number): void {
  toastBottoms.clear();
  if (bottom > 0) toastBottoms.set(hostToastKey, bottom);
  setToastBottom(bottom);
}

export function showToast(message: string, variant: ToastVariant = "info") {
  setToast({
    id: ++toastIdCounter,
    message,
    variant,
  });
}

export function ToastHost() {
  return (
    <Show when={toast()} keyed>
      {(currentToast) => (
        <ToastNotification
          message={currentToast.message}
          variant={currentToast.variant}
          onBottomChange={(bottom) => reportToastBottom(hostToastKey, bottom)}
          onClose={() => {
            reportToastBottom(hostToastKey, 0);
            setToast(null);
          }}
        />
      )}
    </Show>
  );
}
