import { A } from "@solidjs/router";
import { Show, createResource, createSignal, onCleanup } from "solid-js";
import { checkSkillDefault, deleteSkill, makeSkillDefault, setSkillAdminDisabled, type SkillRow } from "../api/skills";
import { DeleteSkillDialog, MakeDefaultDialog, SkillAdminSections } from "../components/SkillAdminSections";
import { SettingsPage } from "../components/settings";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { createCachedRead, settled } from "../lib/cached-read";
import { adminSkillsQuery } from "../lib/page-reads";
import "./LocalSkills.css";

export default function LocalSkills() {
  const skills = createCachedRead(() => adminSkillsQuery(undefined));
  const [busy, setBusy] = createSignal(false);
  const [unknown, setUnknown] = createSignal(false);
  const [error, setError] = createSignal("");
  // After an uncertain write the shown list can be wrong, so it goes away until a read works.
  const data = () => unknown() ? undefined : skills.data();
  const locked = () => busy() || unknown();
  const [agentTab, setAgentTab] = createSignal<string>();
  const [deleting, setDeleting] = createSignal<SkillRow>();
  const [makingDefault, setMakingDefault] = createSignal<SkillRow>();
  const [defaultCheck] = createResource(() => makingDefault()?.id, (id) => checkSkillDefault(id).catch(() => ({ outsidePaths: [] })));
  const paths = () => settled(defaultCheck)?.outsidePaths ?? [];
  let disposed = false;
  onCleanup(() => { disposed = true; });

  async function reread() {
    await skills.refetch();
    if (!disposed) setUnknown(Boolean(skills.error()));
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

  function setDisabled(id: string, disabledByAdmin: boolean) {
    const before = skills.data();
    void run(async () => {
      skills.mutate((data) => data && { ...data, skills: data.skills.map((row) => row.id === id ? { ...row, disabledByAdmin } : row) });
      try { await setSkillAdminDisabled(id, disabledByAdmin); }
      catch (cause) { skills.mutate(() => before); throw cause; }
    });
  }

  return <SettingsPage title="Skills on this computer" lead={<>Your skills, the skills every agent gets, and the skills in each agent’s workspace. Turn skills on for an agent in <A class="local-skills-lead-link" href="/skills">Skills</A>.</>}>
    <div class="local-skills">
      <Show when={skills.loading() && !data()}><Skeleton rows={3} label="Loading skills" /></Show>
      <Show when={skills.error() || error()}><Notice busy={busy()} onAction={() => void run()}>{error() || "Couldn’t load the skills on this computer."}</Notice></Show>
      <Show when={data()}>{(result) => <SkillAdminSections variant="single" multiUser={false} data={result()} locked={locked()}
        selectedAgent={agentTab()} onSelectAgent={setAgentTab}
        onRestore={(row) => setDisabled(row.id, false)}
        onDisable={(row) => setDisabled(row.id, true)}
        onDelete={setDeleting}
        onMakeDefault={setMakingDefault} />}</Show>
    </div>
    <Show when={makingDefault()}>{(row) =>
      <MakeDefaultDialog variant="single" name={row().name} agentName={row().agentName ?? row().agentId ?? ""}
        checking={defaultCheck.loading} outsidePaths={paths()} disabled={locked()}
        onCancel={() => setMakingDefault(undefined)}
        onConfirm={async () => { const id = row().id; await run(() => makeSkillDefault(id)); setMakingDefault(undefined); }} />
    }</Show>
    <Show when={deleting()}>{(row) =>
      <DeleteSkillDialog variant="single" name={row().name} disabled={locked()} onCancel={() => setDeleting(undefined)}
        onConfirm={async () => { const id = row().id; await run(() => deleteSkill(id)); setDeleting(undefined); }} />
    }</Show>
  </SettingsPage>;
}
