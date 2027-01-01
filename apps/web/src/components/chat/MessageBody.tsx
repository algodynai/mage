import { withoutCutFence } from "@mage/shared/ui-fence";
import { createRenderEffect, createSignal, ErrorBoundary, lazy, on, onCleanup, Suspense, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { renderMarkdownBlocks, renderMarkdownCached, type MarkdownBlock, type VisualSource } from "../../lib/markdown";
import { DrawingNote, FallbackNote } from "./drawn-block/drawn-notes";
import type { Answering, OpenState } from "./drawn-block/open-state";
import "./message-body.css";

/** The renderer and its parser load with the first drawn block. */
const DrawnBlock = lazy(() => import("./drawn-block/DrawnBlock"));

/** Turns the drawing of `openui-lang` fences on. */
export type Drawing = {
  /** The run still writes this text. */
  live: boolean;
  /** The controls of a block work. Without it, they show their start values and are off. */
  controls?: boolean;
  /** Lets the `Button` of a block answer this reply. */
  answer?: Answering;
  /** Keeps the values of the controls when the message mounts again. */
  values?: Map<string, unknown>;
  /** Keeps each open Details when the message mounts again. */
  disclosures?: Map<string, boolean>;
  /** The place of this text among the text parts of one reply, which share `disclosures`. */
  textPart?: number;
};

type Options = Parameters<typeof renderMarkdownCached>[1];
/** Draws one text part of a message in place of the Markdown path. */
type RenderText = (text: () => string) => JSX.Element;
/** One part of a message: a Markdown block, a drawn block, or with `renderText` a run of text. */
type Part = MarkdownBlock & { text?: string };
type Host = { element: HTMLElement; kind: "visual" | "text"; update: (part: Part, live: boolean, controls: boolean) => void; dispose: () => void };
type ShownBlock = Part & { nodes: ChildNode[]; host?: Host };

const hasVisualFence = (text: string) => text.includes("openui-lang");

function mountVisual(visual: VisualSource, live: boolean, controls: boolean, memory?: OpenState, answer?: Answering): Host {
  const element = document.createElement("div");
  element.className = "message-visual";
  const [state, setState] = createSignal({ visual, live, controls });
  // Its own Suspense, so the first load of the chunk does not blank the chat.
  const dispose = render(() => <ErrorBoundary fallback={<FallbackNote />}>
    <Suspense fallback={<DrawingNote />}>
      <DrawnBlock source={state().visual.code} closed={state().visual.closed} live={state().live} controls={state().controls}
        memory={memory} answer={answer} />
    </Suspense>
  </ErrorBoundary>, element);
  return { element, dispose, kind: "visual", update: (part, running, on) => setState({ visual: part.visual!, live: running, controls: on }) };
}

function mountText(text: string, renderText: RenderText): Host {
  const element = document.createElement("div");
  element.className = "message-text-part";
  const [current, setCurrent] = createSignal(text);
  const dispose = render(() => renderText(current), element);
  return { element, dispose, kind: "text", update: (part) => setCurrent(part.text!) };
}

/** Joins the Markdown blocks between two drawn blocks into one text part. */
function textParts(blocks: MarkdownBlock[]): Part[] {
  const parts: Part[] = [];
  for (const block of blocks) {
    const last = parts.at(-1);
    if (block.visual) parts.push(block);
    else if (last?.text !== undefined) last.text += block.raw;
    else parts.push({ source: "", html: "", text: block.raw });
  }
  return parts;
}

/** Replaces only the blocks that changed, so a selection, a pressed copy button or a drawn block in the others survives. */
function updateBlocks(element: HTMLElement, shown: ShownBlock[], next: Part[], drawing?: Drawing, renderText?: RenderText): ShownBlock[] {
  const live = !!drawing?.live;
  const disclosures = drawing?.disclosures;
  const controls = !!drawing?.controls;
  let visuals = 0;
  let cursor = element.firstChild;
  const discard = (old: ShownBlock) => {
    old.host?.dispose();
    old.nodes.forEach((node) => node.remove());
  };
  const result = next.map((block, index): ShownBlock => {
    const old = shown[index];
    cursor = old?.nodes.length ? old.nodes.at(-1)!.nextSibling : cursor;
    const kind = block.visual ? "visual" : block.text !== undefined ? "text" : undefined;
    if (kind) {
      const memory = kind === "visual" && disclosures ? { disclosures, values: drawing?.values, block: `text:${drawing?.textPart ?? 0}:visual:${visuals++}:` } : undefined;
      if (old?.host?.kind === kind) {
        old.host.update(block, live, controls);
        return { ...block, nodes: old.nodes, host: old.host };
      }
      const host = kind === "visual" ? mountVisual(block.visual!, live, controls, memory, drawing?.answer) : mountText(block.text!, renderText!);
      element.insertBefore(host.element, cursor);
      if (old) discard(old);
      return { ...block, nodes: [host.element], host };
    }
    if (old && !old.host && old.html === block.html) return { ...block, nodes: old.nodes };
    const template = document.createElement("template");
    template.innerHTML = block.html;
    const nodes = [...template.content.childNodes];
    element.insertBefore(template.content, cursor);
    if (old) discard(old);
    return { ...block, nodes };
  });
  shown.slice(next.length).forEach(discard);
  return result;
}

/** One message of Markdown text. With `drawing`, its `openui-lang` fences are drawn in their place. */
export function MessageBody(props: { text: string; class: string; options?: Options; drawing?: Drawing; renderText?: RenderText }) {
  const follow = (element: HTMLElement) => {
    let blocks: ShownBlock[] | undefined;
    let parsed: MarkdownBlock[] = [];
    onCleanup(() => blocks?.forEach((block) => block.host?.dispose()));
    createRenderEffect(on([() => props.text, () => props.drawing?.live, () => props.drawing?.controls], ([text, live], previous) => {
      const whole = !props.renderText && !(props.drawing && (live || hasVisualFence(text)));
      // Most messages never change. Split into blocks only when the text starts to grow, is live or holds a drawing.
      if (!blocks && whole) {
        if (previous === undefined) {
          element.innerHTML = renderMarkdownCached(text, props.options);
          return;
        }
        if (previous[0] === text) return;
      }
      if (!blocks) element.replaceChildren();
      const options = { ...props.options, visualFences: !!props.drawing, keepRaw: !!props.renderText };
      parsed = renderMarkdownBlocks(live ? withoutCutFence(text) : text, options, parsed);
      blocks = updateBlocks(element, blocks ?? [], props.renderText ? textParts(parsed) : parsed, props.drawing, props.renderText);
    }));
  };
  return <div class={props.class} ref={follow} />;
}
