import type { ElementNode } from "@openuidev/lang-core";
import { createRendererRuntime, rendersSame } from "@openuidev/lang-core/runtime";
import { createEffect, createMemo, createSignal, ErrorBoundary, For, on, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { childElements, countParts, drawableProgram, keyedChildren, lostParts, movedPlaces } from "@mage/shared/ui-block";
import type { Answered, AnswerValues } from "@mage/shared/types";
import { buttonSentence } from "@mage/shared/ui-values";
import { Icon } from "../../ui/Icon";
import { uiLibrary } from "@mage/shared/ui-catalog";
import { ValuesContext, type Values } from "./control-state";
import { drawnComponents } from "./drawn-components";
import "./drawn-block.css";
import { DrawingNote, FallbackNote, PartialNote } from "./drawn-notes";
import { OpenStateContext, type Answering, type OpenState } from "./open-state";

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

/** Whether the block has a button that can answer, with the values that were sent. */
function hasButton(program: string, sent: AnswerValues): boolean {
  const runtime = createRendererRuntime({ library: uiLibrary, callbacks: () => ({ onError: () => {} }), initialState: () => sent });
  runtime.mount();
  runtime.render(program, false);
  runtime.commit();
  const root = runtime.render(program, false).tree.root;
  runtime.unmount();
  const button = (element: ElementNode): boolean => {
    if (element.typeName !== "Button") return childElements(element).some(button);
    try {
      buttonSentence(element.props);
      return true;
    } catch {
      return false;
    }
  };
  return !!root && button(root);
}

type BlockProps = {
  source: string; closed: boolean; live: boolean; controls?: boolean; memory?: OpenState; answer?: Answering;
};

/** The line that an answered block folds to. It opens the page with the saved values. */
function AnsweredPage(props: BlockProps & { record: Answered }) {
  const key = () => `${props.memory?.block}answered`;
  const [open, setOpen] = createSignal(!!props.memory?.disclosures.get(key()));
  let line!: HTMLButtonElement;
  onMount(() => queueMicrotask(() => {
    if (props.answer?.takeFocus(props.memory?.block ?? "")) line.focus();
  }));
  const toggle = () => {
    props.memory?.disclosures.set(key(), !open());
    setOpen(!open());
  };
  return <>
    <button ref={line} type="button" class="g-answered" aria-expanded={open()} onClick={toggle}>
      <Icon name="check" size={15} aria-hidden="true" />
      <b>You answered</b>
      <span>{open() ? "Hide the page" : "Show the page"}</span>
      <Icon name="chevron-down" size={14} aria-hidden="true" />
    </button>
    <Show when={open()}>
      <div class="g-locked">
        <Block {...props} controls={false} saved={props.record.values}
          memory={props.memory && { disclosures: props.memory.disclosures, block: props.memory.block }} />
      </div>
    </Show>
  </>;
}

/** Draws the source of one `openui-lang` block. */
export default function DrawnBlock(props: BlockProps) {
  const answered = createMemo(() => {
    const record = props.answer?.record();
    if (!record || props.live) return;
    const block = drawableProgram(props.source, { live: false, closed: props.closed });
    return block && hasButton(block.program, record.values) ? record : undefined;
  });
  return <Show when={answered()} keyed fallback={<Block {...props} />}>
    {(record) => <AnsweredPage {...props} record={record} />}
  </Show>;
}

/** One drawing of the source. `saved` gives the variables the values of an answer. */
function Block(props: BlockProps & { saved?: AnswerValues }) {
  const saved = props.saved;
  // Without an error callback the runtime writes to the console. It gets no tool provider.
  const runtime = createRendererRuntime({
    library: uiLibrary, callbacks: () => ({ onError: () => {} }), initialState: saved && (() => saved),
  });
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
    enabled: () => !!props.controls && !props.answer?.pending(),
    button: {
      off: () => !props.controls || !props.answer?.open() || props.answer.pending(),
      error: (path) => props.answer?.error(`${props.memory?.block}${path}`),
      press: (path, sentence) => {
        // Every variable of the store, also one that no control changed.
        const pressed = Object.entries(store?.getSnapshot() ?? {}).filter(([name]) => name.startsWith("$"));
        props.answer?.press(`${props.memory?.block}${path}`, sentence, Object.fromEntries(pressed) as AnswerValues);
      },
    },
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
