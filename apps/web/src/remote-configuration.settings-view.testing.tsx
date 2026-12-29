// The settings view of the Extensions panel for the remote configuration tests, with the panel properties that a test controls.
import { Show, createSignal } from "solid-js";
import { createExtensionsView } from "./components/chat/extensions-view";
import { useRequester } from "./lib/requester";
import { ToastHost } from "./lib/toast";
import { ExtensionDetails } from "./pages/ExtensionDetails";
import { McpServerDetails } from "./pages/McpServerDetails";
import { WebhooksBody } from "./pages/WebhooksConfig";

export type ShownSettings = { kind: "extension" | "mcp" | "webhooks"; agentId: string; id: string };

/** Holds what the panel shows. A test moves it to another agent or closes it, as the panel does. */
export function createSettingsViewHost() {
  const [shown, setShown] = createSignal<ShownSettings>();
  const view = createExtensionsView();

  function SettingsViewHost() {
    const agentId = () => shown()?.agentId ?? "";
    const gateway = () => agentId().split("@")[1];
    const id = () => shown()?.id ?? "";
    const requester = useRequester(gateway);
    const removed = () => setShown(undefined);
    return <>
      <Show when={shown()?.kind === "extension"}>
        <ExtensionDetails extensionId={id()} requester={requester} panel={{
          id: agentId(), gateway: gateway(), view,
          notAdded: () => false, toggle: () => undefined, onChanged: () => undefined,
        }} />
      </Show>
      <Show when={shown()?.kind === "mcp"}>
        <McpServerDetails panel={{
          id: agentId(), gateway: gateway(), name: id(), agentName: "East Assistant", requester,
          view: { ...view, removed }, toggle: () => undefined, onChanged: () => undefined,
        }} />
      </Show>
      <Show when={shown()?.kind === "webhooks"}><WebhooksBody agentId={agentId()} agentName="East Assistant" /></Show>
      <Show when={!shown()}><h1>Settings closed</h1></Show>
      <ToastHost />
    </>;
  }

  return { SettingsViewHost, show: setShown, shown, close: () => setShown(undefined) };
}
