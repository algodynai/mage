import { Show, type JSX } from "solid-js";
import "./PageHeader.css";

/** A page's title, an optional lead line under it and optional actions at the top right. */
export function PageHeader(props: { title: JSX.Element; lead?: JSX.Element; actions?: JSX.Element }) {
  return <header class="ui-page-header">
    <div class="ui-page-header-text">
      <h1>{props.title}</h1>
      <Show when={props.lead}><p class="ui-page-header-lead">{props.lead}</p></Show>
    </div>
    <Show when={props.actions}><div class="ui-page-header-actions">{props.actions}</div></Show>
  </header>;
}
