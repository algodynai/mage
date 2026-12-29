import { Navigate } from "@solidjs/router";
import { Match, Show, Switch, createSignal } from "solid-js";
import { signOutDevice } from "../api/remote-access";
import { signOut as signOutAccount } from "../auth/client";
import { SettingsPage } from "../components/settings";
import { Button } from "../components/ui/Button";
import { capabilities } from "../lib/capabilities";
import { setDeviceSignedOut } from "../lib/device-sign-in";
import { loadApp } from "../lib/load-app";
import { RemoteAccessComputer } from "./RemoteAccessComputer";
import "./RemoteAccess.css";

/** `/settings/remote-access`: the setup page on the computer, or one fact and one action on a signed-in device. */
export function RemoteAccess() {
  return (
    <Switch fallback={<Navigate href="/settings/general" />}>
      <Match when={capabilities.remoteAccess === "computer"}><RemoteAccessComputer /></Match>
      <Match when={capabilities.remoteAccess === "device"}><RemoteAccessDevice /></Match>
    </Switch>
  );
}

function RemoteAccessDevice() {
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  async function signOut() {
    setBusy(true);
    setFailed(false);
    try {
      if (capabilities.multiUser) {
        // The device holds a normal session of the account.
        const { error } = await signOutAccount();
        if (error) throw new Error(error.message);
        loadApp("login");
      } else {
        await signOutDevice();
        setDeviceSignedOut(true);
      }
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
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
  );
}
