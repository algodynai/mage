import { Show } from "solid-js";
import { providersPageAvailable } from "../../lib/capabilities";
import { OpenProvidersLink } from "../OpenProvidersLink";
import { Icon } from "../ui/Icon";
import "./LoginFailureRow.css";

/** A reply that failed on a login. `providersLink`: this chat can send the user to Settings > Providers. */
export function LoginFailureRow(props: { text: string; providersLink?: boolean }) {
  return <div class="message assistant system-message no-anim login-failure" role="status">
    <Icon name="circle-alert" aria-hidden="true" />
    <span class="login-failure-text">{props.text}</span>
    <Show when={props.providersLink && providersPageAvailable()}><OpenProvidersLink /></Show>
  </div>;
}
