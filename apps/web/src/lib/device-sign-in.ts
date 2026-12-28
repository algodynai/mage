import { createSignal } from "solid-js";

/**
 * One fact: this device is not signed in. It imports nothing from the API or the capabilities, which import
 * each other and both read it.
 */
const [deviceSignedOut, setDeviceSignedOut] = createSignal(false);

export { deviceSignedOut, setDeviceSignedOut };

/**
 * Records the two answers that only a device gets, and says whether this is one. It reads a copy, so the caller
 * keeps its body.
 */
export async function noteDeviceRefusal(response: Response): Promise<boolean> {
  if (response.status !== 401 && response.status !== 403) return false;
  // The copy is made before the first await, so a caller that reads the body at once does not take it first.
  // A body that cannot be read is another refusal. This never fails.
  let body: { error?: unknown } | undefined;
  try {
    body = await response.clone().json() as { error?: unknown };
  } catch {
    return false;
  }
  const refused = (response.status === 401 && body?.error === "device_sign_in_required") ||
    (response.status === 403 && body?.error === "forbidden_host");
  if (refused) setDeviceSignedOut(true);
  return refused;
}

export function resetDeviceSignInForTests(): void {
  setDeviceSignedOut(false);
}
