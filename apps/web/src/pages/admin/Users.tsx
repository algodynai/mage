import {
  For,
  Show,
  createMemo,
  createSignal,
  type Accessor,
} from "solid-js";
import { startImpersonation, updateUser, type AdminUser } from "../../api/admin";
import type { GatewayName } from "../../api/gateway";
import { createCachedRead } from "../../lib/cached-read";
import { usersQuery } from "../../lib/page-reads";
import type { Requester } from "../../lib/requester";
import { AdminGatewayVisit, useAdminGateway } from "./AdminGatewayVisit";
import { ListRow, ListRows, SettingsPage, SettingsSection } from "../../components/settings";
import { ActionMenu, type ActionMenuItem } from "../../components/ui/ActionMenu";
import { Button } from "../../components/ui/Button";
import { Icon } from "../../components/ui/Icon";
import { Notice } from "../../components/ui/Notice";
import { Select } from "../../components/ui/Select";
import { Skeleton } from "../../components/ui/Skeleton";
import { UserAvatar } from "../../components/UserAvatar";
import "./Users.css";

const ROLE_OPTIONS = [
  { value: "user", label: "User", detail: "Chats with public agents and the agents of their teams." },
  { value: "admin", label: "Admin", detail: "Also approves people and manages the teams they’re in." },
  { value: "superadmin", label: "Superadmin", detail: "Full control of this gateway, its agents and extensions." },
] as const;

function normalizeRole(role: string | string[] | null | undefined): string {
  const value = Array.isArray(role) ? role[0] : role;
  if (value === "superadmin") return "superadmin";
  if (value === "admin") return "admin";
  return "user";
}

function roleLabel(role: string | string[] | null | undefined): string {
  const value = normalizeRole(role);
  return ROLE_OPTIONS.find((option) => option.value === value)!.label;
}

function formatDate(value: string | undefined): string {
  if (!value) return "Unknown";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown"
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

const COMPUTER_ONLY = "Open Mage on your computer to do this.";

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message === "computer_only") return COMPUTER_ONLY;
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function firstName(user: AdminUser): string {
  return user.name?.trim().split(/\s+/)[0] || "this user";
}

/** Stable avatar hue per user, matching the Settings mockup's tinted person avatars. */
function avatarHue(seed: string): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index++) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  return hash % 360;
}

export default function AdminUsersPage() {
  const gateway = useAdminGateway();
  return <SettingsPage surface
    title="Users"
    lead={`Approve people who sign in to ${gateway() ?? "this gateway"} and set who is an admin.`}
  >
    <AdminGatewayVisit gateway={gateway} localRedirect="/">
      {(visit) => <UsersDirectory gateway={visit.gateway} requester={visit.requester} />}
    </AdminGatewayVisit>
  </SettingsPage>;
}

function UsersDirectory(props: { gateway: GatewayName; requester: Accessor<Requester> }) {
  const users = createCachedRead(() => usersQuery(props.gateway));
  const [pendingUserId, setPendingUserId] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const isSuperadmin = () => props.requester().isSuperadmin;

  const sortedUsers = createMemo(() =>
    [...(users.data() ?? [])].sort((left, right) => {
      const leftTime = left.createdAt ? Date.parse(left.createdAt) : 0;
      const rightTime = right.createdAt ? Date.parse(right.createdAt) : 0;
      return rightTime - leftTime;
    })
  );
  const waiting = createMemo(() => sortedUsers().filter((user) => !user.approved));
  const approved = createMemo(() => sortedUsers().filter((user) => user.approved));

  async function handleViewAs(id: string) {
    setPendingUserId(id);
    setError(null);
    try {
      await startImpersonation(id);
      location.assign("/");
    } catch (cause) {
      setError(errorMessage(cause, "Impersonation failed."));
    } finally {
      setPendingUserId(null);
    }
  }

  async function handleUpdate(user: AdminUser, payload: { approved?: boolean; role?: string }) {
    const show = (change: Partial<AdminUser>) =>
      users.mutate((list) => list?.map((entry) => entry.id === user.id ? { ...entry, ...change } : entry));
    setPendingUserId(user.id);
    setError(null);
    show(payload);
    try {
      await updateUser(user.id, payload, props.gateway);
      void users.refetch();
    } catch (cause) {
      show({ approved: user.approved, role: user.role });
      if (payload.role !== undefined && errorMessage(cause, "") !== COMPUTER_ONLY) {
        const who = user.name || user.email || "this user";
        setError(`Couldn’t change ${who}’s role.`);
      } else {
        setError(errorMessage(cause, "Update failed."));
      }
    } finally {
      setPendingUserId(null);
    }
  }

  function userRow(user: AdminUser) {
    const ownRow = () => user.id === props.requester().user?.id;
    const busy = () => pendingUserId() === user.id;
    const roleName = user.name || "Unnamed user";
    const menuName = user.name || user.email || "Unnamed user";
    const showViewAs = () => props.gateway === undefined && isSuperadmin() && !ownRow();
    const showRevoke = () => Boolean(user.approved) && !ownRow();
    const menuItems = (): ActionMenuItem[] => {
      const items: ActionMenuItem[] = [];
      if (showViewAs()) {
        items.push({
          label: `View as ${firstName(user)}`,
          detail: "See Mage as they do. Exit from the banner.",
          icon: "eye",
          onSelect: () => void handleViewAs(user.id),
        });
      }
      if (showRevoke()) {
        items.push({
          label: "Revoke approval",
          icon: "user-x",
          danger: true,
          onSelect: () => void handleUpdate(user, { approved: false }),
        });
      }
      return items;
    };

    return <ListRow
      tile={<span class="users-avatar" style={{ "--avatar-hue": avatarHue(user.id) }}>
        <UserAvatar name={user.name} email={user.email} image={user.image} />
      </span>}
      name={<Show when={user.name} fallback={<span class="users-unnamed">Unnamed user</span>}>{user.name}</Show>}
      nameAside={<Show when={ownRow()}><span class="users-you">You</span></Show>}
      description={<>
        <span>{user.email || "No email"}</span>
        <span class="users-joined">Joined {formatDate(user.createdAt)}</span>
      </>}
      actions={<>
        <Show when={!user.approved}>
          <Button variant="primary" size="sm" disabled={busy()}
            onClick={() => void handleUpdate(user, { approved: true })}>Approve</Button>
        </Show>
        <Show when={isSuperadmin() && !ownRow()}
          fallback={<span class="users-role">{roleLabel(user.role)}</span>}>
          <Select compact options={ROLE_OPTIONS} value={normalizeRole(user.role)}
            aria-label={`Role of ${roleName}`} disabled={busy()}
            onChange={(next) => void handleUpdate(user, { role: next })} />
        </Show>
        <Show when={showViewAs() || showRevoke()}>
          <ActionMenu label={`Actions for ${menuName}`} class="settings-row-menu-trigger"
            trigger={<Icon name="ellipsis" aria-hidden="true" />}
            disabled={busy()} separateDanger items={menuItems()} />
        </Show>
      </>}
    />;
  }

  return <>
    <Show when={error()}>
      {(message) => <div ref={(element) => queueMicrotask(() => {
        let scroller = element.parentElement;
        while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
        if (scroller) scroller.scrollTop = 0;
        element.scrollIntoView?.({ block: "nearest" });
      })}>
        <Notice actionLabel="Dismiss" actionIcon={false} onAction={() => setError(null)}>{message()}</Notice>
      </div>}
    </Show>
    <Show when={users.error()}>
      <Notice busy={users.loading()} onAction={() => void users.refetch()}>Couldn’t load the users.</Notice>
    </Show>
    <Show when={users.loading() && !users.error() && !users.data()}>
      <Skeleton rows={4} />
    </Show>
    <Show when={users.data()}>
      <Show when={sortedUsers().length > 0} fallback={<p class="settings-note">No users found.</p>}>
        <div class="users-directory">
          <Show when={waiting().length > 0}>
            <SettingsSection title="Waiting for approval" count={waiting().length}
              help="They signed in but can’t use Mage until someone approves them.">
              <ListRows><For each={waiting()}>{(user) => userRow(user)}</For></ListRows>
            </SettingsSection>
          </Show>
          <SettingsSection title={waiting().length > 0 ? "Approved" : "Everyone"} count={approved().length}>
            <ListRows><For each={approved()}>{(user) => userRow(user)}</For></ListRows>
          </SettingsSection>
        </div>
      </Show>
    </Show>
  </>;
}
