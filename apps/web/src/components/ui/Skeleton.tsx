import { For } from "solid-js";
import "./Skeleton.css";

const widths = [[22, 78], [30, 64], [18, 70]] as const;

/** Rows of two grey bars while a page loads. The bars stop pulsing for people who prefer reduced motion. */
export function Skeleton(props: { rows?: number }) {
  return <div class="ui-skeleton" role="status" aria-label="Loading">
    <For each={Array.from({ length: props.rows ?? 3 }, (_, row) => widths[row % widths.length]!)}>{([short, long]) =>
      <div class="ui-skeleton-row"><i style={{ width: `${short}%` }} /><i style={{ width: `${long}%` }} /></div>
    }</For>
  </div>;
}
