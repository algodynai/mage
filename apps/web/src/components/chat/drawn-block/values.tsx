import { For } from "solid-js";
import { shown } from "@mage/shared/ui-values";

/** Agent text with `**bold**` and `` `code` `` only. All else stays a text node. */
export const Rich = (props: { text: unknown }) => <For each={shown(props.text).split(/(\*\*[^*]+\*\*|`[^`]+`)/)}>
  {(part) => part.startsWith("**") && part.length > 4 ? <strong>{part.slice(2, -2)}</strong>
    : part.startsWith("`") && part.length > 2 ? <code>{part.slice(1, -1)}</code> : part}
</For>;
