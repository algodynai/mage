import { Navigate } from "@solidjs/router";
import { Show, createSignal } from "solid-js";
import { signOutDevice } from "../api/remote-access";
import { SettingsPage } from "../components/settings";
import { Button } from "../components/ui/Button";
import { capabilities } from "../lib/capabilities";
import { setDeviceSignedOut } from "../lib/device-sign-in";
import "./RemoteAccess.css";

/** `/settings/remote-access` on a signed-in device. The computer has no page here yet. */
export function RemoteAccess() {
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  async function signOut() {
    setBusy(true);
    setFailed(false);
    try {
      await signOutDevice();
      setDeviceSignedOut(true);
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <Show when={capabilities.remoteAccess === "device"} fallback={<Navigate href="/settings/general" />}>
      <SettingsPage account title="Remote access">
        <section class="remote-access-device">
          <h2>This device is signed in</h2>
          <p>After you sign out, you need a new QR code or link from your computer to come back.</p>
          <Button size="xl" disabled={busy()} onClick={() => void signOut()}>Sign out this device</Button>
          <Show when={failed()}>
            <p class="remote-access-device__error" role="alert">Could not sign out. Try again.</p>
          </Show>
          <p class="remote-access-device__elsewhere">
            To change the host name, sign in or sign out other devices, or link a gateway, use your computer.
          </p>
        </section>
      </SettingsPage>
    </Show>
  );
}
