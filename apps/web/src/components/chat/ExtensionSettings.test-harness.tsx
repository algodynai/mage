import { render } from "solid-js/web";
import { MemoryRouter, Route } from "@solidjs/router";
import { createPanelHost, PanelSurface, type PanelDefinition } from "../ui/PanelHost";
import { ExtensionsPanel } from "./ExtensionsPanel";
import { createAgentExtensions } from "./agent-extensions";
import { createExtensionsView } from "./extensions-view";
import type { Requester } from "../../lib/requester";

/** The Extensions panel inside a real panel host, as the chat mounts it. */
export function mountExtensionsPanel(root: HTMLElement, requester: Requester, agentId = "pif") {
  return render(() => <MemoryRouter><Route path="/" component={() => {
    const state = createAgentExtensions(() => agentId, () => requester.gateway, () => requester);
    const view = createExtensionsView();
    const panel: PanelDefinition = {
      id: "extensions", label: "Extensions", title: () => "Extensions", icon: () => null,
      dirty: view.dirty, back: view.back,
      content: () => <ExtensionsPanel agentName="Pif" extensions={state} view={view} openPanel={() => undefined} />,
    };
    const host = createPanelHost(() => [panel]);
    host.open("extensions");
    return <><PanelSurface host={host} phone={false} /><host.Dialog /></>;
  }} /></MemoryRouter>, root);
}
