import { Index, Show } from "solid-js";
import { isRecord, list, shown } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";

const STATES: Record<string, string> = { done: "Done", current: "Current", next: "Next", failed: "Failed" };

export function Timeline(component: DrawnProps) {
  const steps = () => list(component.props.items).filter(isRecord);
  return <ol class="g-time">
    <Index each={steps()}>{(step) => {
      const state = () => String(step().state ?? "next");
      return <li class={state()} aria-current={state() === "current" ? "step" : undefined}>
        <div class="g-step">
          <strong>{shown(step().title)}</strong>
          <span class="g-hidden">{STATES[state()]}</span>
          <Show when={step().time}><small>{shown(step().time)}</small></Show>
        </div>
        <Show when={step().detail}><p>{shown(step().detail)}</p></Show>
      </li>;
    }}</Index>
  </ol>;
}
