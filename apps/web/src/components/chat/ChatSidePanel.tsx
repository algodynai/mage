import { createEffect, createSignal, on, onCleanup, onMount, type JSX } from "solid-js";
import { captureFeedScroll } from "./feed-scroll";
import "./styles/durable-side-panel.css";

export function canSplitPanel(rowWidth: number): boolean {
  return window.innerWidth > 768 && rowWidth >= 726;
}

/**
 * While the panel edge moves, the parts of the transcript that are out of view keep their size, so a frame
 * lays out and paints the visible part only. The result gives all of them their new size, around the row in view.
 */
function holdHiddenRows(container: HTMLElement): () => void {
  const held = Array.from(container.querySelectorAll<HTMLElement>(".messages"), (scroller) => {
    const view = scroller.getBoundingClientRect();
    const hidden = (elements: Iterable<Element>): { element: HTMLElement; height: number }[] => [...elements].flatMap((element) => {
      if (!(element instanceof HTMLElement)) return [];
      const { top, bottom, height } = element.getBoundingClientRect();
      if (bottom > view.top - 500 && top < view.bottom + 500) {
        // One answer can be many screens long.
        return element.matches(".markdown-content > *") ? [] : hidden(element.querySelectorAll(".markdown-content > *"));
      }
      const style = getComputedStyle(element);
      const edges = [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth];
      return [{ element, height: edges.reduce((rest, edge) => rest - (parseFloat(edge) || 0), height) }];
    });
    return { scroller, parts: hidden(scroller.children) };
  });
  for (const { parts } of held) for (const { element, height } of parts) {
    element.style.contentVisibility = "auto";
    element.style.containIntrinsicHeight = `${height}px`;
  }
  return () => {
    for (const { scroller, parts } of held) {
      const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
      const restore = captureFeedScroll(scroller);
      for (const { element } of parts) {
        element.style.contentVisibility = "";
        element.style.containIntrinsicHeight = "";
      }
      if (atBottom) scroller.scrollTop = scroller.scrollHeight;
      else restore?.();
    }
  };
}

const MIN_PANEL_WIDTH = 320;
const PANEL_GAP = 6;

export function canOpenProjectPanel(rowWidth: number): boolean {
  return canSplitPanel(rowWidth) && rowWidth >= 480 + MIN_PANEL_WIDTH + PANEL_GAP;
}

export function ChatSidePanel(props: { children: JSX.Element; durableShell?: boolean; phoneStage?: boolean; label?: string; defaultWidth?: number; keepConversation?: boolean; project?: boolean;
  /** Says if the panel covers its row instead of sharing it. */
  onOverlay?: (overlay: boolean) => void }) {
  let panel!: HTMLElement;
  const [width, setWidth] = createSignal(0);
  const [overlay, setOverlay] = createSignal(false);
  const [available, setAvailable] = createSignal(0);
  const [phoneWindow, setPhoneWindow] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const compactSplit = () => overlay() && props.keepConversation && !props.phoneStage;
  let resized = false;
  let drag: { right: number; release: () => void } | undefined;
  const endDrag = () => {
    drag?.release();
    drag = undefined;
    setDragging(false);
  };
  onCleanup(endDrag);
  const maxWidth = () => Math.max(MIN_PANEL_WIDTH, available() - (props.project ? 480 : 400) - PANEL_GAP);
  const clamp = (value: number) => Math.max(MIN_PANEL_WIDTH, Math.min(value, maxWidth()));
  const initial = () => props.defaultWidth ?? (available() - PANEL_GAP) / 2;
  // A project Board leaves the chat more room than the log that it replaces in the same panel.
  createEffect(on(() => props.project, (project) => { if (project) setWidth(clamp(width())); }, { defer: true }));
  onMount(() => {
    const container = panel.parentElement!;
    function measure() {
      setAvailable(container.getBoundingClientRect().width);
      setOverlay(!canSplitPanel(available()));
      setPhoneWindow(window.innerWidth <= 768);
      props.onOverlay?.(overlay());
      setWidth(clamp(resized ? width() : initial()));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    window.addEventListener("resize", measure);
    measure();
    onCleanup(() => { observer.disconnect(); window.removeEventListener("resize", measure); });
  });
  return <aside ref={panel} class="chat-side-panel" classList={{
    "chat-side-panel-overlay": overlay() && !compactSplit(),
    "chat-side-panel-compact-split": compactSplit(),
    "durable-side-panel": props.durableShell,
    "chat-side-panel-phone-stage": props.phoneStage,
  }} data-phone={phoneWindow() ? "" : undefined} style={{ width: compactSplit() ? "calc((100% - 6px) / 2)" : `${width()}px` }} aria-label={props.label ?? "App view"} tabIndex={-1}>
    <div role="separator" aria-label="Resize app view" aria-orientation="vertical" aria-valuemin={MIN_PANEL_WIDTH} aria-valuemax={maxWidth()} aria-valuenow={Math.round(width())} tabIndex={0}
      class="chat-panel-resizer" classList={{ "chat-panel-resizer-dragging": dragging() }} title="Drag to resize, double-click to reset"
      onPointerDown={(event) => {
        const row = panel.parentElement!;
        endDrag();
        drag = { right: row.getBoundingClientRect().right, release: holdHiddenRows(row) };
        setDragging(true);
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      }}
      onPointerMove={(event) => { if (drag) { resized = true; setWidth(clamp(drag.right - event.clientX)); } }}
      onPointerUp={(event) => { endDrag(); event.currentTarget.releasePointerCapture(event.pointerId); }}
      onLostPointerCapture={endDrag}
      onDblClick={() => { resized = false; setWidth(clamp(initial())); }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        resized = true;
        setWidth(clamp(width() + (event.key === "ArrowLeft" ? 20 : -20)));
      }} />
    {props.children}
  </aside>;
}
