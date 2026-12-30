import { Navigate, useLocation } from "@solidjs/router";
import { Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { SettingRow, SettingsPage } from "../components/settings";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { Icon } from "../components/ui/Icon";
import { Loading } from "../components/ui/Loading";
import { Notice } from "../components/ui/Notice";
import { StatusWord } from "../components/ui/StatusWord";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import {
  cancelGatewayUpdate, gatewayUpdate, leaveUpdatePage, readGatewayUpdate, startGatewayUpdate,
} from "../lib/gateway-update";
import { adminGatewayFromSearch, useAdminGateways } from "../lib/settings-nav";
import "./GatewayUpdates.css";

type Row = { alert?: boolean; title: JSX.Element; help: JSX.Element; detail?: string; control?: JSX.Element };

/** The Mage version of one linked gateway, and its update. Without the right it goes to General. */
export function GatewayUpdatesPage() {
  const location = useLocation();
  const gateways = useAdminGateways();
  const name = () => capabilities.multiUser ? undefined : adminGatewayFromSearch(location.search);
  const requester = () => name() === undefined ? undefined : gateways.requesterFor(name());
  const decided = () => name() === undefined || !!requester()?.ready || (!requester() && gateways.settled());
  const allowed = () => requester()?.isSuperadmin === true && requester()?.gatewayUpdate === true;
  return <Show when={decided()}>
    <Show when={allowed() && name()} keyed fallback={<Navigate href="/settings/general" />}>
      {(gateway) => <UpdateView gateway={gateway} />}
    </Show>
  </Show>;
}

function UpdateView(props: { gateway: string }) {
  const gateway = props.gateway;
  const platform = configuredPlatformName();
  const [confirming, setConfirming] = createSignal(false);
  const update = () => gatewayUpdate(gateway);
  void readGatewayUpdate(gateway);
  onCleanup(() => leaveUpdatePage(gateway));
  const status = () => update().status;
  // The dialog closes by itself when the update it offers is gone.
  createEffect(() => { if (status()?.selfUpdate === false) setConfirming(false); });
  const version = () => status()?.latest?.version ?? status()?.target;

  const notes = () => <Show when={status()?.latest}>{(latest) =>
    <a href={latest().notesUrl} target="_blank" rel="noopener noreferrer">What’s new in {latest().version}</a>}</Show>;
  const button = (label: string) => <Button size="md" variant="primary" onClick={() => setConfirming(true)}>{label}</Button>;
  const updating = (version: string | undefined, help: string): Row => ({
    title: <span class="ui-loading__text">Updating {gateway} to {platform} {version}…</span>,
    help: help,
  });
  const offline = `${gateway} is offline while it restarts. This page reconnects by itself.`;

  const waiting = (): Row => {
    const names = status()!.workingAgents.map((agent) => agent.name);
    const list = names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return {
      title: names.length === 0 ? `${gateway} restarts when its running work finishes`
        : names.length === 1 ? `${gateway} restarts when ${list} finishes`
        : `${gateway} restarts when ${names.length} agents finish`,
      help: `${names.length === 0 ? "" : `${list} ${names.length === 1 ? "is" : "are"} working. `}You can leave this page, the update continues.`,
      control: <Button size="md" onClick={() => void cancelGatewayUpdate(gateway)}>Cancel update</Button>,
    };
  };

  const row = createMemo((): Row | undefined => {
    const value = status();
    if (!value) return;
    const { current, latest, phase } = value;
    if (!value.selfUpdate) return {
      title: `${gateway} runs ${platform} ${current}`,
      help: `The host ${gateway} runs on manages its updates, so you can’t update it from here.`,
    };
    if (update().offline) return {
      alert: true,
      title: `${gateway} is still offline`,
      help: `The restart is taking longer than usual. Check the server ${gateway} runs on. This page keeps trying to reconnect.`,
    };
    if (update().missedSince !== undefined) return updating(value.target ?? latest?.version, offline);
    if (phase === "waiting") return waiting();
    if (phase === "preparing") return updating(value.target, `${gateway} stays online until it restarts. You can leave this page, the update continues.`);
    if (phase === "restarting") return updating(value.target, offline);
    if (update().refused !== undefined) return {
      alert: true, title: `${gateway} can’t update`, help: update().refused, control: button("Try again"),
    };
    if (phase === "failed") return {
      alert: true,
      title: `${gateway} didn’t update to ${platform} ${value.target}`,
      help: `It’s back online on ${current}. Chats and settings are unchanged.`,
      detail: value.error?.message,
      control: button("Try again"),
    };
    if (phase === "updated" && update().sawProgress) return {
      title: `${gateway} now runs ${platform} ${current}`,
      help: <>It’s back online for everyone. {notes()}</>,
      control: <StatusWord tone="ok" icon="check">Updated</StatusWord>,
    };
    if (value.available && latest) return {
      title: `${gateway} can update to ${platform} ${latest.version}`,
      help: <>It runs {current} now. {notes()}</>,
      control: button(`Update ${gateway}`),
    };
    if (!latest) return { title: `${gateway} runs ${platform} ${current}`, help: `${platform} couldn’t check for a new version.` };
    return { title: `${gateway} runs ${platform} ${current}`, help: notes(), control: <StatusWord tone="ok" icon="check">Up to date</StatusWord> };
  });

  const view = (value: Row) => <SettingRow
    label={<span class="gateway-update-title">
      <Show when={value.alert}><Icon name="triangle-alert" aria-hidden="true" /></Show>
      <span>{value.title}</span>
    </span>}
    help={value.help}
    below={value.detail ? <p class="gateway-update-detail">{value.detail}</p> : undefined}
  >{value.control}</SettingRow>;

  const dialogText = () => {
    const count = status()?.workingAgents.length ?? 0;
    const start = count === 0 ? `${gateway} restarts.`
      : `${gateway} waits for ${count} working ${count === 1 ? "agent" : "agents"} to finish, then restarts.`;
    return `${start} It’s offline for everyone until it’s back.`;
  };

  return <SettingsPage title="Updates" account
    lead={`The ${platform} version on ${gateway}, for everyone who uses it. Your desktop app updates separately.`}>
    <div class="gateway-update">
      <Show when={row()} fallback={
        <Show when={update().readFailed} fallback={<Loading label="Loading updates…" />}>
          <Notice onAction={() => void readGatewayUpdate(gateway)}>Couldn’t reach {gateway}.</Notice>
        </Show>
      }>{(value) =>
        // Failures are alerts. Each other change is a status message.
        <Switch>
          <Match when={value().alert}><div role="alert">{view(value())}</div></Match>
          <Match when={!value().alert}><div role="status">{view(value())}</div></Match>
        </Switch>
      }</Show>
    </div>
    <Show when={confirming()}>
      <ConfirmDialog sheet title={`Update ${gateway} to ${platform} ${version()}?`} description={dialogText()}
        confirmLabel={`Update ${gateway}`}
        onCancel={() => setConfirming(false)}
        onConfirm={async () => { await startGatewayUpdate(gateway); setConfirming(false); }} />
    </Show>
  </SettingsPage>;
}
