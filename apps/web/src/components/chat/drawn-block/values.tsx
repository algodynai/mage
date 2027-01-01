import { For } from "solid-js";

export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A number has at most two decimals. */
const rounded = (value: number) => String(Math.round(value * 100) / 100);

/** A text, number or boolean as text, and "–" for anything else: the parser does not check each prop. */
export function shown(value: unknown): string {
  if (typeof value === "number") return rounded(value);
  return typeof value === "string" || typeof value === "boolean" ? String(value) : "–";
}

/** "$" and the other currency signs go before the number, "%" directly after it, a word after a space. */
export function withUnit(amount: string, unit: unknown): string {
  const [, sign = "", word = ""] = String(unit ?? "").trim().match(/^([$€£])?(.*)$/s) ?? [];
  const after = word.trim();
  return `${sign}${amount}${!after || after === "%" ? after : ` ${after}`}`;
}

/** Agent text with `**bold**` and `` `code` `` only. All else stays a text node. */
export const Rich = (props: { text: unknown }) => <For each={shown(props.text).split(/(\*\*[^*]+\*\*|`[^`]+`)/)}>
  {(part) => part.startsWith("**") && part.length > 4 ? <strong>{part.slice(2, -2)}</strong>
    : part.startsWith("`") && part.length > 2 ? <code>{part.slice(1, -1)}</code> : part}
</For>;
