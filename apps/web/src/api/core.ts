import { createContext, onCleanup, untrack, useContext, type Accessor } from "solid-js";
import { noteDeviceRefusal } from "../lib/device-sign-in";

export const API_BASE = "/api";

export const PageNavigationContext = createContext<Accessor<boolean>>();

/** The failure of a request. Its `status` tells a page that lost access from a gateway that is down. */
export function httpError(response: Response, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status: response.status });
}

export function waitForSave(saved: Promise<void>, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void saved.finally(() => signal.removeEventListener("abort", abort)).then(resolve, reject);
  });
}

/** Records a device refusal beside the caller, which gets its answer with no delay. */
function send(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  const answer = globalThis.fetch(input, init);
  void answer.then(noteDeviceRefusal, () => undefined);
  return answer;
}

export function apiFetch(input: RequestInfo | URL, init?: RequestInit) {
  const navigating = useContext(PageNavigationContext);
  const request = input instanceof Request ? input : undefined;
  const method = init?.method ?? request?.method ?? "GET";
  if (!navigating || !untrack(navigating) || method.toUpperCase() !== "GET") {
    return send(input, { ...init, credentials: "include" });
  }

  // Solid waits for reads started in a transition. Disposing a superseded page
  // must settle its requests so they cannot hold up the next destination.
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const existing = init?.signal ?? request?.signal;
  const signal = existing ? AbortSignal.any([existing, controller.signal]) : controller.signal;
  return send(input, { ...init, credentials: "include", signal });
}
