import { A, Navigate } from "@solidjs/router";
import { Show, type JSX } from "solid-js";
import { missingGatewayText, useGatewayChoice } from "../../lib/gateway-choice";
import { isSingleUser, useRequester } from "../../lib/requester";
import { useExtensionSettingsTab } from "../SettingsRoutes";
import { SettingsPage } from "../../components/settings";
import { Notice } from "../../components/ui/Notice";
import { Visibility, type VisibilityKind } from "./Visibility";
import { VisibilityHelp } from "./VisibilityHelp";
import "./ExtensionSettings.css";

export function useExtensionSettings() {
  const choice = useGatewayChoice();
  const gateway = choice.gateway;
  const requester = useRequester(gateway);
  const known = () => choice.ready() && requester().ready && !requester().unknown;
  const singleUser = () => choice.ready() && isSingleUser(requester());
  const showTabs = () => known() && requester().multiUser && requester().isSuperadmin;
  const canWrite = () => choice.ready() && (gateway() === undefined && !requester().multiUser ||
    known() && (!requester().multiUser || requester().isSuperadmin));
  const where = () => gateway() ?? (requester().multiUser ? "this gateway" : "this computer");
  return { choice, gateway, requester, known, showTabs, canWrite, where, singleUser, ...useExtensionSettingsTab(known, showTabs) };
}

export function ExtensionSettings(props: {
  kind: VisibilityKind;
  settings: ReturnType<typeof useExtensionSettings>;
  children: JSX.Element;
  actions?: JSX.Element;
}) {
  const s = props.settings;
  const extensions = () => props.kind === "extensions";
  const missing = () => {
    const selection = s.choice.selection();
    return selection.state === "missing" ? selection : undefined;
  };
  const description = () => extensions()
    ? s.showTabs() ? `Install extensions on ${s.where()}, and choose how they show in each agent's Extensions panel.`
      : `Install extensions on ${s.where()}. Each agent then turns on the ones it needs from its Extensions panel.`
    : s.showTabs() ? `Shared MCP servers on ${s.where()}, and how every MCP server shows in each agent's Extensions panel.`
      : s.singleUser() ? `Remote MCP servers that every agent on ${s.where()} can turn on. Each agent connects its account from its Extensions panel.`
      : `Remote MCP servers every agent on ${s.where()} can turn on. People connect their own account.`;

  return (
    <SettingsPage surface={!s.visibility()} title={extensions() ? "Extensions" : "MCP servers"} lead={description()}
      actions={!s.visibility() ? props.actions : undefined}>
      <div class="extension-settings-page" classList={{ "extension-settings-page--mcp": !extensions() }}>
        <Show when={s.redirect()}><Navigate href={s.href(false)} /></Show>
        <Show when={missing()}>{(selection) => <Notice onAction={s.choice.retry}>{missingGatewayText(selection())}</Notice>}</Show>
        <Show when={s.choice.ready() && s.requester().ready && s.requester().unknown}>
          <Notice onAction={() => s.requester().retry()}>Could not read your permissions on {s.where()}. The controls stay off.</Notice>
        </Show>
        <Show when={s.known() && s.requester().multiUser && !s.requester().isSuperadmin}>
          <p class="top-empty" role="status">Only the superadmin of {s.where()} can change {extensions() ? "these flags" : "this catalog"}.</p>
        </Show>
        <Show when={s.showTabs()}>
          <div class="extension-settings-tabbar">
            <div role="tablist" aria-label={extensions() ? "Extensions" : "MCP servers"}>
              <A role="tab" id="extension-settings-base-tab" aria-controls="extension-settings-panel" aria-selected={!s.visibility()} href={s.href(false)}>{extensions() ? "Catalog" : "Servers"}</A>
              <A role="tab" id="extension-settings-visibility-tab" aria-controls="extension-settings-panel" aria-selected={s.visibility()} href={s.href(true)}>Visibility</A>
            </div>
            <Show when={s.visibility()}><VisibilityHelp mcp={!extensions()} /></Show>
          </div>
        </Show>
        <div id="extension-settings-panel" role={s.showTabs() ? "tabpanel" : undefined}
          aria-labelledby={s.showTabs() ? s.visibility() ? "extension-settings-visibility-tab" : "extension-settings-base-tab" : undefined}>
          <Visibility kind={props.kind} gateway={s.gateway()} visitKey={s.choice.chosen()} allowed={s.showTabs()} enabled={s.visibility()} />
          {props.children}
        </div>
      </div>
    </SettingsPage>
  );
}
