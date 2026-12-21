import { createSignal, Show } from "solid-js";
import { McpIcon } from "../McpExtensionCard";
import { Icon } from "../ui/Icon";
import type { ExtensionRow } from "./agent-extensions";

export function ExtensionLogo(props: { logo: ExtensionRow["logo"] }) {
  const [broken, setBroken] = createSignal<string>();
  const image = () => props.logo.src !== broken() && props.logo.src;
  return <span class="extensions-logo" aria-hidden="true">
    <Show when={image()} keyed fallback={props.logo.glyph === "mcp"
      ? <McpIcon /> : <Icon name={props.logo.glyph} />}>
      {(src) => <img src={src} alt="" onError={() => setBroken(src)} />}
    </Show>
  </span>;
}
