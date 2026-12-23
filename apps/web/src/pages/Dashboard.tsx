import { A, useLocation, useNavigate, useParams } from "@solidjs/router";
import { createComputed, createMemo, createSignal, Match, on, onCleanup, Show, Switch } from "solid-js";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { DashboardAccessDialog } from "../components/DashboardAccessDialog";
import { PageToolbar } from "../components/PageToolbar";
import { ActionMenu } from "../components/ui/ActionMenu";
import { Button, ButtonLink } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { Icon } from "../components/ui/Icon";
import { Notice } from "../components/ui/Notice";
import { Tooltip } from "../components/ui/Tooltip";
import { useGatewayModes } from "../lib/account-teams";
import { DASHBOARD_DELETE_DESCRIPTION, dashboardDateFormat, dashboardViewHref, rowTargets } from "../components/DashboardListRow";
import { FrameView, type FrameControls } from "../components/chat/FrameView";
import type { DashboardFrame } from "../components/chat/appViews";
import { dashboardGatewayLabel, useDashboardList, type LocatedDashboard } from "../lib/dashboard-list";
import { dashboardHref, dashboardScope, scopeForGateway } from "../lib/dashboard-scope";
import { keepEqual } from "../lib/cached-read";
import { decodeRouteParam, withBase } from "../lib/path";
import { cleanDashboardQuery, remoteDashboardPath } from "../lib/remote-dashboard";
import { useSectionGateways } from "../lib/section-gateway";
import "./Dashboard.css";
import { hostErrorText } from "../components/chat/remoteDashboardHost";
import { DashboardError, DashboardInputs, DashboardLoading } from "./DashboardStates";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function updatedDate(timestamp: string) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return undefined;
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return `today, ${timeFormat.format(date)}`;
  if (date.toDateString() === yesterday.toDateString()) return `yesterday, ${timeFormat.format(date)}`;
  return dashboardDateFormat.format(date);
}

export function Dashboard() {
  const params = useParams<{ id: string; gateway?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const id = () => decodeRouteParam(params.id);
  const gateway = () => params.gateway === undefined ? undefined : decodeRouteParam(params.gateway);
  const query = () => cleanDashboardQuery(location.search);
  const state = useDashboardList();
  const preferences = useSectionGateways();
  const { singleUser } = useGatewayModes();
  const [dialog, setDialog] = createSignal<{ kind: "access" | "delete"; row: LocatedDashboard }>();
  createComputed(on([gateway, id], () => setDialog(undefined), { defer: true }));
  const [deleteError, setDeleteError] = createSignal<string>();
  const [copyStatus, setCopyStatus] = createSignal<string>();
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copyTimer));
  const scope = dashboardScope("");
  state.readGatewayNames();
  state.loadAgents();
  const { refresh, togglePin, pinError, remove } = state.load(scope);

  const list = createMemo(() => state.read(scope));
  const matches = (row: LocatedDashboard) =>
    row.gateway === gateway() && row.dashboard.id === id();
  const owns = createMemo(() => list().owned.find(matches));
  const row = createMemo(() => owns() ?? list().shared.find(matches));
  const dashboard = () => row()?.dashboard;
  const shared = () => !!dashboard() && !owns();
  const title = () => dashboard()?.title ?? "Dashboard";
  // A list refresh with the same dashboard keeps the target, so the frame does not load again.
  const target = createMemo<DashboardFrame>((previous) =>
    keepEqual(previous, { kind: "dashboard", id: id(), title: title(), gateway: gateway(), query: query() }));
  const host = () => list().hosts.find((host) => host.gateway === gateway());
  const waiting = () => !dashboard() && ((host() !== undefined && (!host()?.state || host()?.state === "loading")) ||
    (gateway() !== undefined && state.names().state === "loading"));
  const targets = () => {
    const row = dashboard();
    return row && rowTargets(row, gateway());
  };
  const agent = () => dashboard()?.agentName || "agent";
  const askLabel = () => `Ask ${agent()}`;
  const pinLabel = () => dashboard()?.pinned ? "Unpin" : "Pin to sidebar";
  const backLabel = () => shared() ? "Shared with me" : "Your dashboards";
  const backHref = () => dashboardHref(shared() ? "shared" : "owned", scopeForGateway(preferences.chosen("dashboards")));
  const openHref = () => {
    const linked = gateway();
    return linked
      ? withBase(remoteDashboardPath(linked, id(), query()))
      : `${targets()?.open || `/d/${encodeURIComponent(id())}`}${query() ? `?${query()}` : ""}`;
  };
  const queryValues = createMemo(() => new URLSearchParams(query()));
  // The gateway uses the last occurrence of a query parameter.
  const needsInput = () => dashboard()?.params.some((name) => !queryValues().getAll(name).at(-1)?.trim());
  const showDashboard = (values: URLSearchParams) => {
    const linked = gateway();
    navigate(linked ? remoteDashboardPath(linked, id(), values.toString()) : `${dashboardViewHref(id())}?${values}`);
  };
  const followDashboard = (next: { id: string; query: string }) => {
    const linked = gateway();
    if (linked) navigate(remoteDashboardPath(linked, next.id, next.query));
  };
  const meta = () => {
    const current = dashboard();
    if (!current) return "";
    const timestamp = current.updatedAt ?? current.publishedAt;
    const updated = timestamp && updatedDate(timestamp);
    return [current.agentName, updated && `Updated ${updated}`, gateway() && `on ${dashboardGatewayLabel(gateway())}`]
      .filter(Boolean).join(" · ");
  };
  const error = (reload: () => void, reason?: string) =>
    <DashboardError gateway={dashboardGatewayLabel(gateway())} agent={agent()}
      askHref={targets()?.chat} reason={reason} onReload={reload} />;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(new URL(openHref(), window.location.origin).href);
      setCopyStatus("Link copied");
    } catch {
      setCopyStatus("Could not copy the link");
    }
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => setCopyStatus(undefined), 2500);
  };
  const openDialog = (kind: "access" | "delete") => {
    const current = row();
    if (!current) return;
    setDeleteError(undefined);
    setDialog({ kind, row: current });
  };
  const header = (controls?: FrameControls) => {
    const askHref = () => controls?.checkedChatHref && !controls.error?.() ? controls.checkedChatHref() : targets()?.chat;
    const items = () => [
      { label: "Reload", icon: "rotate-cw" as const, onSelect: () => controls ? controls.reload() : void refresh(gateway()) },
      { label: "Copy link", icon: "link" as const, onSelect: () => void copy() },
      ...(dashboard()?.isOwner && !singleUser(gateway()) ? [
        { label: "Manage access…", icon: "users" as const, onSelect: () => openDialog("access") },
      ] : []),
      ...(dashboard()?.isOwner ? [
        { label: "Delete", icon: "trash-2" as const, danger: true, onSelect: () => openDialog("delete") },
      ] : []),
    ];
    return <PageToolbar>
      <div class="dashboard-toolbar">
        <Tooltip label={backLabel()} placement="bottom">
          <A class="dashboard-toolbar-icon" href={backHref()} aria-label={backLabel()}>
            <Icon name="arrow-left" aria-hidden="true" />
          </A>
        </Tooltip>
        <div class="dashboard-toolbar-heading">
          <h1>{title()}</h1>
          <Show when={meta()}>{(text) => <span class="dashboard-toolbar-meta">{text()}</span>}</Show>
        </div>
        <div class="dashboard-toolbar-actions">
          <Show when={row()}>{(current) =>
            <Tooltip label={pinLabel()} placement="bottom">
              <Button variant="ghost" classList={{ "dashboard-toolbar-icon": true, "dashboard-toolbar-wide": true }}
                aria-label={pinLabel()} aria-pressed={!!current().dashboard.pinned} aria-disabled={state.pinPending(current()) || undefined}
                onClick={() => void togglePin(current())}>
                <Icon name="pin" aria-hidden="true" />
              </Button>
            </Tooltip>
          }</Show>
          <Show when={askHref()}>{(href) =>
            <ButtonLink size="sm" class="dashboard-button-link dashboard-toolbar-ask" href={href()} aria-label={askLabel()}>
              <span class="dashboard-toolbar-avatar" aria-hidden="true">
                <AgentAvatarFill agentId={dashboard()?.agentId ?? "agent"} avatar={state.avatar(dashboard()?.agentId ?? "")} />
              </span>
              <span class="dashboard-toolbar-ask-label">{askLabel()}</span>
            </ButtonLink>
          }</Show>
          <Tooltip label="Open in new tab" placement="bottom">
            <a class="dashboard-toolbar-icon dashboard-toolbar-wide" aria-label="Open in new tab"
              href={openHref()} target="_blank" rel="noopener noreferrer">
              <Icon name="external-link" aria-hidden="true" />
            </a>
          </Tooltip>
          <ActionMenu label="More dashboard actions" class="dashboard-toolbar-icon"
            trigger={<Icon name="ellipsis" aria-hidden="true" />} items={items()} fitViewport separateDanger appearance="batch" />
        </div>
      </div>
    </PageToolbar>;
  };

  return <main class="dashboard-view">
    <Show when={pinError()}>{(text) => <Notice>{text()}</Notice>}</Show>
    <Show when={copyStatus()}>{(text) => <Notice>{text()}</Notice>}</Show>
    <Switch fallback={
      <FrameView target={target()} mode="panel" stage onNavigate={followDashboard} renderHeader={(controls) => <>
        {header(controls)}
        <Show when={controls.error?.()}>{(failure) => error(controls.reload, hostErrorText(failure()))}</Show>
        <Show when={controls.loading() && !controls.error?.()}><DashboardLoading title={title()} /></Show>
      </>} />
    }>
      <Match when={waiting()}>
        {header()}
        <DashboardLoading title={title()} />
      </Match>
      <Match when={!dashboard() && host()?.state === "failed"}>
        {header()}
        {error(() => void refresh(gateway()))}
      </Match>
      <Match when={needsInput() && dashboard()}>
        {(row) => <>
          {header()}
          <Show when={JSON.stringify([gateway(), id(), query()])} keyed>
            <DashboardInputs dashboard={row()} query={query()} onSubmit={showDashboard} />
          </Show>
        </>}
      </Match>
    </Switch>
    <Show when={dialog()} keyed>{(current) => {
      const { kind, row } = current;
      return kind === "access"
        ? <DashboardAccessDialog dashboard={row.dashboard} gateway={row.gateway}
            onClose={() => setDialog(undefined)} onSaved={() => refresh(row.gateway)} />
        : <ConfirmDialog title={`Delete “${row.dashboard.title}”?`}
            description={DASHBOARD_DELETE_DESCRIPTION}
            confirmLabel="Delete" danger error={deleteError()} onCancel={() => setDialog(undefined)}
            onConfirm={async () => {
              try {
                if (await remove(row) && dialog() === current) {
                  setDialog(undefined);
                  navigate(backHref());
                }
              } catch (cause) {
                if (dialog() === current) {
                  setDeleteError(cause instanceof Error ? cause.message : "Unable to delete dashboard.");
                }
              }
            }} />;
    }}</Show>
  </main>;
}
