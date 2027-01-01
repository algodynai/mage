import { createEffect, createMemo, createSignal, For, Index, onCleanup, onMount } from "solid-js";
import { chartLines, lineNumber, list, shown, withUnit, type Line } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";

/** The height of the plot and the least distance of two names at the line ends, in px. */
const HEIGHT = 180;
const NAME_HEIGHT = 16;
/** A longer name goes above the chart. */
const LONG_NAME = 20;
/** The least space between two labels, and how far one can stand out beside the plot, in px. */
const SPACE = 8;
const OVERHANG = 16;

/** The place of one of `count` labels and of its values, from 0 at the left end to 1 at the right end. */
const place = (index: number, count: number) => count < 2 ? .5 : index / (count - 1);

/** The labels that fit below the chart without one on another: each one, else each second one, and so on. */
function fitting(widths: number[], width: number): { index: number; left: number }[] {
  for (let step = 1; ; step++) {
    const picked: { index: number; left: number }[] = [];
    let end = -Infinity;
    let index = 0;
    // A step stops at its first two labels that touch, so that many labels stay quick.
    for (; index < widths.length; index += step) {
      const left = Math.max(-OVERHANG, Math.min(place(index, widths.length) * width - widths[index] / 2, width + OVERHANG - widths[index]));
      if (left < end) break;
      picked.push({ index, left });
      end = left + widths[index] + SPACE;
    }
    if (index >= widths.length) return picked;
  }
}

function Labels(props: { labels: unknown[] }) {
  let element!: HTMLDivElement;
  const [width, setWidth] = createSignal(0);
  /** Nothing until the row has a width: then all labels stand at their places. */
  const [picked, setPicked] = createSignal<Map<number, number>>();
  // An effect runs after the new texts are in the page, so their widths are the present ones.
  createEffect(() => {
    const texts = props.labels.map(shown);
    if (!width() || !texts.length) return;
    const spans = [...element.children] as HTMLElement[];
    setPicked(new Map(fitting(texts.map((_, index) => spans[index]?.offsetWidth ?? 0), width()).map((label) => [label.index, label.left])));
  });
  onMount(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  });
  return <div class="g-line-labels" ref={element}>
    <Index each={props.labels}>{(label, index) => <span
      style={picked() ? { left: `${picked()!.get(index) ?? 0}px`, visibility: picked()!.has(index) ? "visible" : "hidden" }
        : { left: `${place(index, props.labels.length) * 100}%`, translate: "-50%" }}>{shown(label())}</span>}</Index>
  </div>;
}

/** The runs of values without a gap, as paths on a field of 100 by 100. A value without a neighbor is a dot. */
function paths(values: Line["values"], x: (index: number) => number, y: (value: number) => number) {
  const runs: string[][] = [[]];
  values.forEach((value, index) => value === null ? runs.push([]) : runs.at(-1)!.push(`${x(index)},${y(value)}`));
  return runs.filter((run) => run.length).map((run) => run.length === 1 ? { d: `M${run[0]}h0`, dot: true } : { d: `M${run.join("L")}`, dot: false });
}

/** 1 to 4 lines over time. The SVG holds the lines only and stretches. All text is HTML, so it stays 12 px. */
export function LineChart(component: DrawnProps) {
  const labels = () => list(component.props.labels);
  const lines = createMemo(() => chartLines(component.props, component.moved, component.live));
  const scale = createMemo(() => {
    const values = lines().flatMap((line) => line.values.slice(0, labels().length)).filter((value) => value !== null);
    const low = Math.min(0, ...values);
    const high = Math.max(0, ...values);
    return { low, high: high === low ? low + 1 : high };
  });
  const y = (value: number) => ((scale().high - value) / (scale().high - scale().low)) * 100;
  const x = (index: number) => Math.round(place(index, labels().length) * 10_000) / 100;
  const amount = (value: number) => withUnit(lineNumber(value), component.props.unit);
  /** The top of each name at a line end, by its line. A name moves down when it would cover another one, and up when it would leave the plot. */
  const ends = createMemo(() => {
    const placed = lines().map((line, index) => {
      const last = line.values.slice(0, labels().length).findLast((value) => value !== null);
      return { index, top: (y(last ?? scale().low) / 100) * HEIGHT };
    }).sort((a, b) => a.top - b.top);
    placed.forEach((name, at) => { if (at) name.top = Math.max(name.top, placed[at - 1].top + NAME_HEIGHT); });
    placed.forEach((name, at) => { name.top = Math.min(name.top, HEIGHT - (placed.length - 1 - at) * NAME_HEIGHT); });
    return new Map(placed.map((name) => [name.index, name.top]));
  });
  const unit = () => component.props.unit ? ` (${shown(component.props.unit)})` : "";
  return <div class="g-line" classList={{ "g-line-long": lines().some((line) => line.name.length > LONG_NAME) }}>
    <div class="g-line-drawing" aria-hidden="true">
      <div class="g-line-legend">
        <Index each={lines()}>{(line, index) => <span class={`g-name s${index}`}>
          <svg width="18" height="4"><path d="M1 2H17" /></svg>{line().name}
        </span>}</Index>
      </div>
      <div class="g-axis"><For each={[scale().high, (scale().high + scale().low) / 2, scale().low]}>
        {(value) => <span>{amount(value)}</span>}
      </For></div>
      <svg class="g-plot" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path class="g-gridline" d="M0,0H100M0,50H100M0,100H100" />
        {/* The first line is the important one, so it is drawn last. */}
        <For each={[...lines().keys()].reverse()}>{(index) => <g class={`g-series s${index}`}>
          <For each={paths(lines()[index].values.slice(0, labels().length), x, y)}>
            {(path) => <path d={path.d} classList={{ "g-dot": path.dot }} />}
          </For>
        </g>}</For>
      </svg>
      <div class="g-ends">
        <Index each={lines()}>{(line, index) => <span class={`g-name s${index}`} style={{ "margin-top": `${ends().get(index)}px` }}>{line().name}</span>}</Index>
      </div>
      <Labels labels={labels()} />
    </div>
    <ul class="g-hidden">
      <Index each={lines()}>{(line) => <li>{line().name}{unit()}: {labels().map((label, index) => {
        const value = line().values[index] ?? null;
        return `${shown(label)} ${value === null ? "–" : lineNumber(value)}`;
      }).join(", ")}</li>}</Index>
    </ul>
  </div>;
}
