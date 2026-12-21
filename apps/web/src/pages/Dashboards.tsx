import { useLocation, useNavigate } from "@solidjs/router";
import { For, Index, Match, Show, Switch, createComputed, createEffect, createMemo, createSignal, on } from "solid-js";
import { claimDashboard, fetchDashboardRecipients } from "../api/dashboards";
import type { GatewayName } from "../api/gateway";
import { fetchMainAgentPreference } from "../api/main-agent";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { DashboardAccessDialog } from "../components/DashboardAccessDialog";
import { DASHBOARD_DELETE_DESCRIPTION } from "../components/DashboardListRow";
import { DashboardPageRow } from "../components/DashboardPageRow";
import { DashboardClaimDialog } from "../components/chat/DashboardDialogs";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { EmptyState } from "../components/ui/EmptyState";
import { Icon } from "../components/ui/Icon";
import { Notice } from "../components/ui/Notice";
import { PageToolbar } from "../components/PageToolbar";
import { PageHeader } from "../components/ui/PageHeader";
import { Skeleton } from "../components/ui/Skeleton";
import { useGatewayModes } from "../lib/account-teams";
import { dashboardGatewayLabel, useDashboardList, type LocatedDashboard } from "../lib/dashboard-list";
import { dashboardAccess, viewDashboardList } from "../lib/dashboard-list-view";
import { dashboardGatewayValue, dashboardScope, dashboardView } from "../lib/dashboard-scope";
import { missingGatewayText, type GatewaySelection } from "../lib/gateway-choice";
import { useSectionGateways } from "../lib/section-gateway";
import "./Dashboards.css";

export function Dashboards() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = useDashboardList();
  const { singleUser } = useGatewayModes();
  const preferences = useSectionGateways();
  const scope = () => dashboardScope(location.search);
  const scopeKey = createMemo(() => dashboardGatewayValue(scope()));
  const view = () => dashboardView(location.search);
  const shared = () => view() === "shared";
  state.readGatewayNames(true);
  state.loadAgents();
  const [visit, setVisit] = createSignal<ReturnType<typeof state.load>>();
  const [managing, setManaging] = createSignal<LocatedDashboard>();
  const [deleting, setDeleting] = createSignal<LocatedDashboard>();
  const [deleteError, setDeleteError] = createSignal<string>();
  const [claiming, setClaiming] = createSignal<LocatedDashboard>();
  const [claimError, setClaimError] = createSignal<string>();
  const [query, setQuery] = createSignal("");
  const [pressed, setPressed] = createSignal<ReadonlySet<string>>(new Set<string>());
  const [recipients, setRecipients] = createSignal<ReadonlyMap<GatewayName, ReadonlyMap<string, string>>>(new Map());
  const askedRecipients = new Set<GatewayName>();
  let search: HTMLInputElement | undefined;
  createComputed(on(scopeKey, (key) => {
    setManaging(undefined);
    setDeleting(undefined);
    setDeleteError(undefined);
    setClaiming(undefined);
    setClaimError(undefined);
    askedRecipients.clear();
    preferences.remember("dashboards", key);
    setVisit(state.load(scope()));
  }));
  createComputed(on([view, scopeKey], () => { setQuery(""); setPressed(new Set<string>()); }, { defer: true }));
  const list = createMemo(() => state.read(scope()));
  const rows = () => list()[view()];
  createComputed(on(rows, (currentRows) => {
    const selected = pressed();
    if (!selected.size) return;
    const present = new Set(currentRows.map(({ dashboard }) => dashboard.agentId));
    const remaining = new Set([...selected].filter((agentId) => present.has(agentId)));
    if (remaining.size !== selected.size) setPressed(remaining);
  }));
  const found = createMemo(() => viewDashboardList({ rows: rows(), search: query(), pressed: pressed(), now: new Date() }));
  const showGateway = () => scope().kind === "all" && state.knownNames().length > 0;
  const missing = createMemo<Extract<GatewaySelection, { state: "missing" }> | undefined>(() => {
    const current = scope();
    const names = state.names();
    if (names.state === "failed") return { state: "missing", gateway: scopeKey() ?? "", reason: "failed" };
    if (current.kind !== "linked") return;
    if (names.state === "unavailable") return { state: "missing", gateway: current.name, reason: "unavailable" };
    if (names.state === "ready" && !names.names.includes(current.name)) {
      return { state: "missing", gateway: current.name, reason: "unknown" };
    }
  });

  // Shares hold user ids only. Each multi-user gateway tells the names once per visit.
  createEffect(() => {
    for (const { gateway, dashboard } of list().owned) {
      if (askedRecipients.has(gateway) || singleUser(gateway) || !dashboard.shares?.some((share) => share.kind === "user")) continue;
      askedRecipients.add(gateway);
      fetchDashboardRecipients(gateway).then(({ users }) =>
        setRecipients((previous) => new Map(previous).set(gateway, new Map(users.map((user) => [user.id, user.name])))),
      ).catch(() => {});
    }
  });

  const clearFilters = () => {
    setQuery("");
    setPressed(new Set<string>());
    search?.focus();
  };
  const togglePressed = (agentId: string) => setPressed((previous) => {
    const next = new Set(previous);
    if (!next.delete(agentId)) next.add(agentId);
    return next;
  });
  const openChat = async () => {
    const preference = await fetchMainAgentPreference().catch(() => null);
    navigate(preference?.accessible && preference.mainAgentId ? `/chat/${encodeURIComponent(preference.mainAgentId)}` : "/");
  };
  const failedHosts = () => list().hosts.filter((host) => host.state === "failed" || host.retrying).map((host) => host.gateway);

  // Notices sit under the toolbar when there are rows, so they read as part of the list; otherwise at the top.
  const notices = () => <>
      <Show when={missing()}>{(problem) =>
        <Notice onAction={problem().reason === "failed" ? () => state.readGatewayNames(true) : undefined}>{missingGatewayText(problem())}</Notice>
      }</Show>
      <For each={failedHosts()}>{(gateway) =>
        <Notice busy={list().hosts.some((host) => host.gateway === gateway && host.retrying)} onAction={() => void visit()?.refresh(gateway)}>
          Couldn’t load dashboards from {dashboardGatewayLabel(gateway)}.
          {list().hosts.some((host) => host.gateway !== gateway && host.state === "ready") ? " The other gateways loaded." : ""}
        </Notice>
      }</For>
      <Show when={visit()?.pinError()}>{(error) => <Notice>{error()}</Notice>}</Show>
  </>;

  return (
    <main class="dashboards-page">
      <PageToolbar>
        <button type="button" class="dashboards-back" aria-label="Back" onClick={() => navigate(-1)}><Icon name="arrow-left" aria-hidden="true" /></button>
      </PageToolbar>
      <PageHeader title={shared() ? "Shared with me" : "Your dashboards"}
        lead={shared() ? "Dashboards other people shared with you." : "Your agents build these in chat. Ask one to build a new dashboard or change one."} />
      <Show when={!list()[view()].length}>{notices()}</Show>
      <Switch>
        <Match when={list()[view()].length === 0 && list().loading}><Skeleton rows={4} /></Match>
        <Match when={list()[view()].length === 0 && list().complete}>
          <Show when={shared()} fallback={
            <EmptyState icon="chart-line" title="No dashboards yet" action={{ label: "Open a chat", icon: "message-circle", onClick: () => void openChat() }}>
              Ask any agent in chat: <span class="dashboards-empty-quote">“Build me a dashboard of my spending by month.”</span> It shows up here, with live data.
            </EmptyState>
          }>
            <EmptyState title="Nothing shared with you yet">When someone shares a dashboard with you, it shows here.</EmptyState>
          </Show>
        </Match>
        <Match when={list()[view()].length > 0}>
          <div class="dashboards-toolbar">
            <div class="dashboards-search">
              <Icon name="search" aria-hidden="true" />
              <input ref={search} type="search" aria-label="Search dashboards" placeholder="Search dashboards" autocomplete="off"
                value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
              <Show when={query()}>
                <button type="button" aria-label="Clear search field" onClick={() => { setQuery(""); search?.focus(); }}>
                  <Icon name="x" aria-hidden="true" />
                </button>
              </Show>
            </div>
            <Show when={found().chips.length > 1}>
              {/* Index keeps each button in place while its chip is rebuilt, so a toggled chip keeps keyboard focus. */}
              <Index each={found().chips}>{(chip) =>
                <button type="button" class="dashboards-chip" aria-pressed={chip().pressed} onClick={() => togglePressed(chip().agentId)}>
                  <span class="dashboards-chip-avatar" aria-hidden="true"><AgentAvatarFill agentId={chip().agentId} avatar={state.avatar(chip().agentId)} /></span>
                  <span>{chip().name}</span>{" "}<span class="dashboards-chip-count">{chip().count}</span>
                </button>
              }</Index>
            </Show>
          </div>
          {notices()}
          <Show when={found().noMatch}>
            <p class="dashboards-nomatch" role="status">
              {query().trim() ? `No dashboards match “${query().trim()}”.` : "No dashboards match these filters."}{" "}
              <button type="button" onClick={clearFilters}>Clear filters</button>
            </p>
          </Show>
          <Index each={found().groups}>{(group) =>
            <section class="dashboards-group" aria-label={group().label}>
              <h3>{group().label}</h3>
              <ul>
                <Index each={group().rows}>{(entry) =>
                  <DashboardPageRow row={entry().row} date={entry().date} singleUser={singleUser(entry().row.gateway)} showGateway={showGateway()}
                    access={singleUser(entry().row.gateway) ? undefined : dashboardAccess(entry().row.dashboard, recipients().get(entry().row.gateway))}
                    avatar={state.avatar(entry().row.dashboard.agentId)} pinPending={state.pinPending(entry().row)}
                    onPin={() => void visit()?.togglePin(entry().row)}
                    onManage={() => setManaging(entry().row)}
                    onDelete={() => { setDeleteError(undefined); setDeleting(entry().row); }}
                    onClaim={() => { setClaimError(undefined); setClaiming(entry().row); }} />
                }</Index>
              </ul>
            </section>
          }</Index>
        </Match>
      </Switch>
      <Show when={managing()} keyed>{(row) => {
        const owner = visit();
        return <DashboardAccessDialog dashboard={row.dashboard} gateway={row.gateway}
          onClose={() => setManaging(undefined)} onSaved={() => owner?.refresh(row.gateway)} />;
      }}</Show>
      <Show when={claiming()} keyed>{(row) => {
        const owner = visit();
        const live = () => visit() === owner;
        return <DashboardClaimDialog dashboard={row.dashboard} singleUser={singleUser(row.gateway)} error={claimError()}
          onCancel={() => setClaiming(undefined)}
          onConfirm={async () => {
            try {
              await claimDashboard(row.dashboard.id, row.gateway);
              if (!live()) return;
              await owner?.refresh(row.gateway);
              if (live()) setClaiming(undefined);
            } catch (cause) {
              if (live()) setClaimError(cause instanceof Error ? cause.message : "Unable to claim dashboard.");
            }
          }} />;
      }}</Show>
      <Show when={deleting()} keyed>{(row) => {
        const owner = visit();
        return <ConfirmDialog title={`Delete “${row.dashboard.title}”?`}
          description={DASHBOARD_DELETE_DESCRIPTION}
          confirmLabel="Delete" danger error={deleteError()} onCancel={() => setDeleting(undefined)} onConfirm={async () => {
            try {
              if (await owner?.remove(row)) setDeleting(undefined);
            } catch (cause) {
              if (visit() === owner) setDeleteError(cause instanceof Error ? cause.message : "Unable to delete dashboard.");
            }
          }} />;
      }}</Show>
    </main>
  );
}
