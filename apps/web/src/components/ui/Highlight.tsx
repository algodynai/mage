import { createMemo, Show } from "solid-js";

/** The first match of the query in a text is marked. Matching ignores case. */
export function Highlight(props: { text: string; query: string }) {
  const parts = createMemo(() => {
    const needle = props.query.trim().toLowerCase();
    const at = needle ? props.text.toLowerCase().indexOf(needle) : -1;
    return at < 0 ? undefined : [props.text.slice(0, at), props.text.slice(at, at + needle.length), props.text.slice(at + needle.length)] as const;
  });
  return <Show when={parts()} fallback={props.text}>{(split) => <>{split()[0]}<mark>{split()[1]}</mark>{split()[2]}</>}</Show>;
}
