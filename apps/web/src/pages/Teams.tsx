import { A } from "@solidjs/router";
import { For, Show, createEffect, createMemo, createResource, createSignal, createUniqueId, onCleanup, onMount, type Accessor } from "solid-js";
import { Icon } from "../components/ui/Icon";
import { teamIconName, teamIconOptions } from "../components/TeamIcon";
import {
  setTeamMembers,
  addTeamMember,
  createTeam,
  deleteTeam,
  fetchDeleteTeamPreview,
  fetchTeamAgents,
  fetchTeamMembers,
  removeForkFromTeam,
  updateTeam,
  type Team,
  type TeamMemberProfile,
  type TeamlessUser,
} from "../api/teams";
import { fetchUsers, type AdminUser } from "../api/admin";
import { fetchAgents, fetchGatewayAgents } from "../api/agents";
import { UserPicker } from "../components/UserPicker";
import { UserAvatar } from "../components/UserAvatar";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { ActionMenu } from "../components/ui/ActionMenu";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { EmptyState } from "../components/ui/EmptyState";
import { Modal } from "../components/ui/Modal";
import { Notice } from "../components/ui/Notice";
import { PageHeader } from "../components/ui/PageHeader";
import { Select } from "../components/ui/Select";
import { Skeleton } from "../components/ui/Skeleton";
import { StatusWord } from "../components/ui/StatusWord";
import { TeamTile } from "../components/ui/TeamTile";
import { ListRow, ListRows, SettingsSection } from "../components/settings";
import { createCachedRead, settled } from "../lib/cached-read";
import { teamlessQuery, teamsQuery } from "../lib/page-reads";
import { teamRemovalWarning } from "../lib/team-removal";
import { TEAM_COLOR_OPTIONS, teamHue } from "../lib/team-color";
import { useRequester, type Requester } from "../lib/requester";
import { rawAgentId, type GatewayName } from "../api/gateway";
import "./Teams.css";

const TEAMS_LEAD = "Organize agents and people into teams. People chat with the agents of their teams, plus public agents.";

type TeamDraft = {
  name: string;
  description: string;
  color: string | null;
  icon: string | null;
};

function TeamModal(props: {
  gateway?: GatewayName;
  team: Team | null;
  onClose: () => void;
  onSaved: (draft: TeamDraft) => void;
}) {
  const [name, setName] = createSignal(props.team?.name ?? "");
  const [description, setDescription] = createSignal(
    props.team?.description ?? ""
  );
  const [color, setColor] = createSignal<string | null>(
    props.team?.color ?? null
  );
  const [icon, setIcon] = createSignal<string | null>(props.team?.icon ?? null);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [duplicateName, setDuplicateName] = createSignal<string | null>(null);
  const nameId = createUniqueId();
  const descriptionId = createUniqueId();
  const nameErrorId = createUniqueId();
  let nameRef: HTMLInputElement | undefined;

  const handleSave = async () => {
    if (saving()) return;
    const trimmedName = name().trim();
    setDuplicateName(null);
    setError(null);
    if (trimmedName.length === 0) {
      setError("Name is required.");
      return;
    }
    setSaving(true);
    const draft: TeamDraft = {
      name: trimmedName,
      description: description().trim(),
      color: color(),
      icon: icon(),
    };
    try {
      if (props.team) {
        await updateTeam(props.team.id, draft, props.gateway);
      } else {
        await createTeam(draft, props.gateway);
      }
      props.onSaved(draft);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Failed to save team.";
      if (message.startsWith("A team named")) setDuplicateName(trimmedName);
      else setError(message);
      setSaving(false);
    }
  };

  return (
    <Modal
      sheet
      closeButton
      class="team-modal-dialog"
      title={props.team ? "Edit team" : "Create team"}
      onClose={props.onClose}
      dismissible={!saving()}
      closeEnabled={!saving()}
      initialFocus={() => nameRef}
      footer={<>
        <Button size="md" disabled={saving()} onClick={props.onClose}>Cancel</Button>
        <Button size="md" variant="primary" disabled={saving()} onClick={() => void handleSave()}>
          {saving() ? "Saving…" : props.team ? "Save" : "Create"}
        </Button>
      </>}
    >
      <div class="team-preview">
        <TeamTile color={color()} icon={icon()} size={44} />
        <div class="team-preview__copy">
          <b>{name().trim()}</b>
          <span>{description().trim() || "Description shows here"}</span>
        </div>
      </div>
      <div class="team-field">
        <label class="team-field__label" for={nameId}>Name</label>
        <input
          ref={nameRef}
          id={nameId}
          class="team-field__input"
          type="text"
          value={name()}
          disabled={saving()}
          aria-invalid={duplicateName() ? "true" : undefined}
          aria-describedby={duplicateName() ? nameErrorId : undefined}
          onInput={(event) => setName(event.currentTarget.value)}
        />
        <Show when={duplicateName()}>
          {(trimmed) => (
            <p id={nameErrorId} class="team-field__error" role="alert">
              <Icon name="circle-alert" aria-hidden="true" />
              A team named “{trimmed()}” already exists.
            </p>
          )}
        </Show>
      </div>
      <div class="team-field">
        <label class="team-field__label" for={descriptionId}>
          Description <span class="team-field__optional">· optional</span>
        </label>
        <textarea
          id={descriptionId}
          class="team-field__input team-field__textarea"
          rows={2}
          value={description()}
          disabled={saving()}
          onInput={(event) => setDescription(event.currentTarget.value)}
        />
      </div>
      <div class="team-field">
        <span class="team-field__label">Color <span class="team-field__optional">· optional</span></span>
        <div class="team-swatches" role="group" aria-label="Color. Click the chosen one again to clear it.">
          <For each={TEAM_COLOR_OPTIONS}>
            {(option) => {
              const hue = teamHue(option.hex);
              return (
                <button
                  type="button"
                  class="team-swatch"
                  data-tone={hue === undefined ? "gray" : "hue"}
                  style={hue === undefined ? undefined : { "--team-hue": hue }}
                  aria-label={option.name}
                  aria-pressed={color() === option.hex}
                  disabled={saving()}
                  onClick={() => setColor(color() === option.hex ? null : option.hex)}
                />
              );
            }}
          </For>
        </div>
      </div>
      <div class="team-field">
        <span class="team-field__label">Icon <span class="team-field__optional">· optional</span></span>
        <div class="team-icons" role="group" aria-label="Icon. Click the chosen one again to clear it.">
          <For each={teamIconOptions}>
            {(option) => (
              <button
                type="button"
                class="team-icon-choice"
                aria-label={option.label}
                aria-pressed={teamIconName(icon()) === option.name}
                disabled={saving()}
                onClick={() => setIcon(teamIconName(icon()) === option.name ? null : option.name)}
              >
                <Icon name={option.name} aria-hidden="true" />
              </button>
            )}
          </For>
        </div>
      </div>
      <Show when={error()}>
        {(message) => <p class="team-modal__error" role="alert">⚠ {message()}</p>}
      </Show>
    </Modal>
  );
}

function DeleteTeamDialog(props: {
  gateway?: GatewayName;
  team: Team;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [deleting, setDeleting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // Surface the real membership size so the admin sees how many users this
  // delete touches; the exact soon-to-be-teamless subset comes back on the
  // delete response.
  const [members] = createResource(() => props.team.id, (id) => fetchTeamMembers(id, props.gateway));
  const [preview] = createResource(() => props.team.id, (id) => fetchDeleteTeamPreview(id, props.gateway));
  const [users] = createResource(() => fetchUsers(props.gateway));
  const memberCount = createMemo(() => settled(members)?.members.length ?? 0);
  const teamlessUserNames = createMemo(() => {
    const directory = new Map((settled(users) ?? []).map((user) => [user.id, user]));
    return (settled(preview)?.teamlessUsers ?? []).map((userId) =>
      userLabel(userId, directory)
    );
  });

  const handleDelete = async () => {
    if (deleting()) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteTeam(props.team.id, props.gateway);
      props.onDeleted();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to delete team.");
      setDeleting(false);
    }
  };

  return (
    <ConfirmDialog
      sheet
      danger
      class="team-delete-dialog"
      title={`Delete “${props.team.name}”?`}
      descriptionId="team-delete-body"
      confirmLabel="Delete team"
      loadingLabel="Deleting…"
      error={error() ?? undefined}
      onCancel={props.onClose}
      onConfirm={handleDelete}
    >
      <div id="team-delete-body" class="team-delete-body">
        <p>
          This permanently removes the team.
          <Show when={memberCount() > 0}>
            {" "}Its {memberCount()} member{memberCount() === 1 ? "" : "s"} will be
            removed from it; anyone with no other team will be left teamless.
          </Show>{" "}
          This cannot be undone.
        </p>
        <Show when={teamlessUserNames().length > 0}>
          <p>These users will have no team: {withSentencePeriod(teamlessUserNames().join(", "))}</p>
        </Show>
      </div>
    </ConfirmDialog>
  );
}

function withSentencePeriod(text: string): string {
  return text.endsWith(".") ? text : `${text}.`;
}

function userLabel(
  userId: string,
  directory: Map<string, AdminUser> | undefined
): string {
  const user = directory?.get(userId);
  if (!user) return userId;
  return user.name || user.email || userId;
}

function memberProfileLabel(m: TeamMemberProfile): string {
  return m.name || m.email || m.id;
}

function joinNames(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Stable avatar hue per user, matching the mockup's tinted person avatars. */
function avatarHue(seed: string): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index++) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  return hash % 360;
}

export function TeamDetail(props: {
  gateway?: GatewayName;
  team: Pick<Team, "id" | "name" | "description" | "color" | "icon">;
  isAdmin: boolean;
  membersOnly?: boolean;
  onClose: () => void;
  onMembersChanged: () => void;
}) {
  const [members, { refetch: refetchMembers }] = createResource(
    () => props.team.id,
    (id) => fetchTeamMembers(id, props.gateway)
  );
  const [agents, { refetch: refetchAgents }] = createResource(
    () => !props.membersOnly && props.team.id,
    (id) => fetchTeamAgents(id, props.gateway)
  );
  const [agentList] = createResource(() => !props.membersOnly, () => props.gateway === undefined ? fetchAgents() : fetchGatewayAgents(props.gateway));
  // Fork records already carry the raw ID. Only the linked catalog adds a gateway suffix.
  const agentDetails = (id: string) => settled(agentList)?.find((agent) => rawAgentId(agent.id, props.gateway) === id);
  const [agentBusy, setAgentBusy] = createSignal(false);
  const [removeTarget, setRemoveTarget] = createSignal<{ agentId: string; name: string; lastTeam: boolean; public: boolean } | null>(null);

  const handleUnassign = async (agentId: string) => {
    if (agentBusy()) return;
    setAgentBusy(true);
    setError(null);
    try {
      await removeForkFromTeam(agentId, props.team.id, props.gateway);
      await refetchAgents();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Failed to unassign agent."
      );
    } finally {
      setAgentBusy(false);
    }
  };
  // The admin user directory (/api/admin/users) now feeds only the admin
  // add-member picker below; member names/emails come from the members
  // endpoint itself, so every user sees real names, not raw ids.
  const [users] = createResource(
    () => props.isAdmin,
    () => fetchUsers(props.gateway)
  );
  const [selectedUser, setSelectedUser] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  // Membership edits are staged here and only sent to the server on Save;
  // this keeps a stray "All users" click or Remove from instantly wiping a
  // hand-built roster.
  const [draftAll, setDraftAll] = createSignal(false);
  const [draftIds, setDraftIds] = createSignal<string[]>([]);

  // Re-sync the draft from the server whenever `members` resolves (initial
  // load, or after a Save's refetch).
  createEffect(() => {
    const data = settled(members);
    if (!data) return;
    setDraftAll(data.allUsers);
    // Under All users, `members` is the expanded full directory; seed the
    // draft from the latent saved roster instead, so unchecking All users
    // restores it rather than the whole directory.
    setDraftIds(data.allUsers ? (data.savedMembers ?? []).map((m) => m.id) : data.members.map((m) => m.id));
  });

  const directory = createMemo(() => {
    const map = new Map<string, AdminUser>();
    for (const user of settled(users) ?? []) map.set(user.id, user);
    return map;
  });

  const draftIdSet = createMemo(() => new Set(draftIds()));

  const addableUsers = createMemo(() =>
    (settled(users) ?? [])
      .filter((user) => !draftIdSet().has(user.id))
      .sort((a, b) =>
        userLabel(a.id, directory()).localeCompare(
          userLabel(b.id, directory())
        )
      )
  );

  // Server member profiles keyed by id, for labeling draft ids still present
  // server-side; ids just added to the draft fall back to userLabel below.
  const memberProfileById = createMemo(() => {
    const map = new Map<string, TeamMemberProfile>();
    for (const m of settled(members)?.members ?? []) map.set(m.id, m);
    return map;
  });

  const displayedMembers = createMemo(() => {
    const fromProfile = (m: TeamMemberProfile) => ({ id: m.id, name: memberProfileLabel(m), email: m.name ? m.email : null, image: m.image });
    const fromDirectory = (id: string) => {
      const user = directory().get(id);
      return { id, name: userLabel(id, directory()), email: user?.name ? user.email : null, image: user?.image };
    };
    const list = !draftAll()
      ? draftIds().map((id) => {
          const profile = memberProfileById().get(id);
          return profile ? fromProfile(profile) : fromDirectory(id);
        })
      : settled(members)?.allUsers
        ? (settled(members)?.members ?? []).map(fromProfile)
        // Staged, unsaved all-users: show the full directory so the admin can
        // see who they're about to include.
        : (settled(users) ?? []).map((u) => fromDirectory(u.id));
    return list.sort((a, b) => a.name.localeCompare(b.name));
  });

  const dirty = createMemo(() => {
    const serverAll = settled(members)?.allUsers ?? false;
    if (draftAll() !== serverAll) return true;
    if (draftAll()) return false;
    const serverIds = new Set((settled(members)?.members ?? []).map((m) => m.id));
    const draft = draftIdSet();
    if (draft.size !== serverIds.size) return true;
    for (const id of draft) if (!serverIds.has(id)) return true;
    return false;
  });

  const stagedList = () => !draftAll() && settled(members)?.allUsers === false;
  // Changes start from the saved roster, so nothing can be edited or saved before it is there.
  const locked = () => busy() || !settled(members);
  const savedMemberIds = createMemo(() => new Set((settled(members)?.members ?? []).map((m) => m.id)));
  const removedNames = createMemo(() => {
    if (!stagedList()) return [];
    const draft = draftIdSet();
    return (settled(members)?.members ?? []).filter((m) => !draft.has(m.id)).map(memberProfileLabel);
  });

  // Closing with staged member changes asks first, so a stray click does not drop them.
  const [confirmClose, setConfirmClose] = createSignal(false);
  let closeButtonRef: HTMLButtonElement | undefined;
  let returnFocus: HTMLElement | undefined;
  const requestClose = (opener?: HTMLElement) => {
    if (busy()) return;
    if (dirty()) {
      returnFocus = opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
      setConfirmClose(true);
    } else props.onClose();
  };
  const restoreFocusAfterConfirm = (fallback?: HTMLElement) => {
    const target = returnFocus;
    returnFocus = undefined;
    queueMicrotask(() => {
      if (target?.isConnected) target.focus();
      else fallback?.focus();
    });
  };

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      if (removeTarget() || confirmClose()) return;
      event.preventDefault();
      requestClose();
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  });

  const handleAdd = () => {
    const userId = selectedUser();
    if (!userId) return;
    setDraftIds([...draftIds(), userId]);
    setSelectedUser("");
  };

  const handleSave = async () => {
    if (busy()) return;
    setBusy(true);
    setError(null);
    try {
      await setTeamMembers(
        props.team.id,
        draftAll() ? { mode: "all" } : { mode: "list", userIds: draftIds() },
        props.gateway
      );
      props.onMembersChanged();
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to save members.");
    } finally {
      setBusy(false);
    }
  };

  const confirming = () => removeTarget() !== null || confirmClose();

  return (
    <>
    <div
      class="team-modal-overlay"
      style={{ display: confirming() ? "none" : undefined }}
      aria-hidden={confirming() ? "true" : undefined}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        class="team-detail"
        role="dialog"
        aria-modal="true"
        aria-labelledby="team-detail-name"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header class="team-detail__header">
          <h2 class="team-detail__title">
            <TeamTile color={props.team.color} icon={props.team.icon} size={32} />
            <span class="team-detail__heading">
              <span id="team-detail-name">{props.team.name}</span>
              <Show when={props.team.description}>
                <small>{props.team.description}</small>
              </Show>
            </span>
          </h2>
          <button ref={closeButtonRef} type="button" class="team-detail__close" aria-label="Close" onClick={(event) => requestClose(event.currentTarget)}>
            <Icon name="x" aria-hidden="true" />
          </button>
        </header>
        <div class="team-detail__body">
          <Show when={props.isAdmin && !draftAll()}>
            <div class="team-detail__add">
              <UserPicker
                value={selectedUser()}
                disabled={locked() || users.loading || addableUsers().length === 0}
                placeholder={settled(members) && !users.loading && addableUsers().length === 0 ? "All users are already in this team" : undefined}
                onChange={setSelectedUser}
                onEnter={handleAdd}
                users={addableUsers().map((user) => ({
                  id: user.id,
                  label: user.name && user.email ? `${user.name} (${user.email})` : userLabel(user.id, directory()),
                  name: user.name,
                  image: user.image,
                }))}
              />
              <Button
                variant="primary"
                size="md"
                disabled={busy() || !selectedUser()}
                onClick={handleAdd}
              >
                Add
              </Button>
            </div>
          </Show>
          <Show when={!props.isAdmin}>
            <p class="team-detail__read-only">
              <Icon name="lock" aria-hidden="true" />
              You can change only the teams you’re in.
            </p>
          </Show>

          <section class="team-detail__section" aria-labelledby="team-detail-members">
            <h3 id="team-detail-members" class="team-detail__section-title">
              Members <span class="team-detail__count">{displayedMembers().length}</span>
            </h3>
            <Show when={members.error}>
              <Notice onAction={() => void refetchMembers()}>Couldn’t load the members.</Notice>
            </Show>
            <Show
              when={settled(members)}
              fallback={<Show when={members.loading}><p class="team-detail__empty">Loading members…</p></Show>}
            >
              <Show
                when={displayedMembers().length > 0}
                fallback={<p class="team-detail__empty">No members yet.</p>}
              >
                <ul class="team-detail__list">
                  <For each={displayedMembers()}>
                    {(member) => (
                      <li class="team-detail__row">
                        <span class="team-detail__avatar" style={{ "--avatar-hue": avatarHue(member.id) }}>
                          <UserAvatar name={member.name} email={member.email} image={member.image} />
                        </span>
                        <span class="team-detail__text">
                          <strong>{member.name}</strong>
                          <Show when={member.email}><span>{member.email}</span></Show>
                        </span>
                        <Show when={stagedList() && !savedMemberIds().has(member.id)}>
                          <StatusWord tone="mute">Not saved</StatusWord>
                        </Show>
                        <Show when={props.isAdmin && !draftAll()}>
                          <button
                            type="button"
                            class="team-detail__remove"
                            aria-label={`Remove ${member.name}`}
                            title="Remove from team"
                            disabled={busy()}
                            onClick={() => setDraftIds(draftIds().filter((id) => id !== member.id))}
                          >
                            <Icon name="x" aria-hidden="true" />
                          </button>
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <Show when={stagedList() && removedNames().length > 0}>
                <p class="team-detail__staged">{joinNames(removedNames())} removed. Changes apply when you save.</p>
              </Show>
            </Show>
          </section>

          <section class="team-detail__section" aria-labelledby="team-detail-general">
            <h3 id="team-detail-general" class="team-detail__section-title">General membership</h3>
            <label class="team-detail__check-row team-detail__all-users" classList={{ "team-detail__check-row--disabled": !props.isAdmin }}>
              <input
                type="checkbox"
                checked={draftAll()}
                disabled={locked() || !props.isAdmin}
                onChange={(event) => setDraftAll(event.currentTarget.checked)}
              />
              <span class="team-detail__text">
                <strong>All users</strong>
                <span>Every user on the platform is a member, including new sign-ups.</span>
              </span>
            </label>
          </section>

          <Show when={!props.membersOnly}>
            <section class="team-detail__section" aria-labelledby="team-detail-agents">
              <h3 id="team-detail-agents" class="team-detail__section-title">
                Agents <span class="team-detail__count">{settled(agents)?.length ?? 0}</span>
              </h3>
              <Show
                when={settled(agents)}
                fallback={<p class="team-detail__empty">{agents.error ? "Couldn’t load the agents." : "Loading agents…"}</p>}
              >
                <Show
                  when={(settled(agents)?.length ?? 0) > 0}
                  fallback={<p class="team-detail__empty">No agents assigned.</p>}
                >
                  <ul class="team-detail__list">
                    <For each={settled(agents)}>
                      {(fork) => {
                        const agent = () => agentDetails(fork.forkAgentId);
                        const name = () => agent()?.name ?? fork.forkAgentId;
                        return (
                        <li class="team-detail__row">
                          <span class="team-detail__avatar" aria-hidden="true">
                            <AgentAvatarFill avatar={agent()?.avatar} agentId={fork.forkAgentId} />
                          </span>
                          <span class="team-detail__text"><strong>{name()}</strong></span>
                          <span
                            class="team-agent-visibility"
                            title={fork.public ? "Every user can chat with this agent." : "Only members of its teams can chat with this agent."}
                          >
                            <Icon name={fork.public ? "globe" : "lock"} aria-hidden="true" />
                            {fork.public ? "Public" : "Private"}
                          </span>
                          <Show when={props.isAdmin}>
                            <button
                              type="button"
                              class="team-detail__remove"
                              aria-label={`Remove ${name()} from team`}
                              title="Remove from team"
                              disabled={agentBusy()}
                              onClick={(event) => {
                                returnFocus = event.currentTarget;
                                setRemoveTarget({ agentId: fork.forkAgentId, name: name(), lastTeam: fork.assignment.teamIds.length <= 1, public: fork.public });
                              }}
                            >
                              <Icon name="x" aria-hidden="true" />
                            </button>
                          </Show>
                        </li>
                        );
                      }}
                    </For>
                  </ul>
                </Show>
              </Show>
              <Show when={props.isAdmin}>
                <p class="team-detail__note">
                  <Icon name="info" aria-hidden="true" />
                  <span>Assign an agent to this team from the <A href="/agents">Agents page</A>. Removing an agent applies at once, after you confirm.</span>
                </p>
              </Show>
            </section>
          </Show>

          <Show when={error()}>
            {(message) => <p role="alert" class="team-detail__error">{message()}</p>}
          </Show>
        </div>
        <footer class="team-modal__footer">
          <Button variant="secondary" size="md" disabled={busy()} onClick={(event) => requestClose(event.currentTarget)}>
            {dirty() ? "Cancel" : "Close"}
          </Button>
          <Show when={props.isAdmin}>
            <Button variant="primary" size="md" disabled={locked() || !dirty()} onClick={() => void handleSave()}>
              {busy() ? "Saving…" : "Save"}
            </Button>
          </Show>
        </footer>
      </section>
    </div>
      <Show when={removeTarget()}>
        {(target) => (
          <ConfirmDialog
            sheet
            class="team-confirm-dialog"
            title={`Remove ${target().name} from ${props.team.name}?`}
            description={teamRemovalWarning(target().name, "this team", target().lastTeam, target().public)}
            confirmLabel="Remove"
            danger
            onConfirm={async () => {
              await handleUnassign(target().agentId);
              setRemoveTarget(null);
              returnFocus = undefined;
              queueMicrotask(() => closeButtonRef?.focus());
            }}
            onCancel={() => {
              setRemoveTarget(null);
              restoreFocusAfterConfirm(closeButtonRef);
            }}
          />
        )}
      </Show>
      <Show when={confirmClose()}>
        <ConfirmDialog
          sheet
          class="team-confirm-dialog"
          title="Discard unsaved changes?"
          description="You have unsaved changes to the members of this team. If you close the dialog, you lose them."
          confirmLabel="Discard"
          danger
          onConfirm={() => {
            returnFocus = undefined;
            props.onClose();
          }}
          onCancel={() => {
            setConfirmClose(false);
            restoreFocusAfterConfirm(closeButtonRef);
          }}
        />
      </Show>
    </>
  );
}

function TeamlessUserRow(props: { gateway?: GatewayName; user: TeamlessUser; teams: Team[]; onAdded: (userId: string) => void }) {
  const [teamId, setTeamId] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const label = () => memberProfileLabel(props.user);
  const pickerOptions = () => props.teams.map((team) => ({
    value: team.id,
    label: team.name,
    icon: <TeamTile color={team.color} icon={team.icon} size={20} />,
  }));
  const add = async () => {
    if (!teamId() || busy()) return;
    setBusy(true);
    setError(undefined);
    try {
      await addTeamMember(teamId(), props.user.id, props.gateway);
      props.onAdded(props.user.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to add to team.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <ListRow
      stackActions
      tile={<span class="teamless-avatar" style={{ "--avatar-hue": avatarHue(props.user.id) }}><UserAvatar name={props.user.name} email={props.user.email} image={props.user.image} /></span>}
      name={label()}
      nameAside={<Show when={!props.user.approved}><StatusWord tone="warn" icon="clock">Pending</StatusWord></Show>}
      description={props.user.email && props.user.email !== label() ? props.user.email : undefined}
      actions={<>
        <Select
          compact
          aria-label={`Team for ${label()}`}
          placeholder="Choose a team"
          value={teamId()}
          onChange={setTeamId}
          disabled={busy() || props.teams.length === 0}
          options={pickerOptions()}
        />
        <Button variant="secondary" size="sm" class="teamless-add" disabled={busy() || !teamId()} onClick={() => void add()}>
          {busy() ? "Adding…" : "Add to team"}
        </Button>
      </>}
      extra={props.teams.length === 0 || error() ? <>
        <Show when={props.teams.length === 0}>
          <p class="teamless-hint">You do not manage any teams.</p>
        </Show>
        <Show when={error()}>
          {(message) => <p role="alert" class="teamless-error">{message()}</p>}
        </Show>
      </> : undefined}
    />
  );
}

function TeamRow(props: {
  team: Team;
  isSuperadmin: boolean;
  onOpenMembers: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const meta = () => props.team.allUsers
    ? `All users · ${props.team.memberCount} people`
    : `${props.team.memberCount} ${props.team.memberCount === 1 ? "member" : "members"}`;
  return (
    <ListRow
      tile={<TeamTile color={props.team.color} icon={props.team.icon} />}
      name={props.team.name}
      nameAside={<Show when={!props.isSuperadmin && props.team.canManage}><span class="team-you">Your team</span></Show>}
      description={props.team.description || undefined}
      meta={meta()}
      actions={<>
        <Button variant="secondary" size="sm" onClick={() => props.onOpenMembers()}>Members</Button>
        <Show when={props.team.canManage}>
          <ActionMenu
            label={`More for ${props.team.name}`}
            class="settings-row-menu-trigger"
            trigger={<Icon name="ellipsis" aria-hidden="true" />}
            fitViewport
            separateDanger
            items={[
              ...(props.team.canManage ? [{ label: "Edit name and look", icon: "pencil" as const, onSelect: () => props.onEdit() }] : []),
              ...(props.isSuperadmin ? [{ label: "Delete team", icon: "trash-2" as const, danger: true, onSelect: () => props.onDelete() }] : []),
            ]}
          />
        </Show>
      </>}
    />
  );
}

const teamlessError = (cause: unknown) => cause instanceof Error ? cause.message : "Failed to load users.";

export function Teams(props: { gateway?: GatewayName; requester?: Accessor<Requester> }) {
  const requester = props.requester ?? useRequester(() => props.gateway);
  const teams = createCachedRead(() => teamsQuery(props.gateway));
  const [modalTeam, setModalTeam] = createSignal<Team | null | undefined>(
    undefined
  );
  const [deleteTarget, setDeleteTarget] = createSignal<Team | null>(null);
  const [detailTeam, setDetailTeam] = createSignal<Team | null>(null);

  // Only superadmins create/delete teams; admins manage teams they belong to.
  const isSuperadmin = () => !requester().unknown && requester().isSuperadmin;
  const isStaff = () => !requester().unknown && requester().isStaff;
  const teamless = createCachedRead(() => isStaff() && teamlessQuery(props.gateway));
  const teamlessUsers = () => [...(teamless.data() ?? [])].sort((left, right) => memberProfileLabel(left).localeCompare(memberProfileLabel(right)));
  const membershipChanged = () => {
    void teams.refetch();
    void teamless.refetch();
  };

  const sortedTeams = createMemo(() =>
    [...(teams.data() ?? [])].sort((left, right) =>
      left.name.localeCompare(right.name)
    )
  );

  const closeModal = () => setModalTeam(undefined);
  const onSaved = (draft: TeamDraft) => {
    const id = modalTeam()?.id;
    teams.mutate((list) => list?.map((team) => team.id === id ? { ...team, ...draft, color: draft.color ?? "", icon: draft.icon ?? "" } : team));
    closeModal();
    void teams.refetch();
  };

  const noTeamHelp = () => {
    if (teamlessUsers().length === 0) return undefined;
    return <>They chat only with public agents until they join a team.<Show when={!isSuperadmin()}>{" You can add people to the teams you’re in."}</Show></>;
  };

  return (
    <>
      <PageHeader
        title="Teams"
        lead={TEAMS_LEAD}
        actions={isSuperadmin() ? <Button variant="primary" size="md" icon="plus" onClick={() => setModalTeam(null)}>New team</Button> : undefined}
      />

      <Show when={teams.error()}>
        <Notice onAction={() => void teams.refetch()}>Couldn’t load the teams.</Notice>
      </Show>
      <Show when={teams.data()} fallback={<Show when={teams.loading()}><Skeleton rows={3} /></Show>}>
        <Show
          when={sortedTeams().length > 0}
          fallback={
            <EmptyState
              icon="users"
              title="No teams yet"
              action={isSuperadmin() ? { label: "New team", icon: "plus", size: "md", onClick: () => setModalTeam(null) } : undefined}
            >
              {isSuperadmin() ? "Create a team, add people, then assign agents to it from the Agents page." : "Only a superadmin can create teams."}
            </EmptyState>
          }
        >
          <div class="teams-list">
            <ListRows>
              <For each={sortedTeams()}>
                {(team) => (
                  <TeamRow
                    team={team}
                    isSuperadmin={isSuperadmin()}
                    onOpenMembers={() => setDetailTeam(team)}
                    onEdit={() => setModalTeam(team)}
                    onDelete={() => setDeleteTarget(team)}
                  />
                )}
              </For>
            </ListRows>
          </div>
        </Show>
      </Show>

      <Show when={isStaff() && teams.data()}>
        <SettingsSection title="No team" count={teamlessUsers().length} help={noTeamHelp()}>
          <Show when={teamless.error()}>
            {(cause) => <Notice>{teamlessError(cause())}</Notice>}
          </Show>
          <Show when={teamless.data()} fallback={<Show when={teamless.loading()}><p class="settings-note" role="status">Loading users…</p></Show>}>
            <Show when={teamlessUsers().length > 0} fallback={<p class="teamless-none">Everyone is in a team.</p>}>
              <ListRows>
                <For each={teamlessUsers()}>
                  {(user) => (
                    <TeamlessUserRow
                      gateway={props.gateway}
                      user={user}
                      teams={sortedTeams().filter((team) => team.canManage)}
                      onAdded={(id) => {
                        teamless.mutate((users) => users?.filter((user) => user.id !== id));
                        void teams.refetch();
                      }}
                    />
                  )}
                </For>
              </ListRows>
            </Show>
          </Show>
        </SettingsSection>
      </Show>

      <Show when={modalTeam() !== undefined}>
        <TeamModal
          gateway={props.gateway}
          team={modalTeam() ?? null}
          onClose={closeModal}
          onSaved={onSaved}
        />
      </Show>

      <Show when={deleteTarget()}>
        {(team) => (
          <DeleteTeamDialog
            gateway={props.gateway}
            team={team()}
            onClose={() => setDeleteTarget(null)}
            onDeleted={() => {
              const { id } = team();
              teams.mutate((list) => list?.filter((entry) => entry.id !== id));
              setDeleteTarget(null);
              membershipChanged();
            }}
          />
        )}
      </Show>

      <Show when={detailTeam()}>
        {(team) => (
          <TeamDetail
            gateway={props.gateway}
            team={team()}
            isAdmin={team().canManage === true}
            onClose={() => setDetailTeam(null)}
            onMembersChanged={membershipChanged}
          />
        )}
      </Show>
    </>
  );
}
