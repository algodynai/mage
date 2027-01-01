import { createMemo, Index, Show } from "solid-js";
import { keptPlaces } from "./compare";
import { list, shown, withUnit } from "./values";
import type { DrawnProps } from "./drawn-components";

type Bar = { low?: number; high: number };

const number = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** A number or a list of one or two numbers, else nothing to draw. */
function bar(value: unknown): Bar | undefined {
  const ends = Array.isArray(value) ? value : [value];
  if (ends.length < 1 || ends.length > 2 || !ends.every((end): end is number => typeof end === "number")) return;
  return ends.length === 2 ? { low: ends[0], high: ends[1] } : { high: ends[0] };
}

export function BarChart(component: DrawnProps) {
  const labels = () => list(component.props.labels);
  const bars = createMemo(() => {
    const values = list(component.props.values);
    const drawn = values.map(bar);
    // A value without its own label would show at the wrong one.
    if (!component.live && (values.length !== labels().length || drawn.some((entry, index) => !entry && values[index] !== null))) {
      throw new Error("The chart does not have one value for each label.");
    }
    return keptPlaces(drawn, component.moved, component.live);
  });
  const limit = () => typeof component.props.limit === "number" ? component.props.limit : undefined;
  const top = createMemo(() => Math.max(limit() ?? 0, ...bars().map((entry) => entry?.high ?? 0)) || 1);
  /** With ranges and single values in one chart, a range also fills from zero, so that its bar stays the larger one. */
  const mixed = createMemo(() => bars().some((entry) => entry?.low !== undefined) && bars().some((entry) => entry && entry.low === undefined));
  const percent = (value: number) => `${(value / top()) * 100}%`;
  const amount = (entry: Bar | undefined, index: number) => {
    if (!entry) return list(component.props.values)[index] === null ? "–" : "";
    const ends = entry.low === undefined ? number(entry.high) : `${number(entry.low)}–${number(entry.high)}`;
    return withUnit(ends, component.props.unit);
  };
  const segment = (from: number, to: number) => ({ left: percent(from), width: `max(3px, ${percent(to - from)})` });
  return <>
    <div class="g-bars" role="list">
      <Index each={labels()}>{(label, index) => <div role="listitem" class="g-bar" classList={{ hi: component.props.highlight === index }}>
        <span>{shown(label())}</span>
        <div class="g-lane">
          <Show when={bars()[index]}>{(entry) => <Show when={entry().low !== undefined && mixed()}
            fallback={<i classList={{ "g-range": entry().low !== undefined }} style={segment(entry().low ?? 0, entry().high)} />}>
            <i style={segment(0, entry().low!)} />
            <i class="g-above" style={segment(entry().low!, entry().high)} />
          </Show>}</Show>
          <Show when={limit() !== undefined}><b style={{ left: percent(limit()!) }} /></Show>
        </div>
        <span class="g-amount">{amount(bars()[index], index)}</span>
      </div>}</Index>
    </div>
    <Show when={limit() !== undefined}>
      <span class="g-hidden">Limit: {withUnit(number(limit()!), component.props.unit)}</span>
    </Show>
  </>;
}
