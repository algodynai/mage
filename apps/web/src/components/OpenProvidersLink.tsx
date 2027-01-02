import { withBase } from "../lib/path";
import "./ui/Button.css";
import "./OpenProvidersLink.css";

/** The way from an expired sign-in to Settings > Providers. It starts no sign-in. */
export function OpenProvidersLink(props: { onClick?: () => void }) {
  return <a class="ui-button ui-button--secondary ui-button-link ui-button--sm open-providers"
    href={withBase("/settings/providers")} onClick={() => props.onClick?.()}>Open Providers</a>;
}
