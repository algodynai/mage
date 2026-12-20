import { A } from "@solidjs/router";
import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { checkSkillDefault, deleteSkill, fetchAdminSkills, makeSkillDefault, setSkillAdminDisabled, skillPath, type SkillRow } from "../api/skills";
import { AgentSkillTabs } from "../components/AgentSkillTabs";
import { ListRow, ListRows, SettingsPage, SettingsSection } from "../components/settings";
import { ActionMenu } from "../components/ui/ActionMenu";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { Icon } from "../components/ui/Icon";
import { Notice, WarningBox } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { StatusWord } from "../components/ui/StatusWord";
import "./LocalSkills.css";

export default function LocalSkills() {
  const [skills, { refetch }] = createResource(() => fetchAdminSkills());
  const data = () => skills.state === "pending" || skills.error ? undefined : skills.latest;
  const [busy, setBusy] = createSignal(false);
  const [unknown, setUnknown] = createSignal(false);
  const [error, setError] = createSignal("");
  const locked = () => busy() || unknown();
  const [agentTab, setAgentTab] = createSignal<string>();
  const [deleting, setDeleting] = createSignal<SkillRow>();
  const [makingDefault, setMakingDefault] = createSignal<SkillRow>();
  const [defaultCheck] = createResource(() => makingDefault()?.id, (id) => checkSkillDefault(id).catch(() => ({ outsidePaths: [] })));
  const paths = () => defaultCheck.loading ? [] : defaultCheck()?.outsidePaths ?? [];
  let disposed = false;
  onCleanup(() => { disposed = true; });

  async function reread() {
    try { await refetch(); } catch { /* The resource exposes the failure. */ }
    if (!disposed) setUnknown(Boolean(skills.error));
  }

  async function run(write?: () => Promise<unknown>) {
    if (busy() || (write && unknown())) return;
    setBusy(true);
    setError("");
    try {
      if (write) await write();
    } catch (cause) {
      if (!disposed) setError(cause instanceof Error ? cause.message : "Unable to update skill.");
    }
    // A write can commit before its response fails. Hold the controls until a fresh read succeeds.
    if (!disposed) await reread();
    if (!disposed) setBusy(false);
  }

  const name = (row: SkillRow) => <Show when={!locked()} fallback={row.name}><A href={skillPath(row.id)}>{row.name}</A></Show>;
  return <SettingsPage title="Skills on this computer" lead={<>Your skills, the skills every agent gets, and the skills in each agent’s workspace. Turn skills on for an agent in <A class="local-skills-lead-link" href="/skills">Skills</A>.</>}>
    <div class="local-skills">
      <Show when={skills.loading && !data()}><Skeleton rows={3} label="Loading skills" /></Show>
      <Show when={skills.error || error()}><Notice busy={busy()} onAction={() => void run()}>{error() || "Couldn’t load the skills on this computer."}</Notice></Show>
      <Show when={data()}>{(result) => <>
        <SettingsSection title="Your skills" count={result().skills.length} help="Skills you uploaded, created or imported. Disable one to keep it without agents using it.">
          <Show when={result().skills.length} fallback={<p class="local-skills-empty">No skills yet. They show here after you upload, create or import a skill.</p>}>
            <ListRows><For each={result().skills}>{(row) => {
              const platformWide = row.shares.some((share) => share.kind === "all");
              const collisionNames = () => row.collisions.map((id) => result().system.find((skill) => skill.id === id)?.name ?? id).join(", ");
              return <ListRow tileless name={name(row)} description={row.description}
                meta={row.updatedAt ? `Updated ${new Date(row.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : undefined}
                nameAside={<>
                  <Show when={row.disabledByAdmin}><StatusWord tone="mute">Disabled</StatusWord></Show>
                  <Show when={row.collisions.length}>
                    <span title="A system skill with the same name takes precedence."><StatusWord tone="warn" icon="triangle-alert">Same name as {collisionNames()}</StatusWord></span>
                  </Show>
                </>}
                actions={row.disabledByAdmin || platformWide ? <>
                  <Show when={row.disabledByAdmin}>
                    <Button size="sm" disabled={locked()} aria-label={`Restore ${row.name}`} onClick={() => void run(() => setSkillAdminDisabled(row.id, false))}>Restore</Button>
                  </Show>
                  <Show when={platformWide}>
                    <ActionMenu class="settings-row-menu-trigger" label={`Actions for ${row.name}`} disabled={locked()} separateDanger fitViewport
                      trigger={<Icon name="ellipsis" aria-hidden="true" />} items={[
                        ...(row.disabledByAdmin ? [] : [{ label: "Disable", icon: "circle-slash" as const, disabled: locked(), onSelect: () => void run(() => setSkillAdminDisabled(row.id, true)) }]),
                        { label: "Delete", icon: "trash-2", danger: true, disabled: locked(), onSelect: () => setDeleting(row) },
                      ]} />
                  </Show>
                </> : undefined} />;
            }}</For></ListRows>
          </Show>
        </SettingsSection>
        <SettingsSection title="Always on" count={result().system.length} help="Every agent has these. Built-in skills come with Mage.">
          <ListRows><For each={result().system}>{(row) => <ListRow tileless name={name(row)} description={row.description}
            meta={`${row.kind === "builtin" ? "Comes with Mage" : "Default"} · ${row.agents?.length ? `Agents: ${row.agents.join(", ")}` : "All agents"}`} />}</For></ListRows>
        </SettingsSection>
        <SettingsSection title="From agent workspaces" help="A skill in one agent’s workspace helps only that agent. Make it default to give it to every agent.">
          <Show when={result().agent.length} fallback={<p class="local-skills-empty">None of your agents has skills in its workspace.</p>}>
            <AgentSkillTabs flat workspaceOrder disabled={locked()} rows={result().agent} selected={agentTab()} onSelect={setAgentTab}
              renderRow={(row) => <ListRow tileless name={name(row)} description={row.description}
                actions={<Button size="sm" disabled={locked()} aria-label={`Make ${row.name} a default skill`} onClick={() => setMakingDefault(row)}>Make default</Button>} />} />
          </Show>
        </SettingsSection>
      </>}</Show>
    </div>
    <Show when={makingDefault()}>{(row) =>
      <ConfirmDialog sheet title={`Make ${row().name} a default skill?`}
        description={`It moves from ${row().agentName ?? row().agentId}’s workspace to the default skills. Every agent gets it, always on.`}
        confirmLabel={paths().length ? "Make default anyway" : "Make default"} disabled={defaultCheck.loading || locked()}
        onCancel={() => setMakingDefault(undefined)}
        onConfirm={async () => { const id = row().id; await run(() => makeSkillDefault(id)); setMakingDefault(undefined); }}>
        <Show when={defaultCheck.loading}><p role="status">Checking file paths…</p></Show>
        <Show when={paths().length}>
          <div class="local-skills-paths"><WarningBox>
            This skill refers to files outside its folder. Other agents may not have them:
            <For each={paths().slice(0, 8)}>{(path) => <code>{path}</code>}</For>
            <Show when={paths().length > 8}>And {paths().length - 8} more.</Show>
          </WarningBox></div>
        </Show>
      </ConfirmDialog>
    }</Show>
    <Show when={deleting()}>{(row) =>
      <ConfirmDialog sheet title="Delete this skill?" description={`${row().name} is deleted for good. Agents stop using it.`}
        confirmLabel="Delete" danger disabled={locked()} onCancel={() => setDeleting(undefined)}
        onConfirm={async () => { const id = row().id; await run(() => deleteSkill(id)); setDeleting(undefined); }} />
    }</Show>
  </SettingsPage>;
}
