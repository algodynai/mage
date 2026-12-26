import { Show, type JSX } from "solid-js";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import "./AccessPage.css";

/** The configured logo or icon in a rounded tile, or Mage's own mark: transparent and cropped tight, so it lines up with the text. */
export function BrandMark(props: { large?: boolean; class?: string; alt?: string }) {
  const custom = () => capabilities.branding?.logo || (capabilities.branding?.icon ? "/api/branding/apple-touch-icon" : undefined);
  const size = () => custom() ? (props.large ? 40 : 36) : (props.large ? 32 : 28);
  return (
    <img
      class={["ui-access__mark", custom() ? "ui-access__mark--custom" : "", props.large ? "ui-access__mark--lg" : "", props.class ?? ""].filter(Boolean).join(" ")}
      src={custom() ?? "/api/branding/default/mark.png"}
      alt={props.alt ?? configuredPlatformName()}
      width={size()}
      height={size()}
    />
  );
}

/** The flat page shell shared by the pages people see before the app frame. */
export function AccessPage(props: { title?: string; brand?: boolean; wide?: boolean; footer?: JSX.Element; class?: string; children?: JSX.Element }) {
  return (
    <main class={props.class ? `ui-access ${props.class}` : "ui-access"}>
      <div class="ui-access__in">
        <div class="ui-access__col" classList={{ "ui-access__col--wide": props.wide }}>
          <Show when={props.brand !== false}>
            <div class="ui-access__brand">
              <BrandMark />
              <span>{configuredPlatformName()}</span>
            </div>
          </Show>
          <Show when={props.title}>{(title) => <h1 class="ui-access__title">{title()}</h1>}</Show>
          {props.children}
        </div>
      </div>
      <Show when={props.footer} keyed>{(footer) => <footer class="ui-access__footer">{footer}</footer>}</Show>
    </main>
  );
}

/** The wait layout: the mark, then a spinner and one muted line that fades in for slower checks. */
export function AccessWait(props: { message: string }) {
  return (
    <main class="ui-access">
      <div class="ui-access__in">
        <div class="ui-access__wait" role="status">
          <BrandMark large />
          <span class="ui-access__wait-line">
            <span class="ui-access-spinner" aria-hidden="true" />
            {props.message}
          </span>
        </div>
      </div>
    </main>
  );
}
