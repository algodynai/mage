import { A } from "@solidjs/router";
import { For, Index, Show, createMemo, createSignal, createUniqueId } from "solid-js";
import type { GatewayName } from "../api/gateway";
import type { DashboardRecipient } from "../api/dashboards";
import type { SkillDetail, SkillShare } from "../api/skills";
import type { Agent } from "../api/types";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { Icon } from "../components/ui/Icon";
import { Switch } from "../components/ui/Switch";
import { ActionMenu, type ActionMenuItem } from "../components/ui/ActionMenu";
import { Button } from "../components/ui/Button";
import { renderMarkdown } from "../lib/markdown";
import type { createSkillAgents, SkillAgentRow } from "../lib/skill-agents";
import { UserAvatar } from "../components/UserAvatar";
import { formatSkillDate, formatSkillSize, skillBackLink, skillDetailAccess, skillFileIcon, skillSize } from "../lib/skill-page";
import { skillAgentWireId } from "../lib/skills-sidebar";
import "./SkillPage.css";

type SkillAgentsState = ReturnType<typeof createSkillAgents>;

type TabId = "instructions" | "files";

/** One skill page visit: header, rendered instructions with tabs, and the properties column. */
export function SkillPage(props: {
  skill: SkillDetail;
  gateway: GatewayName;
  agentsState: SkillAgentsState;
  directory: () => Map<string, Agent>;
  multiUser: boolean;
  linkedGateways: boolean;
  recipients: () => Map<string, DashboardRecipient>;
  versionCount: () => number | undefined;
  unknown: boolean;
  onOpenVersions: (skill: SkillDetail) => void;
  onUploadNewVersion: (skill: SkillDetail) => void;
  onShare: (skill: SkillDetail) => void;
  onDelete: (skill: SkillDetail) => void;
}) {
  const uid = createUniqueId();
  const [tab, setTab] = createSignal<TabId>("instructions");
  let instructionsTab: HTMLButtonElement | undefined;
  let filesTab: HTMLButtonElement | undefined;
  const back = () => skillBackLink(props.skill, props.gateway);
  const menuItems = (): ActionMenuItem[] => {
    const skill = props.skill;
    const disabled = props.unknown;
    const items: ActionMenuItem[] = [];
    if (skill.canWrite && skill.kind === "user") {
      items.push({ label: "Upload new version", detail: "Zip or folder with the same name", icon: "upload", disabled, onSelect: () => props.onUploadNewVersion(skill) });
      items.push({ label: "Version history", icon: "history", disabled, onSelect: () => props.onOpenVersions(skill) });
    }
    if (skill.canManage) {
      items.push({ label: "Delete", icon: "trash-2", danger: true, disabled, onSelect: () => props.onDelete(skill) });
    }
    return items;
  };
  const tabIds: Record<TabId, { tab: string; panel: string }> = {
    instructions: { tab: `skill-tab-${uid}-instructions`, panel: `skill-panel-${uid}-instructions` },
    files: { tab: `skill-tab-${uid}-files`, panel: `skill-panel-${uid}-files` },
  };
  const select = (next: TabId) => setTab(next);
  const onTabKey = (event: KeyboardEvent, current: TabId) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next: TabId = current === "instructions" ? "files" : "instructions";
    select(next);
    (next === "instructions" ? instructionsTab : filesTab)?.focus();
  };
  return <div class="skill-page">
    <A class="skill-back" href={back().href}><Icon name="arrow-left" aria-hidden="true" />{back().label}</A>
    <header class="skill-header">
      <div class="skill-header-text">
        <h1>{props.skill.name}</h1>
        <Show when={props.skill.description}><p class="skill-lead">{props.skill.description}</p></Show>
      </div>
      <div class="skill-header-actions">
        <Show when={props.multiUser && props.skill.canManage}>
          <Button variant="secondary" icon="user-plus" disabled={props.unknown} onClick={() => props.onShare(props.skill)}>Share</Button>
        </Show>
        <Show when={menuItems().length > 0}>
          <ActionMenu class="skill-more" label={`More for ${props.skill.name}`} trigger={<Icon name="ellipsis" aria-hidden="true" />}
            appearance="batch" separateDanger fitViewport items={menuItems()} />
        </Show>
      </div>
    </header>
    <div class="skill-doc">
      <div class="skill-main">
        <div class="skill-tabs" role="tablist" aria-label="Skill content">
          <button ref={instructionsTab} id={tabIds.instructions.tab} type="button" role="tab" class="skill-tab"
            aria-selected={tab() === "instructions"} aria-controls={tabIds.instructions.panel} tabIndex={tab() === "instructions" ? 0 : -1}
            onClick={() => select("instructions")} onKeyDown={(event) => onTabKey(event, "instructions")}>Instructions</button>
          <button ref={filesTab} id={tabIds.files.tab} type="button" role="tab" class="skill-tab"
            aria-selected={tab() === "files"} aria-controls={tabIds.files.panel} tabIndex={tab() === "files" ? 0 : -1}
            onClick={() => select("files")} onKeyDown={(event) => onTabKey(event, "files")}>Files <span class="n">{props.skill.files.length}</span></button>
        </div>
        <div id={tabIds.instructions.panel} role="tabpanel" aria-labelledby={tabIds.instructions.tab} hidden={tab() !== "instructions"}>
          <div aria-label="Skill instructions" class="skill-md" innerHTML={renderMarkdown(props.skill.skillMd, { stripFrontmatter: true })} />
        </div>
        <div id={tabIds.files.panel} role="tabpanel" aria-labelledby={tabIds.files.tab} hidden={tab() !== "files"}>
          <ul class="skill-files" aria-label="Skill files">
            <For each={props.skill.files}>{(file) => <li class="skill-file">
              <Icon name={skillFileIcon(file.path)} aria-hidden="true" />
              <span class="skill-file-path" title={file.path}>{file.path}</span>
              <span class="skill-file-size">{formatSkillSize(file.size)}</span>
            </li>}</For>
          </ul>
        </div>
      </div>
      <aside class="skill-aside" aria-label="About this skill">
        <Show when={props.skill.kind === "user"}>
          <AgentsBlock state={props.agentsState} gateway={props.gateway} directory={props.directory} linkedGateways={props.linkedGateways} />
        </Show>
        <DetailsBlock skill={props.skill} gateway={props.gateway} multiUser={props.multiUser} linkedGateways={props.linkedGateways}
          recipients={props.recipients} versionCount={props.versionCount} onOpenVersions={props.onOpenVersions} />
      </aside>
    </div>
  </div>;
}

function AgentFace(props: { row: SkillAgentRow; gateway: GatewayName; directory: () => Map<string, Agent> }) {
  const wireId = () => skillAgentWireId(props.row.key, props.gateway);
  const avatar = () => props.directory().get(wireId())?.avatar ?? (props.gateway === undefined ? props.row.avatar : undefined);
  return <span class="skill-agent-face" aria-hidden="true"><AgentAvatarFill agentId={wireId()} avatar={avatar()} /></span>;
}

function AgentsBlock(props: { state: SkillAgentsState; gateway: GatewayName; directory: () => Map<string, Agent>; linkedGateways: boolean }) {
  const rows = () => props.state.rows() ?? [];
  const count = () => rows().filter((row) => row.enabled).length;
  const others = createMemo(() => props.linkedGateways ? [...props.directory().values()].filter((agent) => agent.gateway !== props.gateway) : []);
  return <div class="skill-block">
    <h3>Agents<span class="r">{count()} of {rows().length} on</span></h3>
    <p class="skill-block-hint">Your agents that use this skill. Each agent’s settings panel in chat has the same switches.</p>
    <Show when={props.state.rows()}>
      <Index each={rows()}>{(row) => {
        const item = () => row();
        return <Show when={item().canToggle} fallback={<div class="skill-agent-row" aria-disabled="true">
          <AgentFace row={item()} gateway={props.gateway} directory={props.directory} />
          <span class="skill-agent-name">{item().agentName}</span>
          <span class="skill-agent-why">Can’t load skills</span>
        </div>}>
          <div class="skill-agent-row" onClick={(event) => { if ((event.target as Element).closest(".ui-switch")) return; void props.state.toggle(item()); }}>
            <AgentFace row={item()} gateway={props.gateway} directory={props.directory} />
            <span class="skill-agent-name">{item().agentName}</span>
            <Switch checked={item().enabled} label={`On for ${item().agentName}`} disabled={props.state.pending().has(item().key)} onChange={() => void props.state.toggle(item())} />
          </div>
        </Show>;
      }}</Index>
      <Show when={rows().length === 0}><p class="skill-agents-empty">No agents on this gateway.</p></Show>
    </Show>
    <For each={others()}>{(agent) => <div class="skill-agent-row" aria-disabled="true">
      <span class="skill-agent-face" aria-hidden="true"><AgentAvatarFill agentId={agent.id} avatar={agent.avatar} /></span>
      <span class="skill-agent-name">{agent.name}<span class="at">@{agent.gateway ?? "This computer"}</span></span>
      <span class="skill-agent-why">Other gateway</span>
    </div>}</For>
    <Show when={props.state.readError()}>{(message) => <p class="skill-agents-error" role="alert">{message()} <button type="button" class="skill-link-button" onClick={() => void props.state.retry()}>Retry</button></p>}</Show>
    <Show when={props.state.toggleError()}>{(message) => <p class="skill-agents-error" role="alert">{message()}</p>}</Show>
  </div>;
}

type AccessView =
  | { kind: "text"; text: string }
  | { kind: "icon"; icon: "lock"; text: string }
  | { kind: "person"; person: DashboardRecipient; text: string; mode: "read" | "write" };

function accessView(skill: SkillDetail, multiUser: boolean, recipients: Map<string, DashboardRecipient>): AccessView | undefined {
  if (!skillDetailAccess(skill, multiUser)) return undefined;
  if (!skill.canManage) {
    return { kind: "text", text: `${skill.ownerName ?? "Unknown owner"} · You can ${skill.mode === "write" ? "edit" : "view"}` };
  }
  const shares = skill.shares ?? [];
  if (!shares.length) return { kind: "icon", icon: "lock", text: "Only you" };
  if (shares.some((share) => share.kind === "all")) return { kind: "text", text: "Everyone can view" };
  const users = shares.filter((share): share is Extract<SkillShare, { kind: "user" }> => share.kind === "user");
  const people = users.map((share) => recipients.get(share.id));
  if (!users.length || people.some((person) => !person)) {
    return { kind: "text", text: `${users.length} ${users.length === 1 ? "person" : "people"}` };
  }
  const first = people[0]!;
  if (users.length === 1) {
    return { kind: "person", person: first, mode: users[0].mode, text: `${first.name} can ${users[0].mode === "write" ? "edit" : "view"}` };
  }
  const others = users.length - 1;
  return { kind: "person", person: first, mode: users[0].mode, text: `${first.name} and ${others} ${others === 1 ? "other" : "others"}` };
}

function DetailsBlock(props: {
  skill: SkillDetail;
  gateway: GatewayName;
  multiUser: boolean;
  linkedGateways: boolean;
  recipients: () => Map<string, DashboardRecipient>;
  versionCount: () => number | undefined;
  onOpenVersions: (skill: SkillDetail) => void;
}) {
  const access = createMemo(() => accessView(props.skill, props.multiUser, props.recipients()));
  const updated = () => formatSkillDate(props.skill.updatedAt);
  const versionsLabel = () => {
    const count = props.versionCount();
    return count === undefined ? "Version history" : `${count} ${count === 1 ? "version" : "versions"}`;
  };
  return <div class="skill-block">
    <h3>Details</h3>
    <dl class="skill-props">
      <Show when={props.skill.kind === "builtin" || props.skill.kind === "default"}>
        <dt>Use</dt><dd><Icon name="lock" aria-hidden="true" />Always on</dd>
      </Show>
      <Show when={props.skill.disabledByAdmin}>
        <dt>Status</dt><dd class="skill-props-warning">Disabled by admin</dd>
      </Show>
      <Show when={access()}>{(view) => <>
        <dt>Access</dt>
        <dd>
          <Show when={view().kind === "icon"}><Icon name="lock" aria-hidden="true" /></Show>
          <Show when={view().kind === "person" ? (view() as Extract<AccessView, { kind: "person" }>).person : undefined}>{(person) => <UserAvatar class="skill-prop-avatar" name={person().name} email={person().email} image={person().image} />}</Show>
          {view().text}
        </dd>
      </>}</Show>
      <Show when={updated()}>{(date) => <><dt>Updated</dt><dd>{date()}</dd></>}</Show>
      <Show when={props.skill.canWrite && props.skill.kind === "user"}>
        <dt>Versions</dt><dd><button type="button" class="skill-versions-link" onClick={() => props.onOpenVersions(props.skill)}>{versionsLabel()}</button></dd>
      </Show>
      <dt>Size</dt><dd>{skillSize(props.skill.files)}</dd>
      <Show when={props.linkedGateways}>
        <dt>Gateway</dt>
        <dd>
          <Show when={props.gateway !== undefined} fallback={<><Icon name="laptop" aria-hidden="true" />This computer</>}>
            <Icon name="server" aria-hidden="true" />{props.gateway}
          </Show>
        </dd>
      </Show>
    </dl>
  </div>;
}
