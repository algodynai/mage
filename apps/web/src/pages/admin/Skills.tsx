import { Show, createResource, createSignal, onCleanup, type Accessor } from "solid-js";
import { checkSkillDefault, deleteSkill, fetchSkillRecipients, makeSkillDefault, setSkillAdminDisabled, setSkillSystem, transferSkillOwner, type SkillRow } from "../../api/skills";
import type { GatewayName } from "../../api/gateway";
import { createCachedRead, settled } from "../../lib/cached-read";
import { missingGatewayText, useGatewayChoice } from "../../lib/gateway-choice";
import { adminSkillsQuery } from "../../lib/page-reads";
import { PageVisit } from "../../lib/page-visit";
import { isSingleUser, useRequester, type Requester } from "../../lib/requester";
import { capabilities } from "../../lib/capabilities";
import { isSuperadmin } from "../../lib/roles";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/Skeleton";
import { UserPicker } from "../../components/UserPicker";
import { DeleteSkillDialog, MakeDefaultDialog, SkillAdminSections } from "../../components/SkillAdminSections";
import { SettingsPage } from "../../components/settings";
import "./Skills.css";

/**
 * Skill administration of the local gateway, or of one linked gateway that the page names in `?gateway=`.
 * The view below mounts again for each gateway, so every dialog, draft, and attempt belongs to one visit.
 * A gateway that is not configured makes no call and never means Local.
 */
export default function AdminSkills() {
  const choice = useGatewayChoice();
  const missing = () => { const selection = choice.selection(); return selection.state === "missing" ? selection : undefined; };
  const requester = useRequester(choice.gateway);
  const place = () => choice.chosen() ?? "this gateway";
  const single = () => choice.ready() && isSingleUser(requester());
  const lead = () => single()
    ? "Review the skills on this gateway. Manage the skills available to every agent."
    : `Review the skills on ${place()}. Disable or delete a skill that is shared with everyone.`;
  return <SettingsPage title={`Skills on ${place()}`} lead={lead()}>
    <Show when={missing()}>{(selection) => <Notice onAction={choice.retry}>{missingGatewayText(selection())}</Notice>}</Show>
    <PageVisit requester={requester} gateway={choice.gateway} identity={() => []} resolved={choice.ready} pending="Loading skills…" failure={`Could not read your permissions on ${choice.gateway() ?? "this gateway"}.`}>
      {(visit) => <AdminSkillsView gateway={visit.gateway} requester={visit.requester} place={place()} />}
    </PageVisit>
  </SettingsPage>;
}

function AdminSkillsView(props: { gateway?: GatewayName; requester: Accessor<Requester>; place: string }) {
  // One view is one visit: the gateway is fixed for its life. The requester of that gateway is known here, and it decides what the page offers.
  const gateway = props.gateway;
  const requester = props.requester;
  const singleUser = () => isSingleUser(requester());
  const multiUser = () => (gateway === undefined ? capabilities.multiUser : requester().multiUser);
  const variant = () => singleUser() ? "single" as const : "multi" as const;
  // Local keeps its old rule. A gateway needs a known requester, and a multi-user gateway allows only its superadmin.
  const permitted = () => gateway === undefined
    ? !capabilities.multiUser || isSuperadmin(capabilities.user?.role)
    : !requester().multiUser || requester().isSuperadmin;
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const skills = createCachedRead(() => permitted() && adminSkillsQuery(gateway));
  const [recipients] = createResource(() => permitted() && multiUser(), () => fetchSkillRecipients(gateway).catch(() => ({ users: [] })));
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  // After an uncertain write the remote may hold the change although the answer failed. Every control stays off until a
  // read of the same gateway works.
  const [unknown, setUnknown] = createSignal(false);
  const data = () => unknown() ? undefined : skills.data();
  const locked = () => busy() || unknown();
  const settle = async () => {
    await skills.refetch();
    if (!disposed) setUnknown(Boolean(skills.error()));
  };
  const [deleting, setDeleting] = createSignal<SkillRow>();
  const [transferring, setTransferring] = createSignal<{ id: string; name: string; ownerId: string }>();
  const [newOwner, setNewOwner] = createSignal("");
  const [makingDefault, setMakingDefault] = createSignal<SkillRow>();
  const [defaultCheck] = createResource(() => makingDefault()?.id, (id) => checkSkillDefault(id, gateway).catch(() => ({ outsidePaths: [] })));
  const paths = () => settled(defaultCheck)?.outsidePaths ?? [];
  const [agentTab, setAgentTab] = createSignal<string>();
  const userName = (id: string) => settled(recipients)?.users?.find((user) => user.id === id)?.name ?? "Unknown user";
  type Data = NonNullable<ReturnType<typeof skills.data>>;
  const run = async (operation: () => Promise<void>, preview?: (data: Data) => Data) => {
    if (busy() || unknown()) return;
    setBusy(true); setError("");
    let failed = false;
    const before = skills.data();
    if (preview) skills.mutate((data) => data && preview(data));
    try { await operation(); if (!disposed) await skills.refetch(); }
    catch (cause) { failed = true; if (preview) skills.mutate(() => before); if (!disposed) setError(cause instanceof Error ? cause.message : "Unable to update skill."); }
    // The remote can commit a write before its answer fails. Read the same gateway before another write.
    if (failed && !disposed) await settle();
    if (!disposed) setBusy(false);
  };
  const setDisabled = (id: string, disabledByAdmin: boolean) => void run(
    async () => { await setSkillAdminDisabled(id, disabledByAdmin, gateway); },
    (data) => ({ ...data, skills: data.skills.map((row) => row.id === id ? { ...row, disabledByAdmin } : row) }));
  const setSystem = (id: string, system: boolean) => void run(
    async () => { await setSkillSystem(id, system, gateway); },
    (data) => ({ ...data, agent: data.agent.map((row) => row.id === id ? { ...row, system } : row) }));
  const retry = async () => { setBusy(true); await settle(); if (!disposed) setBusy(false); };
  return <>
    <Show when={permitted()} fallback={<Notice>Superadmin access required.</Notice>}>
      <Show when={skills.loading() && !skills.data() && !skills.error()}><Skeleton rows={3} label="Loading skills" /></Show>
      <Show when={skills.error() || error() || unknown()}><Notice busy={busy()} onAction={() => void retry()}>{error() || `Couldn’t load the skills on ${props.place}.`}</Notice></Show>
      <Show when={data()}>{(result) => <div class="admin-skills" classList={{ "admin-skills--multi": multiUser() }}>
        <SkillAdminSections variant={variant()} multiUser={multiUser()} gateway={gateway} data={result()} locked={locked()} userName={userName}
          selectedAgent={agentTab()} onSelectAgent={setAgentTab}
          onRestore={(row) => setDisabled(row.id, false)}
          onDisable={(row) => setDisabled(row.id, true)}
          onTransfer={multiUser() ? (row) => { setError(""); setNewOwner(""); setTransferring(row); } : undefined}
          onDelete={(row) => setDeleting(row)}
          onMakeDefault={(row) => { setError(""); setMakingDefault(row); }}
          onSystem={multiUser() ? (row, next) => setSystem(row.id, next) : undefined} />
      </div>}</Show>
      <Show when={transferring()}>{(row) => <ConfirmDialog sheet closeButton title={`Transfer ${row().name}`}
        description={`Give ${row().name} to another user. The new owner can edit, share and delete it. The current owner loses access unless it is shared with them.`}
        confirmLabel="Transfer" error={error()} disabled={busy() || unknown()}
        onCancel={() => setTransferring(undefined)}
        onConfirm={async () => { if (!newOwner()) { setError("Choose a new owner."); return; } await run(async () => { await transferSkillOwner(row().id, newOwner(), gateway); setTransferring(undefined); }); }}>
        <div class="admin-skills-owner-field"><span class="admin-skills-owner-label">New owner</span>
          <UserPicker inlineList class="admin-skills-transfer-picker" value={newOwner()} onChange={setNewOwner}
            users={(settled(recipients)?.users ?? []).filter((user) => user.id !== row().ownerId).map((user) => ({ id: user.id, label: user.name, detail: user.email, name: user.name, image: user.image }))} />
        </div>
      </ConfirmDialog>}</Show>
      <Show when={makingDefault()}>{(row) => <MakeDefaultDialog variant={variant()} name={row().name} agentName={row().agentName ?? row().agentId ?? ""}
        checking={defaultCheck.loading} outsidePaths={paths()} error={error()} disabled={locked()}
        onCancel={() => setMakingDefault(undefined)}
        onConfirm={() => run(async () => { await makeSkillDefault(row().id, gateway); setMakingDefault(undefined); })} />}</Show>
      <Show when={deleting()}>{(row) => <DeleteSkillDialog variant={variant()} name={row().name} error={error()} disabled={locked()}
        onCancel={() => setDeleting(undefined)}
        onConfirm={() => run(async () => { await deleteSkill(row().id, gateway); setDeleting(undefined); })} />}</Show>
    </Show>
  </>;
}
