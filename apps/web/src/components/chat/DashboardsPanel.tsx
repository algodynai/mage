import { createMemo, createSignal, For, Match, onCleanup, Show, Switch, type JSX } from "solid-js";
import type { AgentDashboard } from "../../api/agents";
import { accessOf, dashboardOpenHref, ownershipLabel, rowTargets } from "../DashboardListRow";
import { ActionMenu } from "../ui/ActionMenu";
import { Icon } from "../ui/Icon";
import { Tooltip } from "../ui/Tooltip";
import type { AgentDashboards } from "./agent-dashboards";
import "./styles/artifacts-panel.css";
import "./styles/dashboards-panel.css";

/** The matched part of a title is marked. Matching ignores case. */
function Highlight(props: { text: string; query: string }) {
  const parts = createMemo(() => {
    const needle = props.query.trim().toLowerCase();
    const at = needle ? props.text.toLowerCase().indexOf(needle) : -1;
    return at < 0 ? undefined : [props.text.slice(0, at), props.text.slice(at, at + needle.length), props.text.slice(at + needle.length)] as const;
  });
  return <Show when={parts()} fallback={props.text}>{(split) => <>{split()[0]}<mark>{split()[1]}</mark>{split()[2]}</>}</Show>;
}

function DashboardRowItem(props: {
  dashboard: AgentDashboard; time?: string; state: AgentDashboards; onOpen?: () => void; query?: string; usedBy?: AgentDashboard[]; needs?: string[];
}) {
  const { state } = props;
  const gateway = () => state.gateway();
  const targets = () => rowTargets(props.dashboard, gateway());
  const detail = () => !!props.needs;
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    const open = targets().open;
    if (!open) return;
    try {
      await navigator.clipboard.writeText(new URL(open, window.location.origin).href);
      setCopied(true);
      clearTimeout(timer);
      timer = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  const access = () => {
    const found = accessOf(props.dashboard);
    return found && { ...found, icon: found.icon === "users-round" ? "users" as const : found.icon };
  };
  const owner = () => state.singleUser() ? (props.dashboard.legacy ? "Not claimed" : undefined) : ownershipLabel(props.dashboard);
  const menu = () => [
    ...(!detail() && targets().open ? [{ label: "Open in browser", icon: "external-link" as const, onSelect: () => { window.open(targets().open, "_blank", "noopener,noreferrer"); } }] : []),
    { label: "Copy link", icon: "link" as const, onSelect: () => void copy() },
    ...(props.dashboard.legacy ? [{ label: "Claim…", icon: "hand" as const, onSelect: () => state.claim.open(props.dashboard) }] : []),
    ...(!state.singleUser() && props.dashboard.isOwner ? [{ label: "Manage access…", icon: "users" as const, onSelect: () => state.access.open(props.dashboard) }] : []),
  ];
  const meta = (): JSX.Element => detail()
    ? <>
      {`Needs ${props.needs!.join(", ")} · `}
      <Show when={props.usedBy?.length} fallback="Not linked from any dashboard">
        {"Used by "}
        <For each={props.usedBy}>{(parent, index) => <>
          {index() ? ", " : ""}<a href={dashboardOpenHref(parent, gateway()) ?? "#"} target="_blank" rel="noopener noreferrer">{parent.title}</a>
        </>}</For>
      </Show>
      <Show when={owner()}>{(label) => ` · ${label()}`}</Show>
    </>
    : <Show when={owner()}>{(label) => <>
      <span class="dashboard-owner">{label()}</span>
      <Show when={!state.singleUser() ? access() : undefined}>{(found) => <>
        {" · "}<span class="dashboard-access" title={found().title}><Icon name={found().icon} aria-hidden="true" />{found().label}</span>
      </>}</Show>
    </>}</Show>;
  return <li class="artifact-row dashboard-row" classList={{ "dashboard-row-detail": detail(), "dashboard-row-copied": copied() }}>
    <Show when={props.onOpen}>
      <button type="button" class="artifact-row-open" aria-label={`Open ${props.dashboard.title}`} onClick={() => props.onOpen!()} />
    </Show>
    <div class="artifact-tile" aria-hidden="true"><Icon name={detail() ? "file-search" : "layout-dashboard"} aria-hidden="true" /></div>
    <div class="artifact-row-copy">
      <div class="artifact-row-title"><Highlight text={props.dashboard.title} query={props.query ?? ""} /></div>
      <Show when={detail() || owner()}><div class="artifact-row-meta">{meta()}</div></Show>
    </div>
    <span class="artifact-row-time" role="status">
      <Show when={copied()} fallback={props.time}><span class="dashboard-copied"><Icon name="check" aria-hidden="true" />Copied</span></Show>
    </span>
    <div class="artifact-row-actions">
      <Show when={!detail() ? targets().open : undefined}>{(href) =>
        <Tooltip label="Open in browser"><a class="artifact-action" href={href()} target="_blank" rel="noopener noreferrer"
          aria-label={`Open ${props.dashboard.title} in browser`}><Icon name="external-link" aria-hidden="true" /></a></Tooltip>
      }</Show>
      <ActionMenu label={`More for ${props.dashboard.title}`} class="artifact-action" fitViewport menuClass="dashboard-menu"
        trigger={<Icon name="ellipsis" aria-hidden="true" />} items={menu()} />
    </div>
  </li>;
}

export function DashboardsPanel(props: { agentName: string; state: AgentDashboards; onOpen: (dashboard: AgentDashboard) => void }) {
  const { state } = props;
  let search: HTMLInputElement | undefined;
  const clear = () => { state.setQuery(""); search?.focus(); };
  const searching = () => !!state.query().trim();
  const detail = () => searching() ? [] : state.detail();
  return <div class="artifacts-list agent-dashboards-list">
    <Show when={!state.error() && !state.empty()}>
      <div class="artifacts-search">
        <Icon name="search" aria-hidden="true" />
        <input ref={search} type="search" aria-label={`Search ${props.agentName}'s dashboards`}
          placeholder={state.loading() ? "Search dashboards" : `Search ${state.total()} dashboards`} autocomplete="off" disabled={state.loading()}
          value={state.query()} onInput={(event) => state.setQuery(event.currentTarget.value)} />
        <Show when={state.query()}>
          <button type="button" class="artifact-action" aria-label="Clear search" onClick={clear}><Icon name="x" aria-hidden="true" /></button>
        </Show>
      </div>
    </Show>
    <Switch>
      <Match when={state.error()}>
        <div class="artifact-empty" role="status"><b>Couldn’t load {props.agentName}’s dashboards</b>
          <button type="button" onClick={() => void state.retry()}>Retry</button></div>
      </Match>
      <Match when={state.loading()}>
        <div class="dashboards-skeleton" role="status" aria-label="Loading dashboards">
          <For each={[46, 62, 38]}>{(width) => <div class="artifact-row artifact-skeleton" aria-hidden="true">
            <div class="artifact-tile" /><div class="artifact-row-copy"><span style={{ width: `${width}%` }} /><span style={{ width: `${width - 14}%` }} /></div>
          </div>}</For>
        </div>
      </Match>
      <Match when={state.empty()}>
        <div class="artifact-empty"><b>No dashboards yet</b>Ask {props.agentName} in chat to build one. It shows up here.</div>
      </Match>
      <Match when={searching() && !state.groups().length}>
        <div class="artifact-empty"><b>Nothing matches “{state.query().trim()}”</b>
          <button type="button" onClick={clear}>Clear search</button></div>
      </Match>
      <Match when={true}>
        <For each={state.groups()}>{(group) => <section class="artifact-group" aria-label={group.label}>
          <h3>{group.label}</h3>
          <ul><For each={group.rows}>{(item) =>
            <DashboardRowItem dashboard={item.dashboard} time={item.time} state={state} query={state.query()}
              onOpen={() => props.onOpen(item.dashboard)} />
          }</For></ul>
        </section>}</For>
        <Show when={detail().length}>
          <section class="artifact-group" aria-label="Detail pages">
            <h3>Detail pages · {detail().length}</h3>
            <p class="dashboards-note">They need a value in the URL, so they open from a dashboard that links to them.</p>
            <ul><For each={detail()}>{(item) =>
              <DashboardRowItem dashboard={item.dashboard} state={state} usedBy={item.usedBy} needs={item.dashboard.params} />
            }</For></ul>
          </section>
        </Show>
      </Match>
    </Switch>
  </div>;
}
