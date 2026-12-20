import { Show } from "solid-js";
import "./ProgressBar.css";

type ProgressBarProps = {
  percent: number;
  tone?: "normal" | "warning" | "critical";
  label: string;
  /** Spoken value, e.g. "58% left", when the bare percentage would be ambiguous. */
  valueText?: string;
  marker?: { percent: number; tooltip: string };
};

export function ProgressBar(props: ProgressBarProps) {
  const value = () => Math.max(0, Math.min(100, Math.round(props.percent)));
  return <div
    class="ui-progress"
    role="progressbar"
    aria-label={props.label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={value()}
    aria-valuetext={props.valueText}
    data-tone={props.tone ?? "normal"}
  >
    <div class="ui-progress__fill" style={{ width: `${value()}%` }} />
    <Show when={props.marker}>{(marker) =>
      <span class="ui-progress__marker" title={marker().tooltip} style={{ left: `${marker().percent}%` }} />
    }</Show>
  </div>;
}
