import { Icon } from "../../components/ui/Icon";
import { configuredPlatformName } from "../../lib/capabilities";
import "./AgentManagement.css";
import { Show, createUniqueId } from "solid-js";
import { saveCliRuntimes, saveContextAccess, saveManagementMode, WarningRequired, type ManagementMode } from "../../api/agent-management";
import { SubagentsSettings } from "../../components/SubagentsSettings";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/Skeleton";
import { PermissionRow, permissionRank, type PermissionConfirmation, type PermissionLevel, SettingsPage, SettingsSection } from "../../components/settings";
import { createCachedRead } from "../../lib/cached-read";
import { cliRuntimesQuery, contextAccessQuery, managementModeQuery } from "../../lib/page-reads";
import type { GatewayName } from "../../api/gateway";
import { useRequester } from "../../lib/requester";
import { AdminGatewayVisit, useAdminGateway } from "./AdminGatewayVisit";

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

const contextLevelLines: Record<ManagementMode, string> = {
  off: "Nobody sees the Context tab.",
  superadmin: "Only superadmins see the Context tab.",
  admin: "Admins and superadmins see the Context tab.",
  anyone: "Every approved user sees the Context tab.",
};

const cliAudiences = {
  superadmin: { who: "superadmins", allow: "Allow superadmins" },
  admin: { who: "admins and superadmins", allow: "Allow admins and superadmins" },
  anyone: { who: "every approved user", allow: "Allow everyone" },
};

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

/** Widening who can use the server's CLIs asks first, and so does a gateway that requires the accepted warning. */
function cliConfirmation(place: string): PermissionConfirmation {
  return {
    needed: (level, current) => level !== "off" && permissionRank[level] > permissionRank[current],
    isRequired: (error, level) => level !== "off" && error instanceof WarningRequired,
    dialog: (level, onConfirm, onCancel) =>
      <CliAccessDialog level={level as Exclude<PermissionLevel, "off">} place={place} onConfirm={onConfirm} onCancel={onCancel} />,
  };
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
  const context = createCachedRead(() => contextAccessQuery(props.gateway));
  const place = () => props.gateway ?? "the gateway's server";
  return <>
    <SettingsSection title="Permissions">
      <Show when={setting.loading() && !setting.data()}><Skeleton rows={3} label="Loading" /></Show>
      <Show when={setting.error()}>
        <Notice onAction={() => void setting.refetch()}>Couldn't load agent management.</Notice>
      </Show>
      <Show when={setting.data()}>
        {(current) => <PermissionRow title="Who can create and edit agents" description={`Applies to the Agents page and agent settings on ${place()}.`}
          levelLine={(level) => agentLevelLines[level]} configKey="agentManagement" value={current().mode} locked={current().locked}
          save={async (level) => { const saved = await saveManagementMode(level, props.gateway); setting.mutate(() => saved); }} />}
      </Show>
      <Show when={cli.error()}>
        <Notice onAction={() => void cli.refetch()}>Couldn't load who can use the server's CLIs.</Notice>
      </Show>
      <Show when={cli.data()}>
        {(current) => <PermissionRow title="Who can use the server's CLIs"
          description={`Agents can run on coding CLIs installed on ${place()}, such as Claude Code or Codex, with full access and no sandbox. Also sets who sees the usage rings.`}
          levelLine={(level) => cliLevelLines[level]} configKey="cliRuntimes.multiUser" value={current().mode} locked={current().locked}
          confirmation={cliConfirmation(place())}
          save={async (level, warningAccepted) => { const saved = await saveCliRuntimes(level, props.gateway, warningAccepted); cli.mutate(() => saved); }} />}
      </Show>
      <Show when={context.error() && (context.error() as { status?: number }).status !== 404}>
        <Notice onAction={() => void context.refetch()}>Couldn't load who can see context and cost.</Notice>
      </Show>
      <Show when={context.data()}>
        {(current) => <PermissionRow title="Who can see context and cost"
          description="Adds a Context tab to the Memory panel of agent chats: what fills the context, the cache hit rate and the cost at list prices. People see it for their own chats only."
          levelLine={(level) => contextLevelLines[level]} configKey="contextDetails.multiUser" value={current().mode} locked={current().locked}
          save={async (level) => { const saved = await saveContextAccess(level, props.gateway); context.mutate(() => saved); }} />}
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
