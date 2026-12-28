import { Show } from "solid-js";
import { configuredPlatformName } from "../lib/capabilities";
import { AccessPage } from "./AccessPage";
import "./DeviceNotSignedIn.css";

/** Why the device is not signed in. */
export type NotSignedIn = "no-link" | "used" | "expired";

const texts: Record<NotSignedIn, { title: string; lead: string }> = {
  "no-link": { title: "This device isn’t signed in", lead: "Get a QR code or a link from your computer." },
  used: { title: "This link was already used", lead: "Each link signs in one device, once." },
  expired: { title: "This link expired", lead: "Each link works for 10 minutes." },
};

/** Says how to get a new sign-in link. There is nothing to press: the next link comes from the computer. */
export function DeviceNotSignedIn(props: { reason?: NotSignedIn }) {
  const text = () => texts[props.reason ?? "no-link"];
  return (
    <AccessPage title={text().title} class="device-sign-in">
      <p class="device-sign-in__lead">{text().lead}</p>
      <ol class="device-sign-in__steps">
        <li>Open {configuredPlatformName()} on your computer.</li>
        <li>Go to <b>Settings › Remote access</b> and click <b>Show QR code</b>.</li>
        <li>Scan it with this device, or open its link here.</li>
      </ol>
      <Show when={props.reason === "used"}>
        <p class="device-sign-in__note">Wasn’t you? Click <b>Sign out all devices</b> on the same page.</p>
      </Show>
    </AccessPage>
  );
}
