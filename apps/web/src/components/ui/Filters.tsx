import type { JSX } from "solid-js";
import { Icon } from "./Icon";
import "./Filters.css";

export function SearchField(props: { label: string; value: string; onInput: (value: string) => void }) {
  return <label class="ui-search-field">
    <Icon name="search" aria-hidden="true" />
    <input type="search" aria-label={props.label} placeholder={props.label} value={props.value}
      onInput={(event) => props.onInput(event.currentTarget.value)} />
  </label>;
}

export function FilterChip(props: { pressed: boolean; onClick: () => void; children: JSX.Element }) {
  return <button class="ui-filter-chip" type="button" aria-pressed={props.pressed} onClick={props.onClick}>{props.children}</button>;
}
