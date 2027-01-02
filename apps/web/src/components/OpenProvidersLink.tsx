import { withBase } from "../lib/path";
import { adminHref } from "../lib/settings-nav";
import "./ui/Button.css";
import "./OpenProvidersLink.css";

/** The way from an expired sign-in to Settings > Providers. It starts no sign-in. */
export function OpenProvidersLink(props: { /** The linked gateway whose page opens. Unset: the gateway that serves the app. */ gateway?: string; onClick?: () => void }) {
  return <a class="ui-button ui-button--secondary ui-button-link ui-button--sm open-providers"
    href={withBase(props.gateway === undefined ? "/settings/providers" : adminHref("providers", props.gateway))} onClick={() => props.onClick?.()}>Open Providers</a>;
}
