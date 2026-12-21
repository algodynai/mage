import { Show, createResource, createSignal } from "solid-js";
import { A, useLocation } from "@solidjs/router";
import { fetchAgents } from "../api";
import { WarningBox } from "../components/ui/Notice";
import { Icon } from "../components/ui/Icon";
import { stripBase } from "../lib/path";
import { setupRepairHref } from "./repair";
import { useOptionalSetup } from "./SetupGate";
import "./MissingItems.css";

const dismissedKey = "mage:desktop-missing-dismissed";

export function useMissingSetup() {
  const location = useLocation();
  const setup = useOptionalSetup();
  const [dismissed, setDismissed] = createSignal(sessionStorage.getItem(dismissedKey) === "1");
  const active = () => setup?.state()?.wizardExited === true;
  const [agents] = createResource(() => active() && !dismissed(), () => fetchAgents().catch(() => undefined));
  const missingModels = () => active() && setup?.models()?.length === 0;
  const missingAgent = () => active() && agents()?.every((agent) => !!agent.gateway) === true;
  const visible = () => active() && !dismissed() && (missingModels() || missingAgent());
  const path = () => stripBase(location.pathname) + location.search;
  const dismiss = () => {
    sessionStorage.setItem(dismissedKey, "1");
    setDismissed(true);
  };
  return { visible, missingModels, missingAgent, path, dismiss };
}

export type MissingSetup = ReturnType<typeof useMissingSetup>;

export function MissingItemsView(props: { state: MissingSetup; placement?: "composer" | "page" }) {
  const message = () => props.state.missingModels() && props.state.missingAgent()
    ? "Setup isn't finished: no model source, no agent yet."
    : props.state.missingModels()
      ? "No model source is on yet. Agents can't reply until you turn one on."
      : "You have no agent yet. Create one to start chatting.";
  const notice = () => <Show when={props.state.visible()}>
    <WarningBox class={props.placement === "page" ? "setup-repair setup-repair--page" : "setup-repair"}
      icon="triangle-alert" role="status" aria-label="Missing setup items" actions={
        <>
          <span class="setup-repair-actions">
            <Show when={props.state.missingModels()}>
              <A class="ui-button ui-button--primary ui-button--sm setup-repair-action" href={setupRepairHref("model", props.state.path())}>Model access</A>
            </Show>
            <Show when={props.state.missingAgent()}>
              <A class={`ui-button ui-button--sm setup-repair-action ${props.state.missingModels() ? "ui-button--secondary" : "ui-button--primary"}`}
                href={setupRepairHref("agent", props.state.path())}>First agent</A>
            </Show>
          </span>
          <button type="button" class="setup-repair-close" aria-label="Close missing setup items" onClick={props.state.dismiss}>
            <Icon name="x" aria-hidden="true" />
          </button>
        </>
      }>
      {message()}
    </WarningBox>
  </Show>;
  return <Show when={props.placement === "page"} fallback={notice()}>
    <Show when={props.state.visible()}><div class="setup-repair-page">{notice()}</div></Show>
  </Show>;
}

export function MissingItems(props: { placement?: "composer" | "page" }) {
  const state = useMissingSetup();
  return <MissingItemsView state={state} placement={props.placement} />;
}
