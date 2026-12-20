import { For } from "solid-js";
import "./Skeleton.css";

const widths = [[22, 78], [30, 64], [18, 70]] as const;
const avatarWidths = [[40, 70], [55, 60], [35, 80]] as const;

/**
 * Rows of two grey bars while a page loads. `avatar` draws each row as a round avatar with two bars beside it
 * (the page lays the rows out through `class`). The bars stop pulsing for people who prefer reduced motion.
 */
export function Skeleton(props: { rows?: number; avatar?: boolean; label?: string; class?: string; barsPerRow?: number }) {
  const table = () => props.avatar ? avatarWidths : widths;
  return <div class={`ui-skeleton${props.avatar ? " ui-skeleton--avatar" : ""}${props.class ? ` ${props.class}` : ""}`} role="status" aria-label={props.label ?? "Loading"}>
    <For each={Array.from({ length: props.rows ?? 3 }, (_, row) => table()[row % table().length]!)}>{([short, long]) =>
      <div class="ui-skeleton-row">
        {props.avatar ? <i class="ui-skeleton-circle" /> : null}
        {props.barsPerRow === undefined
          ? <><i style={{ width: `${short}%` }} /><i style={{ width: `${long}%` }} /></>
          : <For each={Array.from({ length: props.barsPerRow })}>{() => <i />}</For>}
      </div>
    }</For>
  </div>;
}
