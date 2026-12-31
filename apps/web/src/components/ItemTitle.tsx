/* The name part of the header of an extension item: its tile, its title and its linked gateway. */
import { Show } from "solid-js";
import { Icon, type IconName } from "./ui/Icon";
import "./ItemTitle.css";

export function ItemTitle(props: { icon: IconName; title: string; gateway?: string }) {
  return <>
    <span class="item-tile" aria-hidden="true"><Icon name={props.icon} /></span>
    <h1>{props.title}</h1>
    <Show when={props.gateway}><span class="item-gateway">{"@" + props.gateway}</span></Show>
  </>;
}
