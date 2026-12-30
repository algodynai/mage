/* Where a thread page is: its agent or room, as a link to it, then its title. Shown with "Show threads as tabs" off. */
import { A } from "@solidjs/router";
import { Show, type JSX } from "solid-js";
import "./ThreadCrumb.css";

export function ThreadCrumb(props: {
  href: string;
  face: JSX.Element;
  name: string;
  gateway?: string;
  title: string;
  /** Goes to the agent or room. It also leaves a draft, which is on the page of the agent or room. */
  leave: () => void;
}) {
  return (
    <div class="thread-crumb">
      <A class="thread-crumb-owner" href={props.href} title={props.name} onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        props.leave();
      }}>
        {props.face}
        <span class="thread-crumb-name">{props.name}</span>
        <Show when={props.gateway}>{(gateway) => <span class="thread-crumb-gateway">{"@" + gateway()}</span>}</Show>
      </A>
      <span class="thread-crumb-slash" aria-hidden="true">/</span>
      <h1 class="thread-crumb-title">{props.title}</h1>
    </div>
  );
}
