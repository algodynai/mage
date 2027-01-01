import { createMemo, Index, Show } from "solid-js";
import { chartBars, chartNumber as number, list, shown, withUnit, type Bar } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";

export function BarChart(component: DrawnProps) {
  const labels = () => list(component.props.labels);
  const bars = createMemo(() => chartBars(component.props, component.moved, component.live));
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
