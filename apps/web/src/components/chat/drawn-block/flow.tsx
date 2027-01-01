import { createEffect, createMemo, createResource, createSignal, createUniqueId, For, Index, onCleanup, onMount, Show, Suspense } from "solid-js";
import { flowParts } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";
import { DrawingNote } from "./drawn-notes";
import type { FlowLayout } from "./flow-layout";

type Parts = ReturnType<typeof flowParts>;
type LayoutFlow = typeof import("./flow-layout").layoutFlow;

/** Draws when the block is complete: each new link can move all parts. */
export function Flow(component: DrawnProps) {
  return <Show when={component.complete} fallback={<DrawingNote />}>{(_) => {
    const parts = createMemo(() => flowParts(component.props, component.moved));
    // The layout library loads with the first Flow.
    const [layout] = createResource(() => import("./flow-layout"));
    return <Suspense fallback={<DrawingNote />}>
      <Show when={layout()}>{(module) => <Drawing parts={parts()} layout={module().layoutFlow} />}</Show>
    </Suspense>;
  }}</Show>;
}

const size = (element: HTMLElement) => ({ width: element.offsetWidth, height: element.offsetHeight });

/** The parts and labels are text of the page, so that CSS wraps them. The layout reads their sizes and places them. */
function Drawing(props: { parts: Parts; layout: LayoutFlow }) {
  let box!: HTMLDivElement;
  const nodes: HTMLDivElement[] = [];
  const labels: HTMLSpanElement[] = [];
  const arrow = `arrow-${createUniqueId()}`;
  const [width, setWidth] = createSignal(0);
  const [placed, setPlaced] = createSignal<FlowLayout>();
  onMount(() => {
    if (typeof ResizeObserver === "undefined") return;
    // Only the width: a new height must not start the layout again.
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  });
  createEffect(() => {
    // A closed Details has no width.
    if (!width()) return;
    setPlaced(props.layout({
      nodes: props.parts.nodes.map((node, index) => ({ id: node.id, ...size(nodes[index]) })),
      links: props.parts.links.map((link, index) => ({ ...link, label: link.label ? size(labels[index]) : undefined })),
    }, width()));
  });
  const names = createMemo(() => new Map(props.parts.nodes.map((node) => [node.id, node.label])));
  const at = (place: { x: number; y: number } | undefined) => place && { left: `${place.x}px`, top: `${place.y}px` };
  return <>
    <div class="g-flow" ref={box}>
      <div class="g-flow-in" classList={{ placed: !!placed() }}
        style={placed() && { width: `${placed()!.width}px`, height: `${placed()!.height}px` }}>
        <svg aria-hidden="true" width={placed()?.width ?? 0} height={placed()?.height ?? 0}>
          <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M1 1L7 4L1 7" />
          </marker>
          <For each={placed()?.links}>{(link, index) => <path classList={{ back: !!props.parts.links[index()]?.back }}
            d={link.path} marker-end={`url(#${arrow})`} />}</For>
        </svg>
        <Index each={props.parts.links}>{(link, index) => <Show when={link().label}>
          <span class="g-link-label" aria-hidden="true" ref={(element) => { labels[index] = element; }}
            style={at(placed()?.links[index]?.label)}>{link().label}</span>
        </Show>}</Index>
        <Index each={props.parts.nodes}>{(node, index) => <div class="g-node" classList={{ main: node().main }}
          ref={(element) => { nodes[index] = element; }} style={at(placed()?.nodes[index])}>
          <strong>{node().label}</strong>
          <Show when={node().detail}><small>{node().detail}</small></Show>
        </div>}</Index>
      </div>
    </div>
    <Show when={props.parts.links.length}>
      <ul class="g-hidden">
        <Index each={props.parts.links}>{(link) => <li>
          {names().get(link().from)} to {names().get(link().to)}{link().label && `: ${link().label}`}
        </li>}</Index>
      </ul>
    </Show>
  </>;
}
