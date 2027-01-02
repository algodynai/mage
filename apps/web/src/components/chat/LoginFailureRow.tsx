import { children, Show, type JSX } from "solid-js";
import { canFixLogins, configuredPlatformName, providersPageAvailable } from "../../lib/capabilities";
import { OpenProvidersLink } from "../OpenProvidersLink";
import { Icon } from "../ui/Icon";
import "./LoginFailureRow.css";

/** The stored text speaks to who can fix the login. Another viewer reads who that is. */
function forViewer(text: string, saved?: boolean) {
  if (canFixLogins()) return text;
  // With nothing saved, ChatGPT has the text of a sign-in: only a saved one is named as a subscription.
  const subscription = saved ? /can’t use your (Claude|ChatGPT) subscription\./.exec(text)?.[1] : undefined;
  const name = configuredPlatformName();
  return subscription
    ? `${name} can’t use its ${subscription} subscription. Ask a superadmin to sign in again, or pick another model.`
    : `${name} can’t use its model login. Ask a superadmin to fix it, or pick another model.`;
}

/** A reply that failed on a login, with its time. `providersLink`: this chat can send the user to Settings > Providers. */
export function LoginFailureRow(props: { text: string; subscription?: boolean; providersLink?: boolean; time?: JSX.Element }) {
  const row = () => <div class="message assistant system-message no-anim login-failure" role="status">
    <Icon name="circle-alert" aria-hidden="true" />
    <span class="login-failure-text">{forViewer(props.text, props.subscription)}</span>
    <Show when={props.providersLink && providersPageAvailable()}><OpenProvidersLink /></Show>
  </div>;
  // Each read of a JSX prop builds it again.
  const time = children(() => props.time);
  // One list entry, so the list gap does not part the time from its row.
  return <Show when={time()} fallback={row()}>
    <div class="login-failure-turn">{row()}{time()}</div>
  </Show>;
}
