import { Check, Minus } from "lucide-solid";
import { createMemo, Index, Show } from "solid-js";
import { isRecord, list, Rich, shown } from "./values";
import type { DrawnProps } from "./drawn-components";

function read(value: unknown): { verdict: "" | "pro" | "con"; text: string } {
  const source = typeof value === "string" ? value.trim() : "";
  const marked = source.match(/^(good|bad):\s*(.*)$/is);
  if (!marked) return { verdict: "", text: source || "–" };
  return { verdict: marked[1].toLowerCase() === "good" ? "pro" : "con", text: marked[2] };
}

/** No value may show when the places can be wrong: a live component waits, and a finished one cannot be drawn. */
export function keptPlaces<T>(values: T[], moved: boolean, live: boolean): T[] {
  if (moved && !live) throw new Error("An entry that gives the values their places is lost.");
  return moved ? [] : values;
}

/**
 * The rows with one cell for each column. The parser leaves out a wrong entry and moves the others, so a live row waits
 * for all its cells, and a finished block with a short row cannot be drawn.
 */
export function fullRows<T>(rows: T[], cells: (row: T) => unknown[], columns: number, live: boolean): T[] {
  const full = rows.filter((row) => cells(row).length === columns);
  if (!live && full.length !== rows.length) throw new Error("A row does not have one cell for each column.");
  return full;
}

export function Compare(component: DrawnProps) {
  const options = createMemo(() => list(component.props.options).map((entry) => {
    const option = isRecord(entry) ? entry : {};
    return { name: shown(option.name), note: option.note, pick: option.pick === true };
  }));
  const rows = createMemo(() => keptPlaces(fullRows(list(component.props.rows).filter(isRecord), (row) => list(row.values),
    options().length, component.live), component.moved, component.live));
  return <div class="g-cmp" role="table" style={{ "--options": options().length }}>
    <div class="g-cmp-options" role="row">
      <span role="columnheader" />
      <Index each={options()}>{(option) => <div role="columnheader" classList={{ pick: option().pick }}>
        <strong>{option().name}</strong>
        <Show when={option().pick || option().note}><small>{shown(option().note ?? "My pick")}</small></Show>
      </div>}</Index>
    </div>
    <Index each={rows()}>{(row) => <div role="row">
      <span role="rowheader">{shown(row().point)}</span>
      <Index each={list(row().values)}>{(value, column) => {
        const cell = createMemo(() => read(value()));
        return <div role="cell" class={cell().verdict} classList={{ pick: !!options()[column]?.pick }}>
          <Show when={cell().verdict === "pro"}><Check size={14} role="img" aria-label="For" /></Show>
          <Show when={cell().verdict === "con"}><Minus size={14} role="img" aria-label="Against" /></Show>
          <span><Rich text={cell().text} /></span>
        </div>;
      }}</Index>
    </div>}</Index>
  </div>;
}
