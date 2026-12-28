import { fetchRunWindow, fetchTeamRunWindow } from "../../api/feed";
import { createComputed, createEffect, createMemo, createResource, createSignal, mapArray, onCleanup, type Accessor } from "solid-js";
import { gatewayKey, type GatewayName } from "../../api/gateway";
import { createStore, reconcile } from "solid-js/store";
import type { ScheduleRun } from "@mage/shared/types";
import { createSchedule, fetchScheduleRuns, fetchScheduleRunTrace, fetchSchedules, runScheduleNow, ScheduleAlreadyRunningError, type NewSchedule, type ScheduleJob } from "../../api/schedules";
import { usePrivateItemsVisibility, visibleJobs } from "../../lib/private-items";
import { createScheduleActions } from "../../lib/schedule-actions";
import { isSingleUser, type Requester } from "../../lib/requester";

const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const month = new Intl.DateTimeFormat(undefined, { month: "short" });
const day = new Intl.DateTimeFormat(undefined, { day: "numeric" });
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export function formatNextRun(at: number) {
  const rest = at - Date.now() <= 6 * 86_400_000 ? time.format(at) : `${day.format(at)} ${month.format(at)}`;
  return `${weekday.format(at)} ${rest}`;
}

const longWeekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });

export function formatNextRunSentenceTime(at: number) {
  const date = at - Date.now() <= 6 * 86_400_000 ? longWeekday.format(at) : `${day.format(at)} ${month.format(at)}`;
  return `${date} at ${time.format(at)}`;
}

export function formatRunStart(start: string) {
  const at = Date.parse(start);
  return `${weekday.format(at)} ${day.format(at)} ${month.format(at)}, ${time.format(at)}`;
}

export function formatRunDay(at: number) {
  return `${weekday.format(at)} ${day.format(at)} ${month.format(at)}`;
}

export const runStatuses = { ok: "Done", error: "Failed", interrupted: "Interrupted", running: "Running" };

export function canRunJob(job: Pick<ScheduleJob, "ownerUserId">, requester: Pick<Requester, "ready" | "unknown" | "multiUser" | "user">) {
  return isSingleUser(requester) || !job.ownerUserId || job.ownerUserId === requester.user?.id;
}

export function runNowError(jobName: string, error: unknown) {
  if (error instanceof ScheduleAlreadyRunningError) return `${jobName} is already running.`;
  return error instanceof Error ? error.message : "Failed to start the job.";
}

type JobRuns = { key: string; latest: ScheduleRun[]; lastFinished?: ScheduleRun };

/** A job that the scheduler paused until an account is reconnected. */
export const isPaused = (job: ScheduleJob) => job.enabled === false && !!job.pausedReason;

/** Disabled holds only the jobs that somebody switched off. A paused job stays in Active. */
export const jobTab = (job: ScheduleJob): "active" | "disabled" => job.enabled !== false || job.pausedReason ? "active" : "disabled";

export function failureReason(error: string | undefined) {
  const line = firstLine(error);
  if (!line) return "The last run failed.";
  const limit = /(?:job timed out after|script exceeded the) (\d+)ms/i.exec(line);
  if (limit) {
    const ms = Number(limit[1]);
    const [amount, unit] = ms < 60_000 ? [Math.round(ms / 1000), "second"] : [Math.round(ms / 60_000), "minute"];
    return `Stopped after ${amount} ${unit}${amount === 1 ? "" : "s"}, the time limit for this job.`;
  }
  return line.charAt(0).toUpperCase() + line.slice(1);
}

export type Attention = { job: ScheduleJob } & ({ kind: "paused" } | { kind: "failed"; at?: number; reason: string; runId?: string });

export type RunLine = {
  /** Absent for a quiet success, which leaves no stored run. */
  run?: ScheduleRun;
  startedAt: number;
  text: string;
  title?: string;
  /** `now` is a job that works again. `past` is a failure that no longer stands. */
  tone: "running" | "ok" | "now" | "error" | "past" | "interrupted";
};

const RUN_LINES = 5;

function firstLine(text: string | undefined) {
  return text?.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
}

function isDurableRun(run: ScheduleRun) {
  return run.pinnedSession !== true && run.sessionId?.startsWith("job:");
}

async function readLegacyOutcome(agent: string, jobId: string, run: ScheduleRun, gateway: GatewayName) {
  const { messages } = await fetchScheduleRunTrace(agent, jobId, run.id, gateway);
  for (const message of [...messages].reverse()) {
    if (message.role !== "assistant" || !message.content.some((block) => block.type === "text" && block.text.trim())) continue;
    const final = message.content.findLast((block) => block.type === "text");
    if (final?.type === "text") return firstLine(final.text);
  }
}

/**
 * The feed route that reads the conversation of a run: the caller's own, or the Team route.
 * It selects the route only. The gateway of the run makes the access decision on each request.
 */
export function runConversationAccess(run: ScheduleRun, requester: Requester, isAdmin: boolean): "own" | "team" | undefined {
  if (!requester.ready || requester.unknown) return;
  if (isSingleUser(requester) || (typeof run.storageOwnerId === "string" && run.storageOwnerId === requester.user?.id)) return "own";
  if (requester.multiUser && run.storageOwnerId === null && !!requester.user && requester.isStaff && isAdmin) return "team";
}

async function readOutcome(agent: string, jobId: string, run: ScheduleRun, requester: Requester, isAdmin: boolean) {
  if (!run.sessionId) return;
  if (!isDurableRun(run)) return readLegacyOutcome(agent, jobId, run, requester.gateway);
  const access = runConversationAccess(run, requester, isAdmin);
  if (!access) return;

  const signal = AbortSignal.timeout(15_000);
  let feed;
  if (access === "own") {
    const window = await fetchRunWindow(agent, run.sessionId, {}, 50, signal);
    // An older gateway ignores `run` and answers with the Main chat.
    if (!window.run) return;
    feed = window;
  } else feed = await fetchTeamRunWindow(agent, run.sessionId, 50, signal);
  for (const item of [...feed.items].reverse()) {
    if (item.role === "assistant" && (item.text.trim() || item.reply?.trim())) {
      return firstLine(item.reply ?? item.text);
    }
  }
}

export function createAgentJobs(agentId: Accessor<string | undefined>, gateway: Accessor<GatewayName>, requester: Accessor<Requester>, open: Accessor<boolean> = () => false) {
  const { showPrivateItems } = usePrivateItemsVisibility();
  const target = createMemo(() => {
    const id = agentId();
    const current = requester();
    if (!id || !current.ready || current.unknown) return false as const;
    const viewer = JSON.stringify([current.multiUser, current.user?.id, current.user?.role, current.isStaff, current.isSuperadmin]);
    const host = gateway();
    return { key: gatewayKey(host, id, viewer), agentId: id, gateway: host };
  }, false, { equals: (before, after) => before === false || after === false ? before === after : before.key === after.key });
  const identity = () => {
    const scope = target();
    return scope && scope.key;
  };
  const [loaded, { refetch: refetchList }] = createResource(target, async ({ key, agentId, gateway }, { value }): Promise<{
    key: string; jobs: ScheduleJob[]; error?: string;
  }> => {
    try {
      return { key, jobs: await fetchSchedules(agentId, gateway) };
    } catch (cause) {
      return { key, jobs: value?.key === key ? value.jobs : [], error: cause instanceof Error ? cause.message : "Failed to load scheduled jobs." };
    }
  });
  const current = () => loaded.latest?.key === identity() ? loaded.latest : undefined;
  let latestListRefresh: Promise<unknown>;
  async function refreshList() {
    const key = identity();
    if (!key) return;
    let response: Promise<unknown> = Promise.resolve(refetchList(false));
    latestListRefresh = response;
    // Solid discards superseded resource responses. Wait for the read that supplies the visible list.
    while (true) {
      await response;
      if (identity() !== key || response === latestListRefresh) return;
      response = latestListRefresh;
    }
  }
  const [rows, setRows] = createStore<ScheduleJob[]>([]);
  createComputed(() => setRows(reconcile(current()?.jobs ?? [])));
  const actions = createScheduleActions(identity, () => ({ agentId: agentId()!, gateway: gateway() }), requester, refreshList);
  const jobs = createMemo(() => visibleJobs(current() ? rows : [], requester().user?.id,
    !requester().isSuperadmin || showPrivateItems()));
  const seenEvents = new Set<string>();
  const [jobEvents, setJobEvent] = createStore<Record<string, string>>({});
  createComputed(() => {
    void identity();
    seenEvents.clear();
    setJobEvent(reconcile({}));
  });
  const noteJobEvent = (run: string) => {
    if (!identity() || seenEvents.has(run)) return;
    seenEvents.add(run);
    const job = jobs().find((candidate) => run.startsWith(`job:${candidate.id}:`));
    if (job) setJobEvent(job.id, run);
    // A feed event can arrive while a list read is in flight. Start a fresh read.
    void refreshList();
  };
  const monitoring = () => requester().enableCronMonitoring;
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set<string>());
  const toggleRuns = (jobId: string, show = !expanded().has(jobId)) => setExpanded((current) => {
    const next = new Set(current);
    if (show) next.add(jobId);
    else next.delete(jobId);
    return next;
  });
  const closeRuns = () => setExpanded(new Set<string>());
  // Effects, not memos, read `open`: the panel host that answers it does not exist yet at creation.
  createEffect(() => {
    void identity();
    void open();
    closeRuns();
  });
  const histories = createMemo(mapArray(() => monitoring() ? jobs() : [], (job) => {
    const running = createMemo(() => job.state?.runningForMs !== undefined);
    const [result, { refetch: refreshRuns }] = createResource(
      () => {
        const scope = target();
        if (!scope) return false as const;
        return { ...scope, jobId: job.id, lastRunAt: job.state?.lastRunAtMs, running: running(), event: jobEvents[job.id] };
      },
      async ({ key, agentId, gateway, jobId }, { value }): Promise<JobRuns | undefined> => {
        try {
          const runs = await fetchScheduleRuns(agentId, jobId, gateway);
          runs.sort((a, b) => Number(b.status === "running") - Number(a.status === "running")
            || Date.parse(b.startedAt) - Date.parse(a.startedAt));
          return { key, latest: runs.slice(0, RUN_LINES + 1), lastFinished: runs.find((run) => run.status !== "running") };
        } catch {
          return value?.key === key ? value : undefined;
        }
      },
    );
    const read = () => {
      // The first history read for a new job must not suspend the panel as focus moves to its name.
      if (result.state === "unresolved" || result.state === "pending") return;
      return result.latest?.key === identity() ? result.latest : undefined;
    };
    const [outcomes, setOutcome] = createStore<Record<string, string>>({});
    const attempted = new Set<string>();
    let generation = 0;
    createComputed(() => {
      void identity();
      generation++;
      attempted.clear();
      setOutcome(reconcile({}));
    });
    onCleanup(() => { generation++; });
    createEffect(() => {
      const agent = agentId();
      const viewer = requester();
      const isAdmin = actions.isAdmin();
      const mine = generation;
      if (agent === undefined || !open() || !expanded().has(job.id)) return;
      for (const run of read()?.latest ?? []) {
        if (run.status !== "ok" || !run.finishedAt || run.runKind !== "woke_agent" || !run.sessionId || attempted.has(run.id)) continue;
        attempted.add(run.id);
        void readOutcome(agent, job.id, run, viewer, isAdmin).then((text) => {
          if (text && generation === mine) setOutcome(run.id, text);
        }).catch(() => undefined);
      }
    });
    return {
      id: job.id,
      read,
      outcome: (runId: string) => outcomes[runId],
      // A running run changes. An older linked gateway sends no result, so only the history shows a new one.
      refreshIfStale: () => {
        const stale = read()?.latest[0]?.status === "running"
          || (job.state?.lastRunAtMs === undefined && job.state?.lastStatus === undefined);
        if (!result.loading && stale) void refreshRuns();
      },
    };
  }));
  const refresh = () => { if (!loaded.loading) void refreshList(); };
  const historyByJob = createMemo(() => new Map(histories().map((entry) => [entry.id, entry])));
  const history = (id: string) => historyByJob().get(id)?.read();
  const runs = (id: string) => history(id)?.latest;
  // The last result of a job. The stored run is the fallback for an older linked gateway, which sends neither field.
  const needsAttention = (job: ScheduleJob) => {
    if (isPaused(job)) return true;
    if (job.enabled === false) return false;
    if (job.state?.lastStatus) return job.state.lastStatus === "error";
    return job.state?.lastRunAtMs === undefined && history(job.id)?.lastFinished?.status === "error";
  };
  const needs = createMemo(() => jobs().filter(needsAttention).map((job): Attention => {
    if (isPaused(job)) return { job, kind: "paused" };
    const stored = history(job.id)?.lastFinished;
    const at = job.state?.lastRunAtMs;
    // A run that started before the last result is an older run, not the failed one.
    const failed = stored?.status === "error" && (at === undefined || Date.parse(stored.startedAt) >= at - 1_000) ? stored : undefined;
    return { job, kind: "failed", at: at ?? (failed && Date.parse(failed.startedAt)),
      reason: failureReason(job.state?.lastError ?? failed?.error), runId: failed?.id };
  }));
  const refreshAll = () => {
    refresh();
    for (const entry of histories()) entry.refreshIfStale();
  };
  const [pollEvery, setPollEvery] = createSignal<number>();
  createEffect(() => {
    const busy = open() || jobs().some((job) => job.state?.runningForMs !== undefined)
      || histories().some((entry) => entry.read()?.latest[0]?.status === "running");
    // With the panel closed, a slow read lets the dot clear without a click.
    setPollEvery(!identity() ? undefined : busy ? 2_000 : needs().length ? 30_000 : undefined);
  });
  createEffect(() => {
    const every = pollEvery();
    if (!every) return;
    const poll = setInterval(refreshAll, every);
    onCleanup(() => clearInterval(poll));
  });
  window.addEventListener("focus", refreshAll);
  onCleanup(() => window.removeEventListener("focus", refreshAll));

  function runLines(job: ScheduleJob): RunLine[] {
    const stored = history(job.id);
    if (!stored) return [];
    const state = job.state;
    const last = stored.lastFinished;
    const quiet = state?.lastStatus === "ok" && state.lastRunAtMs !== undefined
      && (!last || state.lastRunAtMs > Date.parse(last.startedAt)) ? state.lastRunAtMs : undefined;
    // A reconnect removes the old result: the last run has a time and no status.
    const resumed = state?.lastRunAtMs !== undefined && state.lastStatus === undefined;
    const lines = stored.latest.map((run, index): RunLine => {
      const startedAt = Date.parse(run.startedAt);
      if (run.status === "running") return { run, startedAt, text: "Running", tone: "running" };
      if (run.status === "error") {
        const reason = failureReason(run.error);
        const stands = run === last && quiet === undefined && !resumed;
        return { run, startedAt, title: run.error, tone: stands ? "error" : "past",
          text: /fail/i.test(reason) ? reason : `Failed: ${reason}` };
      }
      if (run.status === "interrupted") return { run, startedAt, title: run.error, tone: "interrupted", text: firstLine(run.error) ?? "Interrupted" };
      const reply = outcomeOf(job.id, run.id);
      const recovered = !reply && stored.latest.slice(index + 1).find((older) => older.status !== "running")?.status === "error";
      return { run, startedAt, title: reply, tone: recovered ? "now" : "ok", text: reply ?? (recovered ? "Working again" : "Done") };
    });
    if (quiet !== undefined) {
      const recovered = last?.status === "error";
      lines.splice(lines[0]?.tone === "running" ? 1 : 0, 0, { startedAt: quiet, tone: recovered ? "now" : "ok",
        text: recovered ? "Working again" : "Done, nothing to report", title: "Quiet runs are not saved in the run history" });
    }
    return lines.slice(0, RUN_LINES);
  }
  const [starting, setStarting] = createStore<Record<string, boolean>>({});
  const [runNotice, setRunNotice] = createSignal<string>();
  const [creating, setCreating] = createSignal(false);
  const [dirty, setDirty] = createSignal(false);
  // Jobs whose recovery the panel announces. They survive a closed panel, for example during a reconnect.
  const awaited = { paused: new Map<string, string>(), rerun: new Map<string, number | undefined>() };
  let actionGeneration = 0;
  createComputed(() => {
    void identity();
    actionGeneration++;
    setStarting(reconcile({}));
    setRunNotice(undefined);
    setCreating(false);
    setDirty(false);
    awaited.paused.clear();
    awaited.rerun.clear();
  });
  onCleanup(() => { actionGeneration++; });
  const canCreate = () => !!target();
  const canRun = (job: ScheduleJob) => canCreate() && canRunJob(job, requester());
  const isRunning = (job: ScheduleJob) => job.state?.runningForMs !== undefined || runs(job.id)?.[0]?.status === "running";
  async function runNow(job: ScheduleJob) {
    const scope = target();
    if (!scope || !canRun(job) || starting[job.id] || isRunning(job)) return;
    const generation = actionGeneration;
    const live = () => generation === actionGeneration && identity() === scope.key;
    setStarting(job.id, true);
    actions.setError(null);
    setRunNotice(undefined);
    try {
      await runScheduleNow(scope.agentId, job.id, scope.gateway);
      if (live() && !monitoring()) setRunNotice(`Started ${job.name}.`);
      if (live()) await refreshList();
      return live();
    } catch (error) {
      if (!live()) return;
      const conflict = error instanceof ScheduleAlreadyRunningError;
      actions.setError(runNowError(job.name, error));
      if (conflict || (error instanceof Error && "status" in error && error.status === 403)) await refreshList();
    } finally {
      if (live()) setStarting(job.id, false);
    }
  }
  async function create(input: NewSchedule): Promise<{ job: ScheduleJob } | { error: string } | undefined> {
    const scope = target();
    if (!scope || creating()) return;
    const generation = actionGeneration;
    const live = () => generation === actionGeneration && identity() === scope.key;
    setCreating(true);
    actions.setError(null);
    try {
      let result: { job: ScheduleJob } | { error: string };
      try {
        result = { job: await createSchedule(scope.agentId, input, scope.gateway) };
      } catch (error) {
        result = { error: error instanceof Error ? error.message : "Failed to create scheduled job." };
      }
      if (!live()) return;
      await refreshList();
      if (live()) return result;
    } finally {
      if (live()) setCreating(false);
    }
  }
  const outcomeOf = (jobId: string, runId: string) => historyByJob().get(jobId)?.outcome(runId);
  const attention = () => {
    const [first, ...rest] = needs();
    if (!first) return;
    if (rest.length) return `${rest.length + 1} jobs need attention`;
    return first.kind === "paused" ? `${first.job.name}: reconnect ${first.job.pausedReason!.integration}` : `${first.job.name} failed`;
  };
  const nextHint = () => {
    let next: { name: string; at: number } | undefined;
    for (const job of jobs()) {
      const at = job.state?.nextRunAtMs;
      if (job.enabled !== false && at !== undefined && (!next || at < next.at)) next = { name: job.name, at };
    }
    if (next) return `Next: ${next.name}, ${formatNextRun(next.at)}`;
  };
  return { jobs, runs, runLines, needs, awaited, expanded, toggleRuns, closeRuns, monitoring, agentId, gateway, actions, attention, nextHint, refresh, noteJobEvent,
    canCreate, canRun, isRunning, runNow, starting, runNotice, create, creating, identity, dirty, setDirty,
    isSuperadmin: () => requester().isSuperadmin,
    loading: () => !!agentId() && (!identity() || (loaded.loading && !current())), error: () => current()?.error };
}
