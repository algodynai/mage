import { Show, type JSX } from "solid-js";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import "./AccessPage.css";

export function BrandMark(props: { large?: boolean }) {
  return (
    <img
      classList={{ "ui-access__mark": true, "ui-access__mark--lg": props.large }}
      src={capabilities.branding?.logo || "/api/branding/apple-touch-icon"}
      alt={configuredPlatformName()}
      width={props.large ? 40 : 36}
      height={props.large ? 40 : 36}
    />
  );
}

/** The flat page shell shared by the pages people see before the app frame. */
export function AccessPage(props: { title?: string; brand?: boolean; children?: JSX.Element }) {
  return (
    <main class="ui-access">
      <div class="ui-access__in">
        <div class="ui-access__col">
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
