import { A, useNavigate } from "@solidjs/router";
import { createComputed, createMemo, createSignal, createUniqueId, For, Show, onCleanup } from "solid-js";
import { useDurableMode } from "../../api/durable-mode";
import type { ScheduleJob } from "../../api/schedules";
import { connectHref } from "../../lib/connect-href";
import { createLiveClock } from "../../lib/live-clock";
import { MODES } from "../../lib/schedule-actions";
import { describeSchedule, elapsedTime, jobSummary, scheduleDeleteDescription } from "../../lib/schedule-format";
import { ActionMenu } from "../ui/ActionMenu";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Highlight } from "../ui/Highlight";
import { Icon } from "../ui/Icon";
import { PanelViewSwitch } from "../ui/PanelViewSwitch";
import { Switch } from "../ui/Switch";
import { formatNextRun, formatRunDay, formatRunStart, isPaused, jobTab, runStatuses, type Attention, type createAgentJobs, type RunLine } from "./agent-jobs";
import { Button } from "../ui/Button";
import { NewJobForm } from "./NewJobForm";
import { PrivateItemsToggle } from "./PrivateItemsToggle";
import "./styles/artifacts-panel.css";
import "./JobsPanel.css";

type Tab = ReturnType<typeof jobTab>;
const ranOnceTitle = "This job ran once. Use Run now to run it again.";

/** Active: next run, soonest first. Disabled: last run, newest first. Jobs without the time come last. */
const sortTime = (tab: Tab, job: ScheduleJob) =>
  (tab === "active" ? job.state?.nextRunAtMs : job.state?.lastRunAtMs && -job.state.lastRunAtMs) ?? Infinity;
function compareJobs(tab: Tab, a: ScheduleJob, b: ScheduleJob) {
  const [first, second] = [sortTime(tab, a), sortTime(tab, b)];
  return first === second ? a.name.localeCompare(b.name) : first - second;
}

export function JobsPanel(props: { agentName: string; state: ReturnType<typeof createAgentJobs> }) {
  const actions = props.state.actions;
  const navigate = useNavigate();
  const panelId = createUniqueId();
  const durable = useDurableMode();
  const [formOpen, setFormOpen] = createSignal(false);
  const [tab, setTab] = createSignal<Tab>("active");
  const [notice, setNotice] = createSignal<{ text: string; undo?: () => void }>();
  const [query, setQuery] = createSignal("");
  const term = () => props.state.jobs().length ? query().trim() : "";
  const matches = (job: ScheduleJob) => job.name.toLowerCase().includes(term().toLowerCase());
  let panel!: HTMLDivElement;
  let search: HTMLInputElement | undefined;
  const changeQuery = (value: string) => {
    setNotice(undefined);
    setQuery(value);
  };
  const clearSearch = () => {
    changeQuery("");
    search?.focus();
  };
  let undoButton: HTMLButtonElement | undefined;
  const byId = (attribute: "jobId" | "row", id: string) =>
    Array.from(panel.querySelectorAll<HTMLElement>(attribute === "jobId" ? "[data-job-id]" : "[data-row]"))
      .find((element) => element.dataset[attribute] === id);
  const selectTab = (next: Tab) => {
    setTab(next);
    setNotice(undefined);
    props.state.closeRuns();
  };
  const closeForm = (jobId?: string) => {
    const identity = props.state.identity();
    if (jobId) {
      selectTab("active");
      setQuery("");
    }
    setFormOpen(false);
    requestAnimationFrame(() => {
      if (!panel.isConnected || formOpen() || identity !== props.state.identity()) return;
      const title = jobId && byId("jobId", jobId);
      (title || panel.querySelector<HTMLElement>(".jobs-panel-new"))?.focus();
    });
  };
  createComputed(() => {
    void props.state.identity();
    setFormOpen(false);
    setTab("active");
    setNotice(undefined);
    setQuery("");
  });

  const inTab = createMemo(() => props.state.jobs().filter((job) => jobTab(job) === tab()));
  const count = (of: Tab) => props.state.jobs().filter((job) => jobTab(job) === of && matches(job)).length;
  // The order is fixed when the panel opens, and on a new tab or agent. A refresh then changes text, not places.
  const order = createMemo<{ key: string; ids: string[] }>((previous) => {
    if (props.state.loading()) return { key: "", ids: [] };
    const current = tab();
    const key = `${current} ${props.state.identity()}`;
    const rows = [...inTab()].sort((a, b) => compareJobs(current, a, b));
    if (previous.key !== key || !previous.ids.length) return { key, ids: rows.map((job) => job.id) };
    const known = new Map(props.state.jobs().map((job) => [job.id, job]));
    const ids = [...previous.ids];
    for (const job of rows) {
      if (ids.includes(job.id)) continue;
      const at = ids.findIndex((id) => {
        const other = known.get(id);
        return other && jobTab(other) === current && sortTime(current, job) < sortTime(current, other);
      });
      ids.splice(at < 0 ? ids.length : at, 0, job.id);
    }
    return { key, ids };
  }, { key: "", ids: [] });
  const attention = createMemo(() => new Map(props.state.needs().map((entry) => [entry.job.id, entry])));
  const ordered = createMemo(() => {
    const rows = new Map(inTab().map((job) => [job.id, job]));
    return order().ids.flatMap((id) => rows.get(id) ?? []).filter(matches);
  });
  const needy = createMemo(() => tab() !== "active" ? [] : [
    ...ordered().filter(isPaused),
    ...ordered().filter((job) => !isPaused(job) && attention().has(job.id)),
  ]);
  const attentionTitle = () => {
    const shown = needy().length;
    const total = inTab().filter((job) => isPaused(job) || attention().has(job.id)).length;
    if (shown < total) return `${shown} of ${total} jobs that need attention`;
    return shown === 1 ? "1 job needs attention" : `${shown} jobs need attention`;
  };
  const others = createMemo(() => tab() !== "active" ? ordered() : ordered().filter((job) => !isPaused(job) && !attention().has(job.id)));

  const nextRun = (job: ScheduleJob) => job.state?.nextRunAtMs === undefined ? undefined : formatNextRun(job.state.nextRunAtMs);
  // Announces a job that works again, and keeps the keyboard focus on it when it leaves the section.
  createComputed(() => {
    const failing = attention();
    const { paused, rerun } = props.state.awaited;
    for (const job of props.state.jobs()) {
      let text: string | undefined;
      if (isPaused(job)) paused.set(job.id, job.pausedReason!.integration);
      else {
        const account = paused.get(job.id);
        paused.delete(job.id);
        const at = nextRun(job);
        if (account && job.enabled !== false) text = `${account} is reconnected. ${job.name} runs again${at ? ` ${at}` : ""}.`;
      }
      let works = false;
      if (rerun.has(job.id) && job.state?.runningForMs === undefined) {
        const off = jobTab(job) === "disabled";
        // Only a success counts. An older linked gateway shows it in the history alone.
        const result = job.state?.lastStatus ?? (job.state?.lastRunAtMs === undefined
          ? props.state.runs(job.id)?.find((run) => run.status !== "running")?.status : undefined);
        works = !off && !failing.has(job.id) && result === "ok";
        // A new result that still fails, or a switch off, ends the wait without a notice.
        if (off || works || job.state?.lastRunAtMs !== rerun.get(job.id)) rerun.delete(job.id);
      }
      if (works) {
        text = `${job.name} works again.`;
        const focused = document.activeElement;
        if (focused === document.body || focused?.closest<HTMLElement>("[data-row]")?.dataset.row === job.id) {
          requestAnimationFrame(() => byId("jobId", job.id)?.focus());
        }
      }
      if (text) setNotice({ text });
    }
  });

  const toggle = async (job: ScheduleJob, enabled: boolean) => {
    const id = job.id;
    // A switch by hand is not a reconnect.
    props.state.awaited.paused.delete(id);
    if (!await actions.toggleEnabled(job, enabled)) return;
    props.state.awaited.paused.delete(id);
    props.state.toggleRuns(id, false);
    const at = nextRun(job);
    setNotice({
      text: enabled ? `${job.name} is on.${at ? ` Next run ${at}.` : ""}` : `${job.name} moved to Disabled.`,
      undo: async () => {
        setNotice(undefined);
        panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
        await actions.toggleEnabled(job, !enabled);
      },
    });
    requestAnimationFrame(() => undoButton?.focus());
  };
  const runAgain = async (job: ScheduleJob) => {
    props.state.awaited.rerun.set(job.id, job.state?.lastRunAtMs);
    if (!await props.state.runNow(job)) props.state.awaited.rerun.delete(job.id);
  };

  const now = createLiveClock(() => props.state.jobs().some((job) => props.state.expanded().has(job.id)
    && props.state.runs(job.id)?.some((run) => run.status === "running")));
  onCleanup(() => {
    actions.closeDelete();
    props.state.closeRuns();
  });

  const historyHref = (job: ScheduleJob) => `/agents/${encodeURIComponent(props.state.agentId()!)}/schedules/${encodeURIComponent(job.id)}/runs`;

  function runLine(job: ScheduleJob, line: RunLine) {
    const run = line.run;
    const failed = line.tone === "error" || line.tone === "past" || line.tone === "interrupted";
    const content = <>
      <time datetime={new Date(line.startedAt).toISOString()}>{formatRunStart(new Date(line.startedAt).toISOString())}</time>
      <Show when={line.tone !== "running"} fallback={<i aria-hidden="true" />}>
        <Icon name={failed ? "circle-alert" : "check"} aria-hidden="true" />
      </Show>
      <span class="jobs-panel-outcome" title={line.title ?? line.text}>{line.text}</span>
      <span class="jobs-panel-duration">
        {!run ? "" : run.finishedAt ? elapsedTime(Date.parse(run.finishedAt) - line.startedAt)
          : run.status === "running" ? elapsedTime(now() - line.startedAt) : "—"}
      </span>
    </>;
    return <Show when={run} fallback={<div class="jobs-panel-run" data-tone={line.tone}>{content}</div>}>{(stored) =>
      <A class="jobs-panel-run" data-tone={line.tone} href={`${historyHref(job)}/${encodeURIComponent(stored().id)}`}
        aria-label={`${runStatuses[stored().status]} run of ${job.name}, ${formatRunStart(stored().startedAt)}`}>{content}</A>
    }</Show>;
  }

  function why(job: ScheduleJob, entry: () => Attention | undefined, canToggle: () => boolean) {
    const failed = () => {
      const current = entry();
      return current?.kind === "failed" ? current : undefined;
    };
    const busy = () => !!props.state.starting[job.id] || props.state.isRunning(job);
    return <Show when={isPaused(job)} fallback={<Show when={failed()}>{(current) => <>
      <p class="jobs-panel-why" data-kind="failed">
        <b><Icon name="circle-alert" aria-hidden="true" />Failed{current().at === undefined ? "" : ` ${formatRunStart(new Date(current().at!).toISOString())}`}</b>
        <span>{current().reason}</span>
      </p>
      <div class="jobs-panel-fix">
        <Show when={props.state.canRun(job)}>
          <Button size="sm" icon="play" disabled={busy()} onClick={() => void runAgain(job)}>{busy() ? "Running…" : "Run again"}</Button>
        </Show>
        <Show when={current().runId}>{(runId) =>
          <Button size="sm" variant="ghost" onClick={() => navigate(`${historyHref(job)}/${encodeURIComponent(runId())}`)}>Open failed run</Button>
        }</Show>
      </div>
    </>}</Show>}>
      <p class="jobs-panel-why" data-kind="paused">
        <b><Icon name="circle-alert" aria-hidden="true" />Paused {formatRunStart(job.pausedReason!.at)}</b>
        <span>Once {job.pausedReason!.integration} is reconnected, this job runs again by itself.</span>
      </p>
      <Show when={canToggle()}>
        <div class="jobs-panel-fix">
          <A class="ui-button ui-button--sm ui-button--primary ui-button-link"
            href={connectHref(props.state.agentId()!, props.state.gateway(), job.pausedReason!.connectPath)}>
            Reconnect {job.pausedReason!.integration}
          </A>
        </div>
      </Show>
    </Show>;
  }

  function row(job: ScheduleJob, inSection: boolean) {
    const { alertsTitle, canChangeAlerts, mode, attribution, enabled, toggling, canToggle, toggleTitle, deleteTitle, modeTitle, canChangeMode } = actions.forJob(job);
    const ranOnce = () => !enabled() && !!job.schedule.runAt && Date.parse(job.schedule.runAt) <= Date.now();
    const switchTitle = () => canToggle() && ranOnce() ? ranOnceTitle : toggleTitle();
    const lines = createMemo(() => props.state.monitoring() ? props.state.runLines(job) : []);
    const open = () => props.state.expanded().has(job.id) && lines().length > 0;
    const lastRun = () => {
      const at = job.state?.lastRunAtMs ?? props.state.runLines(job)[0]?.startedAt;
      return at === undefined ? "Never run" : `Last run ${formatRunDay(at)}`;
    };
    const summary = () => [
      jobTab(job) === "disabled" ? lastRun() : enabled() && !isPaused(job) && nextRun(job) ? `Next ${nextRun(job)}` : "",
      describeSchedule(job.schedule) + (job.schedule.tz && job.schedule.tz !== Intl.DateTimeFormat().resolvedOptions().timeZone ? ` (${job.schedule.tz})` : ""),
      actions.singleUser() ? "" : mode() === "owner" ? "Mine" : "Team",
    ].filter(Boolean).join(" · ");
    const by = () => <Show when={attribution()}>{(name) => <div class="jobs-panel-attribution">{name()}</div>}</Show>;
    return <section class="jobs-panel-job" data-row={job.id}>
      <div class="jobs-panel-heading">
        <strong data-job-id={job.id} tabIndex={-1} title={jobSummary(job)}><Highlight text={job.name} query={term()} /></strong>
        <div class="jobs-panel-actions">
          <Show when={!inSection && props.state.canRun(job)}>
            <span title={props.state.starting[job.id] || props.state.isRunning(job) ? `${job.name} is running` : "Run now"}>
              <button type="button" class="chat-toolbar-button jobs-panel-play"
                aria-label={`Run ${job.name} now`} aria-busy={!!props.state.starting[job.id]}
                disabled={props.state.starting[job.id] || props.state.isRunning(job)}
                onClick={() => {
                  props.state.toggleRuns(job.id, true);
                  void props.state.runNow(job);
                }}>
                <Icon name="play" aria-hidden="true" />
              </button>
            </span>
          </Show>
          <span title={switchTitle()}><Switch aria-label={`Run ${job.name} on schedule`} checked={enabled()} busy={toggling()} title={switchTitle()}
            disabled={!canToggle() || ranOnce()} onChange={(next) => void toggle(job, next)} /></span>
          <ActionMenu label={`More for ${job.name}`} class="chat-toolbar-button jobs-panel-more" menuClass="jobs-panel-menu" fitViewport selection
            trigger={<Icon name="ellipsis" aria-hidden="true" />} items={[
              ...(isPaused(job) && props.state.canRun(job) ? [{ label: "Run now", disabled: props.state.isRunning(job), onSelect: () => void runAgain(job) }] : []),
              ...(props.state.monitoring() ? [{ label: "Run history", onSelect: () => navigate(historyHref(job)) }] : []),
              ...(actions.singleUser() ? [] : MODES.map((option) => ({
                label: `Runs with ${option.label}`, checked: mode() === option.mode,
                disabled: !canChangeMode(option.mode), reason: modeTitle(option.mode, option.title),
                title: option.title, onSelect: () => void actions.changeMode(job, option.mode),
              }))),
              ...(durable() && actions.canAlert() ? [{
                label: "Alerts in my Open loops", toggle: true, checked: actions.alertsMe(job),
                disabled: !canChangeAlerts(), reason: alertsTitle(), onSelect: () => void actions.toggleAlerts(job),
              }] : []),
              {
                label: "Delete", danger: true, disabled: !canToggle(), reason: deleteTitle(),
                onSelect: () => actions.openDelete(job),
              },
            ]} />
        </div>
      </div>
      <div class="jobs-panel-when">
        <span>{summary()}</span>
        <Show when={lines().length}>
          <button type="button" class="jobs-panel-toggle-runs" aria-expanded={open()}
            aria-label={`${open() ? "Hide" : "Show"} runs of ${job.name}`} onClick={() => props.state.toggleRuns(job.id)}>
            {open() ? "Hide runs" : "Show runs"}<Icon name="chevron-down" aria-hidden="true" />
          </button>
        </Show>
      </div>
      <Show when={!lines().length}>{by()}</Show>
      <Show when={inSection}>{why(job, () => attention().get(job.id), canToggle)}</Show>
      <Show when={jobTab(job) === "disabled" && jobSummary(job)}>{(text) => <p class="jobs-panel-what" title={text()}>{text()}</p>}</Show>
      <Show when={open()}>
        <div class="jobs-panel-runs" aria-label={`Last runs of ${job.name}`} role="group">
          <For each={lines()}>{(line) => runLine(job, line)}</For>
          {by()}
        </div>
      </Show>
    </section>;
  }

  const tabExtra = (of: Tab) => <small class="jobs-panel-tab-count">{count(of)}</small>;
  const views = [{ id: "active", label: "Active", extra: tabExtra("active") }, { id: "disabled", label: "Disabled", extra: tabExtra("disabled") }] as const;
  const loaded = () => !props.state.loading() && !props.state.error();

  /** The empty list during a search: it points to the other tab, or offers to clear the search. */
  function noMatch() {
    const other = () => tab() === "active" ? "disabled" as const : "active" as const;
    const name = () => other() === "active" ? "Active" : "Disabled";
    return <div class="jobs-panel-empty">
      <Show when={count(other())} fallback={<>
        <h3>No job matches “{term()}”</h3>
        <p>Search looks at job names, in Active and Disabled.</p>
        <Button size="sm" onClick={clearSearch}>Clear search</Button>
      </>}>
        <h3>No {tab()} job matches “{term()}”</h3>
        <p>{count(other()) === 1 ? "1 job matches" : `${count(other())} jobs match`} in {name()}.</p>
        <Button size="sm" onClick={() => {
          selectTab(other());
          panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
        }}>Show {count(other()) === 1 ? "it" : "them"} in {name()}</Button>
      </Show>
    </div>;
  }

  const list = () => <>
    <Show when={props.state.canCreate() || props.state.jobs().length || props.state.isSuperadmin()}>
      <PanelViewSwitch label="Show" views={views} value={tab()} onChange={selectTab} panelId={panelId}
        trailing={<>
          <Show when={props.state.isSuperadmin()}><PrivateItemsToggle /></Show>
          <Show when={props.state.canCreate()}>
            <Button size="sm" icon="plus" classList={{ "jobs-panel-new": true }} onClick={() => setFormOpen(true)}>New job</Button>
          </Show>
        </>} />
    </Show>
    <Show when={props.state.jobs().length}>
      <div class="artifacts-search jobs-panel-search">
        <Icon name="search" aria-hidden="true" />
        <input ref={search} type="search" aria-label={`Search ${props.agentName}’s jobs by name`} autocomplete="off" spellcheck={false}
          placeholder={`Search ${props.state.jobs().length} ${props.state.jobs().length === 1 ? "job" : "jobs"}`}
          value={query()} onInput={(event) => changeQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !query()) return;
            event.preventDefault();
            clearSearch();
          }} />
        <Show when={query()}>
          <button type="button" class="artifact-action" aria-label="Clear search" onClick={clearSearch}><Icon name="x" aria-hidden="true" /></button>
        </Show>
        <span class="jobs-panel-sr-only" aria-live="polite">{term() ? `${count("active")} active and ${count("disabled")} disabled jobs match` : ""}</span>
      </div>
    </Show>
    <div class="jobs-panel-list" id={panelId} role="tabpanel" aria-labelledby={`${panelId}-tab-${tab()}`}>
      <Show when={notice()}>{(current) => <div class="jobs-panel-notice" role="status">
        <Icon name="check" aria-hidden="true" /><span>{current().text}</span>
        <Show when={current().undo}>{(undo) => <Button ref={undoButton} size="sm" onClick={() => undo()()}>Undo</Button>}</Show>
      </div>}</Show>
      <Show when={actions.error()}>{(error) => <p role="alert">{error()}</p>}</Show>
      <div aria-live="polite" role={props.state.runNotice() ? "status" : undefined}>{props.state.runNotice()}</div>
      <Show when={props.state.loading()}><p role="status">Loading scheduled jobs…</p></Show>
      <Show when={props.state.error()}>{(error) => <div role="alert">
        <p>{error()}</p><Button variant="secondary" onClick={props.state.refresh}>Try again</Button>
      </div>}</Show>
      <Show when={loaded() && term() && !count(tab())}>{noMatch()}</Show>
      <Show when={loaded() && !term() && !inTab().length}>
        <div class="jobs-panel-empty">
          <Show when={tab() === "active"} fallback={<><h3>No disabled jobs</h3><p>Jobs you switch off are kept here.</p></>}>
            <h3>No active jobs</h3>
            <p>
              {props.state.canCreate() ? `Create one, or ask ${props.agentName} in chat.` : `Ask ${props.agentName} in chat to create one.`}
              {count("disabled") ? " You can also switch a disabled job back on." : ""}
            </p>
            <Show when={count("disabled")}>{(disabled) =>
              <Button size="sm" onClick={() => selectTab("disabled")}>See {disabled()} disabled {disabled() === 1 ? "job" : "jobs"}</Button>
            }</Show>
          </Show>
        </div>
      </Show>
      <Show when={needy().length}>
        <section class="jobs-panel-attention" aria-labelledby={`${panelId}-attention`}>
          <h3 id={`${panelId}-attention`}>
            <Icon name="triangle-alert" aria-hidden="true" />
            {attentionTitle()}
          </h3>
          <For each={needy()}>{(job) => row(job, true)}</For>
        </section>
      </Show>
      <For each={others()}>{(job) => row(job, false)}</For>
    </div>
    <Show when={actions.confirming()}>{(job) => <ConfirmDialog danger title={`Delete “${job().name}”?`}
      description={scheduleDeleteDescription(job(), props.agentName, actions.singleUser())} confirmLabel="Delete job"
      onCancel={actions.closeDelete} onConfirm={actions.confirmDelete} error={actions.deleteError() ?? undefined} />}</Show>
  </>;

  return <div class="jobs-panel" ref={panel}>
    <Show when={formOpen()} fallback={list()}>
      <div class="jobs-panel-list">
        <NewJobForm agentName={props.agentName} state={props.state} onCancel={() => closeForm()} onCreated={closeForm} />
      </div>
    </Show>
  </div>;
}
