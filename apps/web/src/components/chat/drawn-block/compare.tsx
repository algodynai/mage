import { Check, Minus } from "lucide-solid";
import { createMemo, Index, Show } from "solid-js";
import { fullRows, isRecord, keptPlaces, list, shown, verdict } from "@mage/shared/ui-values";
import { Rich } from "./values";
import type { DrawnProps } from "./drawn-components";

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
        <Show when={option().pick || option().note}><small>{[option().pick && "My pick", option().note && shown(option().note)].filter(Boolean).join(" · ")}</small></Show>
      </div>}</Index>
    </div>
    <Index each={rows()}>{(row) => <div role="row">
      <span role="rowheader">{shown(row().point)}</span>
      <Index each={list(row().values)}>{(value, column) => {
        const cell = createMemo(() => verdict(value()));
        return <div role="cell" class={cell().verdict} classList={{ pick: !!options()[column]?.pick }}>
          <Show when={cell().verdict === "pro"}><Check size={14} role="img" aria-label="For" /></Show>
          <Show when={cell().verdict === "con"}><Minus size={14} role="img" aria-label="Against" /></Show>
          <span><Rich text={cell().text} /></span>
        </div>;
      }}</Index>
    </div>}</Index>
  </div>;
}
