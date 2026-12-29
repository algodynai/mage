import { useNavigate } from "@solidjs/router";
import { Match, Switch, createSignal, onCleanup, onMount } from "solid-js";
import { postSignIn } from "../api/remote-access";
import { AccessPage, AccessWait } from "../components/AccessPage";
import { DeviceNotSignedIn, type NotSignedIn } from "../components/DeviceNotSignedIn";
import { Button } from "../components/ui/Button";
import { configuredPlatformName, reloadCapabilities } from "../lib/capabilities";
import { setDeviceSignedOut } from "../lib/device-sign-in";
import { loadApp } from "../lib/load-app";

/**
 * `/sign-in#<secret>`: a one-time link signs this device in with no button. The secret leaves the address bar
 * at once and stays in memory only.
 */
export function SignIn() {
  const navigate = useNavigate();
  const [view, setView] = createSignal<"wait" | "unreachable" | NotSignedIn>("wait");
  let secret = "";
  // A newer link ends the work on an older one.
  let latest = 0;

  const goHome = () => navigate("/", { replace: true });

  async function signIn() {
    const run = ++latest;
    setView("wait");
    setDeviceSignedOut(false);

    let signedIn = false;
    let multiUser = false;
    try {
      const read = await reloadCapabilities();
      if (run !== latest) return;
      // An older read that ended late does not count against this answer.
      setDeviceSignedOut(false);
      multiUser = read.multiUser === true;
      // The computer: nothing is sent, so the link stays usable for a device.
      // A multi-user gateway decides from the link and the session of this browser.
      if (!multiUser && read.remoteAccess !== "device") return goHome();
      signedIn = !multiUser;
    } catch (error) {
      if (run !== latest) return;
      // Only the answer of this attempt counts: an older read can end late.
      if (!(error as { notSignedIn?: boolean }).notSignedIn) return setView("unreachable");
    }
    if (!secret) return signedIn || multiUser ? goHome() : setView("no-link");

    const response = await postSignIn(secret).catch(() => undefined);
    if (run !== latest) return;
    if (!response || response.status >= 500) return setView("unreachable");
    secret = "";
    if (signedIn) return goHome();
    // A full load, so that no data of an earlier user stays.
    if (response.ok && multiUser) return loadApp();
    // The next read says that the device is in, and goes home.
    if (response.ok) return signIn();
    const { error } = await response.json().catch(() => ({})) as { error?: string };
    setView(error === "link_used" ? "used" : error === "link_expired" ? "expired" : "no-link");
  }

  function open() {
    const fragment = window.location.hash.slice(1);
    if (fragment) {
      secret = fragment;
      history.replaceState(history.state, "", window.location.pathname + window.location.search);
    }
    void signIn();
  }

  onMount(() => {
    open();
    // A new link in this tab changes only the fragment, so the page does not load again.
    const openNewLink = () => { if (window.location.hash.length > 1) open(); };
    window.addEventListener("hashchange", openNewLink);
    onCleanup(() => {
      latest++;
      window.removeEventListener("hashchange", openNewLink);
    });
  });

  return (
    <Switch>
      <Match when={view() === "wait"}>
        <AccessWait message="Signing in…" />
      </Match>
      <Match when={view() === "unreachable"}>
        <AccessPage title={`Couldn’t reach ${configuredPlatformName()} on your computer.`}>
          <Button variant="primary" size="lg" onClick={() => void signIn()}>Try again</Button>
        </AccessPage>
      </Match>
      <Match when={view() !== "wait" && view() !== "unreachable"}>
        <DeviceNotSignedIn reason={view() as NotSignedIn} />
      </Match>
    </Switch>
  );
}
