import { useLocation, type RouteSectionProps } from "@solidjs/router";
import { Show, createSignal } from "solid-js";
import { useGatewayUpdatePolling } from "../lib/gateway-update-polling";
import { settingsRoute } from "../lib/settings-nav";
import { useIsPhone } from "../lib/viewport";
import { SettingsBackLink, SettingsFrameContext } from "./settings/SettingsPage";
import "./SettingsFrame.css";

/**
 * The layout of every `/settings/*` page. On a phone it puts the "← Settings" link above a page that does not
 * draw its own (a page built on `SettingsPage` does, above its header). Desktop has no head: the sidebar says
 * which computer or gateway a page edits.
 */
export function SettingsFrame(props: RouteSectionProps) {
  const location = useLocation();
  const phone = useIsPhone();
  const [ownBackLinks, setOwnBackLinks] = createSignal(0);
  const hasPage = () => !!settingsRoute(location.pathname)?.page;
  useGatewayUpdatePolling();

  return <SettingsFrameContext.Provider value={{
    claimBackLink: () => {
      setOwnBackLinks((count) => count + 1);
      return () => setOwnBackLinks((count) => count - 1);
    },
  }}>
    <div class="settings-frame">
      <Show when={phone() && hasPage() && ownBackLinks() === 0}>
        <div class="settings-frame-head"><SettingsBackLink /></div>
      </Show>
      {props.children}
    </div>
  </SettingsFrameContext.Provider>;
}
