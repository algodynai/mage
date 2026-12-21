import { For, Show, type JSX } from "solid-js";
import { A } from "@solidjs/router";
import type { GatewayName } from "../api/gateway";
import { skillPath, type SkillRow } from "../api/skills";
import { AgentSkillTabs } from "./AgentSkillTabs";
import { ListRow, ListRows, SettingsSection } from "./settings";
import { ActionMenu, type ActionMenuItem } from "./ui/ActionMenu";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Icon } from "./ui/Icon";
import { WarningBox } from "./ui/Notice";
import { StatusWord } from "./ui/StatusWord";
import { Switch } from "./ui/Switch";
import "./SkillAdminSections.css";

export type SkillAdminUserRow = SkillRow & { enabledCount: number; collisions: string[]; ownerActive: boolean; ownerId: string };
export type SkillAdminSystemRow = SkillRow & { agents?: string[] };
export type SkillAdminData = { skills: SkillAdminUserRow[]; agent: SkillRow[]; system: SkillAdminSystemRow[] };
export type SkillAdminVariant = "single" | "multi";

const updatedLabel = (value: string | null) => value ? `Updated ${new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : undefined;

/** The three sections of the admin Skills page, shared with the local Skills page. */
export function SkillAdminSections(props: {
  variant: SkillAdminVariant;
  multiUser: boolean;
  gateway?: GatewayName;
  data: SkillAdminData;
  locked: boolean;
  userName?: (id: string) => string;
  selectedAgent: string | undefined;
  onSelectAgent: (agentId: string) => void;
  onRestore: (row: SkillAdminUserRow) => void;
  onDisable: (row: SkillAdminUserRow) => void;
  onTransfer?: (row: SkillAdminUserRow) => void;
  onDelete: (row: SkillAdminUserRow) => void;
  onMakeDefault: (row: SkillRow) => void;
  onSystem?: (row: SkillRow, next: boolean) => void;
}) {
  const single = () => props.variant === "single";
  const multi = () => props.variant === "multi";
  const name = (row: SkillRow) => <Show when={!props.locked} fallback={row.name}><A href={skillPath(row.id, props.gateway)}>{row.name}</A></Show>;
  const collisionNames = (row: SkillAdminUserRow) => row.collisions.map((id) => props.data.system.find((skill) => skill.id === id)?.name ?? id).join(", ");
  const access = (row: SkillAdminUserRow) => row.shares.length === 0
    ? "Private"
    : row.shares.map((share) => share.kind === "all" ? "Everyone · view" : `${props.userName?.(share.id) ?? "Unknown user"} · ${share.mode === "write" ? "edit" : "view"}`).join(", ");
  const meta = (row: SkillAdminUserRow): JSX.Element | undefined => {
    if (single()) return updatedLabel(row.updatedAt);
    return <>{row.ownerName}<Show when={props.multiUser && !row.ownerActive}> <span class="skill-meta-warn">· Owner inactive</span></Show>{" · "}{access(row)}{` · Enabled by ${row.enabledCount} ${row.enabledCount === 1 ? "user" : "users"}`}{row.updatedAt ? ` · ${updatedLabel(row.updatedAt)}` : ""}</>;
  };
  const menuItems = (row: SkillAdminUserRow) => {
    const items: ActionMenuItem[] = [];
    const platformWide = row.shares.some((share) => share.kind === "all");
    if (props.onTransfer) items.push({ label: "Transfer…", icon: "arrow-right-left", disabled: props.locked, onSelect: () => props.onTransfer?.(row) });
    if (platformWide && !row.disabledByAdmin) items.push({ label: multi() ? "Disable for everyone" : "Disable", icon: "circle-slash", disabled: props.locked, onSelect: () => props.onDisable(row) });
    if (platformWide) items.push({ label: "Delete", icon: "trash-2", danger: true, disabled: props.locked, onSelect: () => props.onDelete(row) });
    return items;
  };
  const userHelp = () => single()
    ? "Skills you uploaded, created or imported. Disable one to keep it without agents using it."
    : "Skills that people upload, create or import. Each user turns them on for all the agents they can use.";
  const workspaceHelp = () => single()
    ? "A skill in one agent’s workspace helps only that agent. Make it default to give it to every agent."
    : "A skill in one agent’s workspace helps only that agent. Mark it System to hide it from the Skills page, or make it default to give it to every agent.";
  const workspaceEmpty = () => single() ? "None of your agents has skills in its workspace." : "No agent workspace skills.";
  return <>
    <SettingsSection title={single() ? "Your skills" : "User skills"} count={props.data.skills.length} help={userHelp()}>
      <Show when={props.data.skills.length} fallback={<p class="skill-empty">{single() ? "No skills yet. They show here after you upload, create or import a skill." : "No user skills yet. They show here after someone uploads, creates or imports a skill."}</p>}>
        <ListRows><For each={props.data.skills}>{(row) => <ListRow tileless name={name(row)} description={row.description} meta={meta(row)}
          nameAside={<>
            <Show when={row.disabledByAdmin}><StatusWord tone="mute">{single() ? "Disabled" : "Disabled by admin"}</StatusWord></Show>
            <Show when={row.collisions.length}>
              <span title="A system skill with the same name takes precedence."><StatusWord tone="warn" icon="triangle-alert">Same name as {collisionNames(row)}</StatusWord></span>
            </Show>
          </>}
          actions={row.disabledByAdmin || menuItems(row).length ? <>
            <Show when={row.disabledByAdmin}>
              <Button size="sm" disabled={props.locked} aria-label={`Restore ${row.name}`} onClick={() => props.onRestore(row)}>Restore</Button>
            </Show>
            <Show when={menuItems(row).length}>
              <ActionMenu class="settings-row-menu-trigger" label={`Actions for ${row.name}`} disabled={props.locked} separateDanger fitViewport
                trigger={<Icon name="ellipsis" aria-hidden="true" />} items={menuItems(row)} />
            </Show>
          </> : undefined} />}</For></ListRows>
      </Show>
    </SettingsSection>
    <SettingsSection title="Always on" count={props.data.system.length} help="Every agent has these. Built-in skills come with Mage.">
      <Show when={multi() && props.data.system.length === 0} fallback={
        <ListRows><For each={props.data.system}>{(row) => <ListRow tileless name={name(row)} description={row.description}
          meta={`${row.kind === "builtin" ? "Comes with Mage" : "Default"} · ${row.agents?.length ? `Agents: ${row.agents.join(", ")}` : "All agents"}`} />}</For></ListRows>
      }>
        <p class="skill-empty">No system skills.</p>
      </Show>
    </SettingsSection>
    <SettingsSection title="From agent workspaces" help={workspaceHelp()}>
      <Show when={props.data.agent.length} fallback={<p class="skill-empty">{workspaceEmpty()}</p>}>
        <AgentSkillTabs flat workspaceOrder={single()} disabled={props.locked} rows={props.data.agent} selected={props.selectedAgent} onSelect={props.onSelectAgent}
          renderRow={(row) => <ListRow tileless name={name(row)} description={row.description}
            actions={<>
              <Button size="sm" disabled={props.locked} icon={multi() ? "share-2" : undefined} title={multi() ? "Move to the default skills, for all agents" : undefined}
                aria-label={`Make ${row.name} a default skill`} onClick={() => props.onMakeDefault(row)}>Make default</Button>
              <Show when={props.onSystem}>{(onSystem) =>
                <span class="skill-system-switch" title="Hide it from the Skills page. The agent still uses it.">
                  <Switch checked={row.system === true} disabled={props.locked} aria-label={`Mark ${row.name} as system`} onChange={(next) => onSystem()(row, next)} />
                  <span aria-hidden="true">System</span>
                </span>}</Show>
            </>} />} />
      </Show>
    </SettingsSection>
  </>;
}

/** The Make default confirmation with its outside-files check. */
export function MakeDefaultDialog(props: {
  variant: SkillAdminVariant;
  name: string;
  agentName: string;
  checking: boolean;
  outsidePaths: string[];
  error?: string;
  disabled?: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const description = () => props.variant === "multi"
    ? `It moves from ${props.agentName}’s workspace to the default skills, and is removed from the workspace. Every agent gets it, always on.`
    : `It moves from ${props.agentName}’s workspace to the default skills. Every agent gets it, always on.`;
  return <ConfirmDialog sheet title={`Make ${props.name} a default skill?`} description={description()}
    confirmLabel={props.outsidePaths.length ? "Make default anyway" : "Make default"}
    error={props.error} disabled={props.checking || props.disabled}
    onCancel={props.onCancel} onConfirm={props.onConfirm}>
    <Show when={props.checking}><p role="status">Checking file paths…</p></Show>
    <Show when={props.outsidePaths.length}>
      <div class="skill-paths"><WarningBox>
        This skill refers to files outside its folder. Other agents may not have them:
        <For each={props.outsidePaths.slice(0, 8)}>{(path) => <code>{path}</code>}</For>
        <Show when={props.outsidePaths.length > 8}>And {props.outsidePaths.length - 8} more.</Show>
      </WarningBox></div>
    </Show>
  </ConfirmDialog>;
}

/** The delete confirmation, with the platform-wide copy or the local one. */
export function DeleteSkillDialog(props: { variant: SkillAdminVariant; name: string; error?: string; disabled?: boolean; onCancel: () => void; onConfirm: () => void | Promise<void> }) {
  const description = () => props.variant === "multi"
    ? `Delete ${props.name} for its owner and everyone it is shared with? This cannot be undone.`
    : `${props.name} is deleted for good. Agents stop using it.`;
  return <ConfirmDialog sheet title={props.variant === "multi" ? "Delete platform-wide skill" : "Delete this skill?"} description={description()}
    confirmLabel="Delete" danger error={props.error} disabled={props.disabled} onCancel={props.onCancel} onConfirm={props.onConfirm} />;
}
