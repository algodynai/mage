import { Show, type JSX } from "solid-js";
import { Icon, type IconName } from "./Icon";
import "./StatusWord.css";

/** A state in words with an icon: "Signed in", "Not installed". The word carries the meaning, the color only the tone. */
export function StatusWord(props: { tone: "ok" | "bad" | "warn" | "mute"; icon?: IconName; title?: string; children: JSX.Element }) {
  return <span class="ui-status-word" data-tone={props.tone} title={props.title}>
    <Show when={props.icon}>{(icon) => <Icon name={icon()} aria-hidden="true" />}</Show>
    {props.children}
  </span>;
}
