import { A } from "@solidjs/router";
import { Show, createContext, onCleanup, useContext, type JSX } from "solid-js";
import { useIsPhone } from "../../lib/viewport";
import { Icon } from "../ui/Icon";
import { PageHeader } from "../ui/PageHeader";
import "./settings.css";

/** How a page tells the Settings frame it draws its own "← Settings" link, so the frame does not add a second. */
export const SettingsFrameContext = createContext<{ claimBackLink(): () => void }>();

export function SettingsBackLink() {
  return <A class="settings-back" href="/settings"><Icon name="arrow-left" aria-hidden="true" />Settings</A>;
}

/**
 * The column every Settings page sits in: 760 px wide, centred, with the "← Settings" link above the header on a
 * phone. Without a `title` the page draws no header.
 */
export function SettingsPage(props: { title?: string; account?: boolean; surface?: boolean; lead?: JSX.Element; actions?: JSX.Element; children?: JSX.Element }) {
  const phone = useIsPhone();
  const release = useContext(SettingsFrameContext)?.claimBackLink();
  onCleanup(() => release?.());
  return <main class="settings-page" classList={{ "settings-page--account": props.account, "settings-page--surface": props.surface }} aria-label={props.title}>
    <Show when={phone()}><SettingsBackLink /></Show>
    <Show when={props.title}>{(title) => <PageHeader title={title()} lead={props.lead} actions={props.actions} />}</Show>
    {props.children}
  </main>;
}
