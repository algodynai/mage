import type { ElementNode } from "@openuidev/lang-core";
import { createRendererRuntime, rendersSame } from "@openuidev/lang-core/runtime";
import { createEffect, createMemo, createSignal, ErrorBoundary, For, on, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { countParts, drawableProgram, keyedChildren, lostParts, movedPlaces } from "@mage/shared/ui-block";
import { uiLibrary } from "@mage/shared/ui-catalog";
import { ValuesContext, type Values } from "./control-state";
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
    <Dynamic component={drawnComponents[element().typeName]} typeName={element().typeName} props={element().props} live={props.live} complete={props.complete} path={props.path}
      moved={props.moved(element())}>
      <For each={[...children().keys()]}>{(key) => <Show when={children().get(key)}>{(child) =>
        <DrawnElement element={child()} path={`${props.path}/${key}`} live={props.live} complete={props.complete} failed={props.failed}
          moved={props.moved} />
      }</Show>}</For>
    </Dynamic>
  </ErrorBoundary>;
}

/** Draws the source of one `openui-lang` block. */
export default function DrawnBlock(props: { source: string; closed: boolean; live: boolean; controls?: boolean; memory?: OpenState }) {
  // Without an error callback the runtime writes to the console. It gets no tool provider.
  const runtime = createRendererRuntime({ library: uiLibrary, callbacks: () => ({ onError: () => {} }) });
  const [epoch, setEpoch] = createSignal(0);
  onCleanup(runtime.subscribe(() => setEpoch((count) => count + 1)));
  runtime.mount();
  onCleanup(() => runtime.unmount());
  const [failed, setFailed] = createSignal(0);
  const drawable = createMemo(() => drawableProgram(props.source, { live: props.live, closed: props.closed }));
  const kept = () => props.memory?.values;
  const key = (variable: string) => `${props.memory?.block}:${variable}`;
  // The count of corrections stays with the values, so a remount does not correct one again.
  const counts: Pick<Values, "changes" | "corrected"> = (kept()?.get(key("#counts")) as typeof counts | undefined)
    ?? { changes: 0, corrected: new Map() };
  kept()?.set(key("#counts"), counts);
  let restored = false;
  let store: ReturnType<typeof runtime.render>["view"]["store"] | undefined;
  const drawing = createMemo(() => {
    const block = drawable();
    if (!block) return null;
    epoch();
    // The store gets the start values at `commit`, so only the render after it has the right values.
    const { view } = runtime.render(block.program, props.live);
    store = view.store;
    runtime.commit();
    if (!restored) {
      restored = true;
      for (const [name, value] of kept() ?? []) {
        if (name.startsWith(key("$"))) view.store.set(name.slice(key("").length), value);
      }
    }
    const root = runtime.render(block.program, props.live).tree.root;
    const parts = root ? countParts(root) : 0;
    const meta = runtime.getParseResult()?.meta;
    return root && parts ? { root, parts, lost: block.lost || lostParts(meta), moved: movedPlaces(meta) } : null;
  });
  const write = (variable: string, value: unknown) => {
    store?.set(variable, value);
    kept()?.set(key(variable), value);
  };
  const values: Values = {
    read: (variable) => {
      epoch();
      return store?.get(variable);
    },
    write,
    change: (variable, value) => {
      counts.changes++;
      write(variable, value);
    },
    enabled: () => !!props.controls,
    get changes() { return counts.changes; },
    corrected: counts.corrected,
  };
  return <Show when={drawing()} fallback={<Show when={props.live && drawable()} fallback={<FallbackNote />}><DrawingNote /></Show>}>
    {(current) => {
      const nothingLeft = () => failed() >= current().parts;
      return <>
        <div class="drawn-block" hidden={nothingLeft()}>
          <OpenStateContext.Provider value={props.memory}>
            <ValuesContext.Provider value={values}>
              <DrawnElement element={current().root} path="root" live={props.live} complete={props.closed || !props.live} moved={current().moved}
                failed={(change) => setFailed((count) => count + change)} />
            </ValuesContext.Provider>
          </OpenStateContext.Provider>
          <Show when={!props.live && !nothingLeft() && (current().lost || failed() > 0)}><PartialNote /></Show>
        </div>
        <Show when={nothingLeft()}><Show when={props.live} fallback={<FallbackNote />}><DrawingNote /></Show></Show>
      </>;
    }}
  </Show>;
}
