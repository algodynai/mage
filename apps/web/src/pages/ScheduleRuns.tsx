import { useParams } from "@solidjs/router";
import { createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { runScheduleNow, type ScheduleJob } from "../api/schedules";
import { decodeRouteParam } from "../lib/path";
import { createCachedRead } from "../lib/cached-read";
import { agentsQuery, scheduleRunsQuery, schedulesQuery } from "../lib/page-reads";
import { useAgentTarget } from "../lib/agent-target";
import { PageVisit } from "../lib/page-visit";
import { describeSchedule, elapsedTime } from "../lib/schedule-format";

import { canRunJob, formatNextRunSentenceTime, formatRunStart, runNowError } from "../components/chat/agent-jobs";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { Tooltip } from "../components/ui/Tooltip";
import { Button } from "../components/ui/Button";
import { useRequester, type Requester } from "../lib/requester";
import { RunHistoryHeader, RunHistoryRow, RunHistoryToolbar } from "./RunHistoryParts";


export function ScheduleRuns() {
  const routeParams = useParams<{ agentId: string; jobId: string }>();
  // Router params keep the raw path segment. A job ID is an arbitrary string.
  const params = {
    get agentId() { return decodeRouteParam(routeParams.agentId); },
    get jobId() { return decodeRouteParam(routeParams.jobId); },
  };
  const { target, retry } = useAgentTarget(() => params.agentId);
  const gateway = () => { const current = target(); return current.state === "ready" ? current.gateway : undefined; };
  const jobs = createCachedRead(() => target().state === "ready" && schedulesQuery(params.agentId, gateway()));
  const job = () => jobs.data()?.find((job) => job.id === params.jobId);
  const title = () => job()?.name ?? (jobs.loading() ? "" : params.jobId);
  const schedule = () => {
    const current = job();
    if (!current) return;
    const tz = current.schedule.tz;
    return describeSchedule(current.schedule)
      + (tz && tz !== Intl.DateTimeFormat().resolvedOptions().timeZone ? ` (${tz})` : "")
      + (current.payload.script ? " · runs a check script first" : "");
  };
  const requester = useRequester(gateway);
  const ready = () => target().state === "ready";
  const agents = createCachedRead(agentsQuery);
  const agent = () => agents.data()?.find((item) => item.id === params.agentId);
  const agentName = () => agent()?.name ?? params.agentId;
  const chatHref = () => `/chat/${encodeURIComponent(params.agentId)}`;
  const jobsHref = () => `${chatHref()}?panel=jobs`;
  const header = (actions?: JSX.Element) => <RunHistoryHeader
    agentName={agentName()} agentHref={chatHref()} sectionLabel="Jobs" sectionHref={jobsHref()}
    title={title()} lead={schedule()} actions={actions}
  />;

  return (
    <main class="schedule-runs-page">
      <div class="schedule-runs">
        <RunHistoryToolbar agentId={params.agentId} agentName={agentName()} agent={agent()} backHref={jobsHref()} backLabel="Back to jobs" />
        <Show when={!ready() || (gateway() !== undefined && !requester().ready) || requester().unknown}>{header()}</Show>
        <Show when={target().state === "missing"}>
          <Notice icon="circle-alert" actionIcon={false} onAction={() => { retry(); void agents.refetch(); }}>
            This agent is unavailable. Check that its gateway is online.
          </Notice>
        </Show>
        <Show when={target().state === "loading"}><Skeleton rows={4} barsPerRow={3} label="Loading run history" /></Show>
        <PageVisit
          gateway={gateway}
          requester={requester}
          identity={() => [params.agentId, params.jobId]}
          resolved={ready}
          pending="Loading run history…"
          failure="Could not read what the gateway of this agent offers."
        >
          {(visit) => {
            const scheduler = () => visit.requester().isExtensionEnabled("scheduler");
            return <Show when={scheduler() && visit.requester().enableCronMonitoring} fallback={<>
              {header()}
              <Show when={scheduler()} fallback={<EmptyState icon="history" title="Run history is unavailable." />}>
                <EmptyState icon="history" title="Run history is off">
                  This gateway doesn’t keep job runs. {visit.requester().multiUser ? "The gateway admin" : "You"} can turn it on with <code>enableCronMonitoring</code> in the gateway config.
                </EmptyState>
              </Show>
            </>}>
              <RunHistory agentId={params.agentId} jobId={params.jobId} gateway={visit.gateway} jobTitle={title()} header={header} job={job()} requester={visit.requester()} />
            </Show>;
          }}
        </PageVisit>
      </div>
    </main>
  );
}

const failureText = (cause: unknown) => cause instanceof Error ? cause.message : "Failed to load run history.";

function RunHistory(props: {
  agentId: string;
  jobId: string;
  gateway?: string;
  jobTitle: string;
  job?: ScheduleJob;
  requester: Requester;
  header: (actions?: JSX.Element) => JSX.Element;
}) {
  let active = true;
  const result = createCachedRead(() => scheduleRunsQuery(props.agentId, props.jobId, props.gateway));
  const poll = setInterval(() => { if (!result.loading()) void result.refetch(); }, 2_000);
  onCleanup(() => { active = false; clearInterval(poll); });
  const latest = result.data;
  const now = createMemo(() => { latest(); return Date.now(); });
  const runs = createMemo(() => [...(latest() ?? [])].sort((a, b) =>
    Number(b.status === "running") - Number(a.status === "running") || Date.parse(b.startedAt) - Date.parse(a.startedAt)
  ));

  const [starting, setStarting] = createSignal(false);
  const [startError, setStartError] = createSignal<string>();
  const canRun = () => !!props.job && canRunJob(props.job, props.requester);
  const running = () => starting() || runs()[0]?.status === "running";
  const loading = () => result.loading() && !latest();
  const nextRun = () => props.job?.enabled ? props.job.state?.nextRunAtMs : undefined;
  const emptyBody = () => {
    const next = nextRun();
    return [
      next === undefined ? "" : `${props.jobTitle} runs next on ${formatNextRunSentenceTime(next)}.`,
      canRun() ? "Use Run now to try it first." : "",
    ].filter(Boolean).join(" ");
  };

  async function runNow() {
    const job = props.job;
    if (!job || !canRun() || loading() || running()) return;
    setStarting(true);
    setStartError(undefined);
    try {
      await runScheduleNow(props.agentId, job.id, props.gateway);
    } catch (error) {
      if (active) setStartError(runNowError(job.name, error));
    } finally {
      if (active) {
        await result.refetch();
        if (active) setStarting(false);
      }
    }
  }

  return (
    <>
      {props.header(<Show when={canRun()}>
        <div class="schedule-runs-action">
          <Tooltip label={running() ? `${props.jobTitle} is running` : "Run now"}>
            <span class="schedule-runs-action-trigger" tabindex={loading() || running() ? 0 : undefined}>
              <Button icon="play" aria-label="Run now" disabled={loading() || running()} onClick={() => void runNow()}>
                <span>Run now</span>
              </Button>
            </span>
          </Tooltip>
        </div>
      </Show>)}
      <Show when={startError()}>{(error) => <Notice icon="circle-alert">{error()}</Notice>}</Show>
      <Show when={loading() && !result.error()}><Skeleton rows={4} barsPerRow={3} label="Loading run history" /></Show>
      <Show when={result.error()}>{(cause) =>
        <Notice icon="circle-alert" actionIcon={false} actionLabel="Try again" onAction={() => { if (!result.loading()) void result.refetch(); }}>
          {runs().length ? "Couldn’t refresh the runs. These may be out of date." : failureText(cause())}
        </Notice>
      }</Show>
      <Show when={latest() && !result.error() && runs().length === 0}><EmptyState icon="history" title="No runs yet">{emptyBody()}</EmptyState></Show>
      <Show when={runs().length}>
        <div class="schedule-run-list" role="list">
          <div class="schedule-run-columns" aria-hidden="true"><span>Started</span><span>Result</span><span>Time</span></div>
          <For each={runs()}>{(run) => (
            <RunHistoryRow
              started={formatRunStart(run.startedAt)}
              dateTime={run.startedAt}
              status={run.status}
              name={props.jobTitle}
              text={run.status === "error" ? run.error?.split(/\r?\n/).find((line) => line.trim())
                : run.status === "ok" && run.runKind === "silent_tick" ? "Skipped: nothing new" : undefined}
              duration={elapsedTime((run.finishedAt ? Date.parse(run.finishedAt) : now()) - Date.parse(run.startedAt))}
              href={`/agents/${encodeURIComponent(props.agentId)}/schedules/${encodeURIComponent(props.jobId)}/runs/${encodeURIComponent(run.id)}`}
            />
          )}</For>
        </div>
        <p class="schedule-run-count">All {runs().length} {runs().length === 1 ? "run" : "runs"}.</p>
      </Show>
    </>
  );
}
