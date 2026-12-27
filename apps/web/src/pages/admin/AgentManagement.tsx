import { Icon } from "../../components/ui/Icon";
import { configuredPlatformName } from "../../lib/capabilities";
import "./AgentManagement.css";
import { Show, createSignal, createUniqueId } from "solid-js";
import { saveCliRuntimes, saveManagementMode, WarningRequired, type ManagementMode, type ManagementModeSetting } from "../../api/agent-management";
import { SubagentsSettings } from "../../components/SubagentsSettings";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Notice } from "../../components/ui/Notice";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Skeleton } from "../../components/ui/Skeleton";
import { SettingRow, SettingsPage, SettingsSection } from "../../components/settings";
import { createCachedRead } from "../../lib/cached-read";
import { cliRuntimesQuery, managementModeQuery } from "../../lib/page-reads";
import type { GatewayName } from "../../api/gateway";
import { useRequester } from "../../lib/requester";
import { AdminGatewayVisit, useAdminGateway } from "./AdminGatewayVisit";

const choices = [
  { value: "off", label: "Off" },
  { value: "superadmin", label: "Superadmins" },
  { value: "admin", label: "Admins" },
  { value: "anyone", label: "Anyone" },
] as const;

const agentLevelLines: Record<ManagementMode, string> = {
  off: "Nobody can create or edit agents in the app.",
  superadmin: "Only superadmins create and edit agents.",
  admin: "Admins and superadmins create and edit agents.",
  anyone: "Every approved user creates and edits their own agents. Admins and superadmins edit any agent they can chat with.",
};

const cliLevelLines: Record<ManagementMode, string> = {
  off: "Agents on these CLIs stay listed, but nobody can chat with them.",
  superadmin: "Only superadmins pick these CLIs and chat with agents on them.",
  admin: "Admins and superadmins pick these CLIs and chat with agents on them.",
  anyone: "Every approved user picks these CLIs and chats with agents on them.",
};

const cliAudiences = {
  superadmin: { who: "superadmins", allow: "Allow superadmins" },
  admin: { who: "admins and superadmins", allow: "Allow admins and superadmins" },
  anyone: { who: "every approved user", allow: "Allow everyone" },
};
const rank: Record<ManagementMode, number> = { off: 0, superadmin: 1, admin: 2, anyone: 3 };

function CliAccessDialog(props: {
  level: Exclude<ManagementMode, "off">;
  place: string;
  onConfirm(): void;
  onCancel(): void;
}) {
  const audience = () => cliAudiences[props.level];
  const risksId = createUniqueId();
  return <ConfirmDialog sheet class="cli-access-dialog" title={`Let ${audience().who} use the CLIs on ${props.place}?`}
    descriptionId={risksId} confirmLabel={audience().allow} onConfirm={props.onConfirm} onCancel={props.onCancel}>
    <ul class="cli-access-risks" id={risksId}>
      <li><Icon name="key-round" aria-hidden="true" /><span>They use the CLI logins on {props.place} in place of their own.</span></li>
      <li><Icon name="terminal" aria-hidden="true" /><span>The CLIs run with full access and no sandbox. Anyone you allow can run commands there as the user that runs {configuredPlatformName()}.</span></li>
      <li><Icon name="file-text" aria-hidden="true" /><span>Personal plans such as Claude Pro or Max don't allow shared use. Check each CLI provider's terms first.</span></li>
    </ul>
  </ConfirmDialog>;
}

function PermissionRow(props: {
  title: string;
  description: string;
  levelLines: Record<ManagementMode, string>;
  configKey: string;
  setting: ManagementModeSetting;
  cliGatewayLabel?: string;
  save(level: ManagementMode, warningAccepted?: boolean): Promise<void>;
}) {
  const id = createUniqueId();
  const [saving, setSaving] = createSignal<ManagementMode>();
  const [confirming, setConfirming] = createSignal<Exclude<ManagementMode, "off">>();
  const [failed, setFailed] = createSignal(false);
  const selected = () => saving() ?? props.setting.mode;

  function pick(level: ManagementMode) {
    if (saving() || confirming() || props.setting.locked) return;
    setFailed(false);
    if (level === props.setting.mode) return;
    if (props.cliGatewayLabel && level !== "off" && rank[level] > rank[props.setting.mode]) {
      setConfirming(level);
    } else {
      void save(level);
    }
  }

  async function save(level: ManagementMode, warningAccepted?: boolean) {
    setSaving(level);
    try {
      await props.save(level, warningAccepted);
    } catch (error) {
      if (props.cliGatewayLabel && level !== "off" && error instanceof WarningRequired) {
        setConfirming(level);
      } else {
        setFailed(true);
      }
    } finally {
      setSaving(undefined);
    }
  }

  return <>
    <SettingRow top
      label={<span id={`${id}-title`}>{props.title}</span>}
      help={<span id={`${id}-description`}>{props.description}</span>}
      below={<>
        <p class="permission-level" id={`${id}-level`} aria-live="polite">{props.levelLines[selected()]}</p>
        <Show when={props.setting.locked}>
          <p class="permission-lock" id={`${id}-lock`}>
            <Icon name="lock" aria-hidden="true" />
            <span>Set in <code>mage.json</code>. Remove <code>{props.configKey}</code> there to change it here.</span>
          </p>
        </Show>
        <Show when={failed()}>
          <p class="permission-error" role="alert"><Icon name="circle-alert" aria-hidden="true" />Couldn't save. Try again.</p>
        </Show>
      </>}>
      <SegmentedControl aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description ${id}-level${props.setting.locked ? ` ${id}-lock` : ""}`}
        options={choices} value={selected()} onChange={pick} locked={props.setting.locked} busy={saving()} />
    </SettingRow>
    <Show when={props.cliGatewayLabel}>{(place) =>
      <Show when={confirming()} keyed>{(level) =>
        <CliAccessDialog level={level} place={place()} onCancel={() => setConfirming(undefined)}
          onConfirm={() => { setConfirming(undefined); void save(level, true); }} />
      }</Show>
    }</Show>
  </>;
}

export default function AgentManagement() {
  const gateway = useAdminGateway();
  const requester = useRequester(gateway);
  const subagentsOff = () => requester().ready && !requester().unknown && !requester().isExtensionEnabled("subagents");
  return <SettingsPage account title="Agent management"
    lead={subagentsOff() ? "Who builds agents, and who runs them on the server’s CLIs."
      : "Who builds agents, who runs them on the server's CLIs, and the models agents hand work to."}>
    <AdminGatewayVisit gateway={gateway} superadmin>
      {(visit) => <ManagementSettings gateway={visit.gateway} subagents={visit.requester().isExtensionEnabled("subagents")} />}
    </AdminGatewayVisit>
  </SettingsPage>;
}

function ManagementSettings(props: { gateway: GatewayName; subagents: boolean }) {
  const setting = createCachedRead(() => managementModeQuery(props.gateway));
  const cli = createCachedRead(() => cliRuntimesQuery(props.gateway));
  const place = () => props.gateway ?? "the gateway's server";
  return <>
    <SettingsSection title="Permissions">
      <Show when={setting.loading() && !setting.data()}><Skeleton rows={3} label="Loading" /></Show>
      <Show when={setting.error()}>
        <Notice onAction={() => void setting.refetch()}>Couldn't load agent management.</Notice>
      </Show>
      <Show when={setting.data()}>
        {(current) => <PermissionRow title="Who can create and edit agents" description={`Applies to the Agents page and agent settings on ${place()}.`}
          levelLines={agentLevelLines} configKey="agentManagement" setting={current()}
          save={async (level) => { const saved = await saveManagementMode(level, props.gateway); setting.mutate(() => saved); }} />}
      </Show>
      <Show when={cli.error()}>
        <Notice onAction={() => void cli.refetch()}>Couldn't load who can use the server's CLIs.</Notice>
      </Show>
      <Show when={cli.data()}>
        {(current) => <PermissionRow title="Who can use the server's CLIs"
          description={`Agents can run on coding CLIs installed on ${place()}, such as Claude Code or Codex, with full access and no sandbox. Also sets who sees the usage rings.`}
          levelLines={cliLevelLines} configKey="cliRuntimes.multiUser" setting={current()} cliGatewayLabel={place()}
          save={async (level, warningAccepted) => { const saved = await saveCliRuntimes(level, props.gateway, warningAccepted); cli.mutate(() => saved); }} />}
      </Show>
    </SettingsSection>
    <Show when={props.subagents}>
      <SettingsSection title="Subagents" help={`Models agents on ${place()} can hand work to.`}>
        <div class="agent-management-subagents-body">
          <SubagentsSettings gateway={props.gateway} place={place()} embedded cliMode={cli.data()?.mode} />
        </div>
      </SettingsSection>
    </Show>
  </>;
}
