import { shown, withUnit } from "@mage/shared/ui-values";
import type { DrawnProps } from "./drawn-components";

export function Meter(component: DrawnProps) {
  const number = (value: unknown) => Number(value) || 0;
  const amount = () => `${withUnit(shown(component.props.value), component.props.unit)} / ${withUnit(shown(component.props.max), component.props.unit)}`;
  return <div class="g-meter" role="meter" aria-label={shown(component.props.label)} aria-valuemin={0}
    aria-valuemax={number(component.props.max)} aria-valuenow={number(component.props.value)} aria-valuetext={amount()}>
    <span>{shown(component.props.label)}</span>
    <span class="g-amount">{amount()}</span>
    <div class="g-track">
      <i class={`tone-${component.props.tone ?? "neutral"}`}
        style={{ width: `${Math.max(0, Math.min(100, (number(component.props.value) / (number(component.props.max) || 1)) * 100))}%` }} />
    </div>
  </div>;
}
