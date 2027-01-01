import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { shown } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";
import { mockupStart } from "./mockup-document";
import { isMarked, mark, removeMark } from "./mockup-mark";

/** The space that the screen keeps before its first height. */
const SPACE = { desktop: 200, phone: 360 };
const space = (phone: boolean) => `${phone ? SPACE.phone : SPACE.desktop}px`;
/** The limits of the height that the page tells. Higher content scrolls in the frame. */
const LOWEST = 40;
const HIGHEST = 900;
/** A mockup that does not answer in this time loses its frame. */
const ANSWER_MS = 10_000;
/** The shortest time between two starts, while a control changes the HTML. The last HTML wins. */
const BETWEEN_MS = 200;

/** Counts the changes of the theme. One observer serves all mockups. */
const [themeChanges, setThemeChanges] = createSignal(0);
let themeObserver: MutationObserver | undefined;
function watchTheme() {
  themeObserver ??= new MutationObserver(() => setThemeChanges((count) => count + 1));
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
}

/** HTML of the agent in a locked frame. It draws when the block is complete, so it never shows half a screen. */
export function Mockup(component: DrawnProps) {
  const phone = () => component.props.device === "phone";
  return <Show when={component.complete} fallback={<div class="g-mock" classList={{ phone: phone() }}>
    <div class="g-mock-wait g-mock-space" style={{ height: space(phone()) }}>Drawing…</div>
  </div>}>
    <Screen html={shown(component.props.html)} phone={phone()} />
  </Show>;
}

function Screen(props: { html: string; phone: boolean }) {
  let frame: HTMLIFrameElement | undefined;
  const [height, setHeight] = createSignal<number>();
  const [stopped, setStopped] = createSignal(isMarked(props.html));
  /** The HTML that the fixed page got and did not say yet that it started. Until then, a height is of older HTML. */
  let starting = 0;
  /** The next height can also be smaller: new HTML or a new width. */
  let fresh = true;
  /** The mark of the HTML that the frame got, until its first answer. */
  let sent: ReturnType<typeof mark> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let next: ReturnType<typeof setTimeout> | undefined;
  let sentAt = 0;
  /** What the frame gets: a change of the HTML or of the theme starts the mockup again. */
  watchTheme();
  const page = createMemo(() => {
    themeChanges();
    return mockupStart() + props.html;
  });

  const stop = () => {
    clearTimeout(silence);
    sent?.gaveUp();
    sent = undefined;
    frame = undefined;
    loaded = false;
    clearTimeout(next);
    next = undefined;
    setHeight(undefined);
    setStopped(true);
  };
  const expectAnswer = () => {
    clearTimeout(silence);
    silence = setTimeout(stop, ANSWER_MS);
  };
  const send = () => {
    clearTimeout(next);
    next = undefined;
    sent?.left();
    sent = undefined;
    if (isMarked(props.html)) return stop();
    // Before the HTML goes out: it can freeze the page.
    sent = mark(props.html);
    fresh = true;
    starting++;
    sentAt = Date.now();
    expectAnswer();
    frame!.contentWindow!.postMessage(page(), "*");
  };
  /** Whether the fixed page of the present frame loaded. */
  let loaded = false;
  createEffect(on(() => props.html, () => { if (stopped() && !isMarked(props.html)) setStopped(false); }, { defer: true }));
  createEffect(on(page, () => {
    if (!loaded || next !== undefined) return;
    const wait = sentAt + BETWEEN_MS - Date.now();
    if (wait <= 0) send();
    else next = setTimeout(send, wait);
  }, { defer: true }));
  const receive = (event: MessageEvent) => {
    const told: unknown = event.data;
    if (!frame || event.source !== frame.contentWindow) return;
    // Only the fixed page itself can say this: it passes on numbers only.
    if (told === null) starting--;
    if (starting > 0 || typeof told !== "number" || !Number.isFinite(told)) return;
    clearTimeout(silence);
    sent?.answered();
    sent = undefined;
    // 0 only says that the mockup runs: it comes from a closed Details.
    if (told === 0) return;
    const next = Math.min(HIGHEST, Math.max(LOWEST, told));
    // Only larger, so a script that changes its height for ever cannot make the chat jump for ever.
    if (fresh || next > height()!) setHeight(next);
    fresh = false;
  };

  let width: number | undefined;
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(([entry]) => {
    if (width !== undefined && entry.contentRect.width !== width) fresh = true;
    width = entry.contentRect.width;
  });
  /** Takes each new frame: the first one, and the one after Try again. */
  const take = (element: HTMLIFrameElement) => {
    frame = element;
    observer?.disconnect();
    observer?.observe(element);
    // Also covers a fixed page that never loads.
    expectAnswer();
  };
  /**
   * In WebKit and Firefox a script in the frame can take the focus while the person types. Before the first height, the
   * frame is hidden, so the person cannot have put the focus there.
   */
  const giveBack = ({ target }: FocusEvent) => {
    if (height() !== undefined) return;
    setTimeout(() => {
      if (frame && document.activeElement === frame) (target as HTMLElement).focus({ preventScroll: true });
    });
  };
  onMount(() => {
    addEventListener("message", receive);
    document.addEventListener("focusout", giveBack);
    onCleanup(() => {
      removeEventListener("message", receive);
      document.removeEventListener("focusout", giveBack);
      observer?.disconnect();
      clearTimeout(silence);
      clearTimeout(next);
      sent?.left();
    });
  });
  const again = () => {
    removeMark(props.html);
    setStopped(false);
  };

  return <div class="g-mock" classList={{ phone: props.phone, waiting: height() === undefined }}>
    <Show when={!stopped()} fallback={<div class="g-mock-stopped" style={{ "min-height": space(props.phone) }}>
      <p>This mockup does not respond.</p>
      <button type="button" class="g-btn" data-kind="secondary" onClick={again}>Try again</button>
    </div>}>
      <iframe ref={take} class="g-mock-frame" title="Mockup" sandbox="allow-scripts allow-forms" src="/api/mockup-frame"
        tabindex={height() === undefined ? -1 : undefined} onLoad={() => { loaded = true; starting = 0; send(); }} style={{ height: height() === undefined ? space(props.phone) : `${height()}px` }} />
      <Show when={height() === undefined}><div class="g-mock-wait">Drawing…</div></Show>
    </Show>
  </div>;
}
