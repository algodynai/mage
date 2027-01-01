import { Show, useContext } from "solid-js";
import { buttonSentence, shown } from "@mage/shared/ui-values";
import { ValuesContext } from "./control-state";
import type { DrawnProps } from "./drawn-components";

export function Button(component: DrawnProps) {
  const { button } = useContext(ValuesContext)!;
  const sentence = () => buttonSentence(component.props);
  const off = () => component.live || button.off() || !sentence();
  return <>
    {/* `aria-disabled` keeps the focus of the pressed button while the send waits. */}
    <button type="button" class="g-btn" data-kind={component.props.kind === "secondary" ? "secondary" : "primary"}
      aria-disabled={off()} onClick={() => { if (!off()) button.press(component.path, sentence()); }}>
      {shown(component.props.label)}
    </button>
    <Show when={button.error(component.path)}>{(error) => <p class="g-btn-error" role="alert">{error()}</p>}</Show>
  </>;
}
