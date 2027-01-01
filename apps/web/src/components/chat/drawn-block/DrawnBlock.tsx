import type { ElementNode } from "@openuidev/lang-core";
import { createRendererRuntime, rendersSame } from "@openuidev/lang-core/runtime";
import { createEffect, createMemo, createSignal, ErrorBoundary, For, on, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { countParts, drawableProgram, keyedChildren, lostParts, movedPlaces } from "@mage/shared/ui-block";
import { uiLibrary } from "@mage/shared/ui-catalog";
import { drawnComponents } from "./drawn-components";
import "./drawn-block.css";
import { DrawingNote, FallbackNote, PartialNote } from "./drawn-notes";
import { OpenStateContext, type OpenState } from "./open-state";

type Failures = (change: number) => void;

/** A component that cannot draw leaves its place empty. It tries again when its props change. */
function LeftOut(props: { element: ElementNode; retry: () => void; failed: Failures }) {
  onMount(() => props.failed(1));
  onCleanup(() => props.failed(-1));
  createEffect(on(() => props.element, () => props.retry(), { defer: true }));
  return null;
}

function DrawnElement(props: {
  element: ElementNode; path: string; live: boolean; complete: boolean; failed: Failures; moved: (element: ElementNode) => boolean;
}) {
  // An unchanged part keeps its object, so nothing in it updates while later parts arrive.
  const element = createMemo(() => props.element, undefined, { equals: rendersSame });
  const children = createMemo(() => keyedChildren(element()));
  return <ErrorBoundary fallback={(_error, retry) => <LeftOut element={element()} retry={retry} failed={props.failed} />}>
    <Dynamic component={drawnComponents[element().typeName]} props={element().props} live={props.live} complete={props.complete} path={props.path}
      moved={props.moved(element())}>
      <For each={[...children().keys()]}>{(key) => <Show when={children().get(key)}>{(child) =>
        <DrawnElement element={child()} path={`${props.path}/${key}`} live={props.live} complete={props.complete} failed={props.failed}
          moved={props.moved} />
      }</Show>}</For>
    </Dynamic>
  </ErrorBoundary>;
}

/** Draws the source of one `openui-lang` block. */
export default function DrawnBlock(props: { source: string; closed: boolean; live: boolean; memory?: OpenState }) {
  const runtime = createRendererRuntime({ library: uiLibrary });
  const [failed, setFailed] = createSignal(0);
  const drawable = createMemo(() => drawableProgram(props.source, { live: props.live, closed: props.closed }));
  const drawing = createMemo(() => {
    const block = drawable();
    if (!block) return null;
    const root = runtime.render(block.program, props.live).tree.root;
    const parts = root ? countParts(root) : 0;
    const meta = runtime.getParseResult()?.meta;
    return root && parts ? { root, parts, lost: block.lost || lostParts(meta), moved: movedPlaces(meta) } : null;
  });
  return <Show when={drawing()} fallback={<Show when={props.live && drawable()} fallback={<FallbackNote />}><DrawingNote /></Show>}>
    {(current) => {
      const nothingLeft = () => failed() >= current().parts;
      return <>
        <div class="drawn-block" hidden={nothingLeft()}>
          <OpenStateContext.Provider value={props.memory}>
            <DrawnElement element={current().root} path="root" live={props.live} complete={props.closed || !props.live} moved={current().moved}
              failed={(change) => setFailed((count) => count + change)} />
          </OpenStateContext.Provider>
          <Show when={!props.live && !nothingLeft() && (current().lost || failed() > 0)}><PartialNote /></Show>
        </div>
        <Show when={nothingLeft()}><Show when={props.live} fallback={<FallbackNote />}><DrawingNote /></Show></Show>
      </>;
    }}
  </Show>;
}
