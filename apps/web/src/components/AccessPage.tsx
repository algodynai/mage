import { Show, type JSX } from "solid-js";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import "./AccessPage.css";

export function BrandMark(props: { large?: boolean; class?: string; alt?: string }) {
  return (
    <img
      class={["ui-access__mark", props.large ? "ui-access__mark--lg" : "", props.class ?? ""].filter(Boolean).join(" ")}
      src={capabilities.branding?.logo || "/api/branding/apple-touch-icon"}
      alt={props.alt ?? configuredPlatformName()}
      width={props.large ? 40 : 36}
      height={props.large ? 40 : 36}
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
