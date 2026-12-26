import { useParams } from "@solidjs/router";
import { createEffect, createSignal, Match, onCleanup, onMount, Show, Switch, type Accessor } from "solid-js";
import type { ScheduleRun } from "@mage/shared/types";
import { fetchRunDetail, fetchRunWindow, fetchTeamRunDetail, fetchTeamRunWindow } from "../../api/feed";
import { gatewayKey, type GatewayName } from "../../api/gateway";
import { fetchScheduleRunTrace, stopScheduleRun } from "../../api/schedules";
import type { FullHistoryMessage } from "../../api/types";
import { createBackgroundAgentRuns, OpenConversationLink } from "../../components/chat/background-run";
import { createAgentJobs, formatRunStart, runConversationAccess } from "../../components/chat/agent-jobs";
import { FEED_PAGE_SIZE } from "../../components/chat/feed-window";
import { Button } from "../../components/ui/Button";
import { Notice } from "../../components/ui/Notice";
import { Tooltip } from "../../components/ui/Tooltip";
import { useAgentTarget } from "../../lib/agent-target";
import { decodeRouteParam } from "../../lib/path";
import { isSingleUser, useRequester, type Requester } from "../../lib/requester";
import { OlderConversation, NaturalConversation, type RunConversation } from "./RunConversation";
import { createRunAgent, RunCrumbs, RunFacts, RunLoadError, RunLoading, RunNoticeView, RunShell, RunStatusWord, RunUnavailable, type Crumb, type Fact, type RunScrollPhase } from "./RunParts";
import { createRunConversation, pollWhile, statusOf } from "./run-conversation";
import { hidesConversation, jobRunDuration, jobRunNotice, jobRunStatus, naturalConversationKey, runDuration, scriptFailed } from "./run-status";

/** The page of one job run, read from its run record: `/agents/:agentId/schedules/:jobId/runs/:runId`. */
export function JobRunPage() {
  const routeParams = useParams<{ agentId: string; jobId: string; runId: string }>();
  // Router params keep the raw path segment. Job and run IDs are arbitrary strings.
  const params = {
    get agentId() { return decodeRouteParam(routeParams.agentId); },
    get jobId() { return decodeRouteParam(routeParams.jobId); },
    get runId() { return decodeRouteParam(routeParams.runId); },
  };
  const { target, retry } = useAgentTarget(() => params.agentId);
  const agent = createRunAgent(() => params.agentId);
  const gateway = () => { const current = target(); return current.state === "ready" ? current.gateway : undefined; };
  const requester = useRequester(gateway);
  const known = () => target().state === "ready" && (requester().ready || requester().unknown);
  const [scrollPhase, setScrollPhase] = createSignal<RunScrollPhase | undefined>(undefined, { equals: false });
  const historyHref = () => `/agents/${encodeURIComponent(params.agentId)}/schedules/${encodeURIComponent(params.jobId)}/runs`;
  const stateCrumbs = (jobName?: string): Crumb[] => [
    { label: agent.name(), href: `/chat/${encodeURIComponent(params.agentId)}` },
    { label: "Jobs", href: `/chat/${encodeURIComponent(params.agentId)}`, tip: "Opens the Jobs panel" },
    { label: jobName ?? "Run history", href: historyHref() },
  ];
  const stateHead = (jobName?: string) => <header class="run-head">
    <RunCrumbs items={stateCrumbs(jobName)} />
    <div class="run-title-row"><div class="run-title"><h1>Run</h1></div></div>
  </header>;
  return <RunShell agentId={params.agentId} agent={agent} scrollPhase={scrollPhase}>
    <Switch>
      <Match when={target().state === "missing"}>
        {stateHead()}<RunLoadError agentName={agent.name()} onRetry={retry} />
      </Match>
      <Match when={!known()}>{stateHead()}<RunLoading /></Match>
      <Match when={requester().unknown}>
        {stateHead()}<RunLoadError agentName={agent.name()} onRetry={requester().retry} />
      </Match>
      <Match when={known()}>
        <Show when={gatewayKey(gateway(), params.agentId, params.jobId, params.runId)} keyed>{(_key) =>
          <JobRun agentId={params.agentId} jobId={params.jobId} runId={params.runId} gateway={gateway()} requester={requester}
            agentName={agent.name()} historyHref={historyHref()} stateHead={stateHead} onScrollUpdate={setScrollPhase} />
        }</Show>
      </Match>
    </Switch>
  </RunShell>;
}

function JobRun(props: {
  agentId: string; jobId: string; runId: string; gateway: GatewayName; requester: Accessor<Requester>;
  agentName: string; historyHref: string; stateHead: (jobName?: string) => import("solid-js").JSX.Element; onScrollUpdate: (phase: RunScrollPhase) => void;
}) {
  const jobs = createAgentJobs(() => props.agentId, () => props.gateway, props.requester);
  const job = () => jobs.jobs().find((candidate) => candidate.id === props.jobId);
  const title = () => job()?.name ?? props.jobId;
  const monitoring = () => props.requester().isExtensionEnabled("scheduler") && props.requester().enableCronMonitoring;

  const [phase, setPhase] = createSignal<"loading" | "ready" | "missing" | "error">("loading");
  const [record, setRecord] = createSignal<ScheduleRun>();
  const [messages, setMessages] = createSignal<FullHistoryMessage[]>([]);
  const [natural, setNatural] = createSignal<RunConversation>();
  const [pollError, setPollError] = createSignal<string>();
  const [now, setNow] = createSignal(Date.now());
  const agentRuns = createBackgroundAgentRuns(props.agentId, () => { const run = record(); return run && naturalConversationKey(run); });
  const [stopping, setStopping] = createSignal(false);
  const [stopFailed, setStopFailed] = createSignal(false);
  async function stop() {
    setStopping(true);
    setStopFailed(false);
    try {
      await stopScheduleRun(props.agentId, props.jobId, props.gateway);
      await tick();
    } catch {
      setStopFailed(true);
      setStopping(false);
    }
  }
  let candidate: { key: string; kind: "own" | "team"; conversation: RunConversation } | undefined;
  let stopPolling: (() => void) | undefined;
  let generation = 0;

  const dropCandidate = () => {
    candidate?.conversation.dispose();
    candidate = undefined;
    setNatural(undefined);
  };
  onCleanup(() => {
    generation++;
    stopPolling?.();
    candidate?.conversation.dispose();
  });

  /** Why this requester gets no conversation, when the run has one. */
  const noAccess = (run: ScheduleRun) => {
    if (naturalConversationKey(run) === undefined || runConversationAccess(run, props.requester(), jobs.actions.isAdmin())) return;
    return run.storageOwnerId === null ? "Only admins can read the conversation of a Team job."
      : "Only the owner of this job can read its conversation.";
  };

  const conversationFor = (key: string, kind: "own" | "team"): RunConversation => createRunConversation({
    agentId: props.agentId,
    read: kind === "own"
      ? async (selector, signal) => {
        const window = await fetchRunWindow(props.agentId, key, selector, FEED_PAGE_SIZE, signal);
        // An older gateway ignores `run` and answers with the Main chat.
        if (!window.run) throw new Error("This gateway cannot open runs.");
        return window;
      }
      : (selector, signal) => fetchTeamRunWindow(props.agentId, key, FEED_PAGE_SIZE, signal, selector),
    readDetail: kind === "own"
      ? (id, signal) => fetchRunDetail(props.agentId, key, id, signal)
      : (id, signal) => fetchTeamRunDetail(props.agentId, key, id, signal),
  });

  /** The temporary scheduler session can precede its Natural conversation. */
  async function openNatural(run: ScheduleRun): Promise<"error" | "missing" | undefined> {
    const key = naturalConversationKey(run);
    const kind = key === undefined ? undefined : runConversationAccess(run, props.requester(), jobs.actions.isAdmin());
    if (key === undefined || kind === undefined) { dropCandidate(); return; }
    if (candidate?.key !== key || candidate.kind !== kind) {
      dropCandidate();
      candidate = { key, kind, conversation: conversationFor(key, kind) };
    }
    const mine = candidate;
    const opened = await mine.conversation.open();
    if (candidate !== mine) return;
    if (opened.ok) setNatural(mine.conversation);
    else if (opened.status === 404 && run.sessionId?.startsWith("scheduler:")) setNatural(undefined);
    else return opened.status === 403 || opened.status === 404 ? "missing" : "error";
  }

  async function load() {
    if (!monitoring()) return;
    const mine = ++generation;
    stopPolling?.();
    setPhase("loading");
    setPollError(undefined);
    let trace;
    try {
      trace = await fetchScheduleRunTrace(props.agentId, props.jobId, props.runId, props.gateway);
    } catch (error) {
      if (mine === generation) setPhase([403, 404].includes(statusOf(error) ?? 0) ? "missing" : "error");
      return;
    }
    if (mine !== generation) return;
    setRecord(trace.run);
    setMessages(trace.messages);
    const failed = await openNatural(trace.run);
    if (mine !== generation) return;
    if (failed) return setPhase(failed);
    setPhase("ready");
    if (trace.run.status === "running") stopPolling = pollWhile(tick, () => record()?.status === "running");
  }

  async function tick() {
    props.onScrollUpdate("before");
    const mine = generation;
    try {
      const trace = await fetchScheduleRunTrace(props.agentId, props.jobId, props.runId, props.gateway);
      if (mine !== generation) return;
      const open = natural();
      if (open) await open.poll();
      else if (await openNatural(trace.run)) throw new Error("Could not load messages.");
      if (mine !== generation) return;
      setRecord(trace.run);
      setMessages(trace.messages);
      setPollError(undefined);
      void agentRuns()?.refresh();
    } catch (error) {
      // This view belongs to one run, so the earlier answer is still its own. Polling goes on.
      if (mine === generation) setPollError(error instanceof Error ? error.message : "Failed to load run trace.");
    } finally {
      if (mine === generation) props.onScrollUpdate("after");
    }
  }
  onMount(() => void load());

  createEffect(() => {
    if (record()?.status !== "running") return;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    onCleanup(() => clearInterval(clock));
  });

  return <Switch>
    <Match when={!monitoring()}>
      {props.stateHead(job()?.name)}
      <RunUnavailable historyHref={props.historyHref}>
        This gateway doesn’t keep job runs. {isSingleUser(props.requester()) ? "You" : "The gateway admin"} can turn it on with <code>enableCronMonitoring</code> in the gateway config.
      </RunUnavailable>
    </Match>
    <Match when={phase() === "loading"}>{props.stateHead(job()?.name)}<RunLoading /></Match>
    <Match when={phase() === "missing"}>
      {props.stateHead(job()?.name)}
      <RunUnavailable historyHref={props.historyHref}>It may belong to someone else’s job, or the job was deleted.</RunUnavailable>
    </Match>
    <Match when={phase() === "error"}>
      {props.stateHead(job()?.name)}<RunLoadError agentName={props.agentName} onRetry={() => void load()} />
    </Match>
    <Match when={record()}>{(run) => {
      const status = () => jobRunStatus(run());
      const duration = () => run().status === "running"
        ? runDuration(Date.parse(run().startedAt), undefined, true, now()) : jobRunDuration(run());
      const notice = () => jobRunNotice(run(), props.agentName);
      const facts = (): Fact[] => {
        const current = run();
        const failedScript = scriptFailed(current);
        const rows: Fact[] = [];
        if (current.gateOutput !== undefined || failedScript) {
          rows.push({ id: "script", title: "Check script output", open: current.runKind !== "woke_agent",
            label: current.exitCode === undefined ? undefined : `exit code ${current.exitCode}`,
            body: failedScript ? current.error ?? "" : current.gateOutput ?? "" });
        }
        rows.push({ id: "prompt", title: "Prompt", open: false, label: current.runKind === "woke_agent" ? `sent to ${props.agentName}` : "not sent",
          body: current.prompt || "No agent prompt." });
        return rows;
      };
      const canRunNow = () => {
        const current = job();
        return !!current && jobs.canRun(current) && run().status !== "running";
      };
      // The gateway says when the run can stop: not while its check script runs. The access rule is that of "Run now".
      const canStop = () => {
        const current = job();
        return !!current && jobs.canRun(current) && run().status === "running" && !!current.state?.stoppable;
      };
      const busy = () => {
        const current = job();
        return !!current && (!!jobs.starting[current.id] || jobs.isRunning(current));
      };
      return <>
        <header class="run-head">
          <RunCrumbs items={[
            { label: props.agentName, href: `/chat/${encodeURIComponent(props.agentId)}` },
            { label: "Jobs", href: `/chat/${encodeURIComponent(props.agentId)}`, tip: "Opens the Jobs panel" },
            { label: "Run history", href: props.historyHref },
          ]} />
          <div class="run-title-row">
            <div class="run-title">
              <h1>{title()}</h1>
              <p class="run-meta">
                <RunStatusWord status={status()} />
                <span>{formatRunStart(run().startedAt)}</span>
                <Show when={duration()}>{(text) => <span>{text()}</span>}</Show>
                <Show when={run().runKind === "silent_tick"}><span>Skipped</span></Show>
              </p>
              <OpenConversationLink runs={agentRuns()?.runs()} />
            </div>
            <Show when={canStop()}>
              <div class="run-actions">
                <Button size="sm" icon="square" class="run-stop" disabled={stopping()} onClick={() => void stop()}>
                  {stopping() ? "Stopping…" : "Stop"}
                </Button>
              </div>
            </Show>
            <Show when={canRunNow() ? job() : undefined}>{(current) =>
              <div class="run-actions">
                <Tooltip label={busy() ? `${current().name} is running` : "Run now"} placement="bottom">
                  <span>
                    <Button icon="play" aria-label={`Run ${current().name} now`} aria-busy={!!jobs.starting[current().id]}
                      disabled={busy()} onClick={() => void jobs.runNow(current())}>
                      <span class="run-now-text">Run now</span>
                    </Button>
                  </span>
                </Tooltip>
              </div>
            }</Show>
          </div>
        </header>
        <Show when={jobs.actions.error()}>{(error) => <Notice>{error()}</Notice>}</Show>
        <Show when={stopFailed() && run().status === "running"}><Notice>Couldn’t stop this run. Try again.</Notice></Show>
        <Show when={pollError()}>{(error) => <Notice>{error()}</Notice>}</Show>
        <Show when={notice()}>{(current) => <RunNoticeView notice={current()} />}</Show>
        <RunFacts facts={facts()} />
        <Show when={!hidesConversation(run())}>
          <section class="run-conversation-block">
            <div class="run-conv-label">Conversation</div>
            <Show when={natural()} fallback={<OlderConversation agentId={props.agentId} messages={messages()} running={run().status === "running"} noAccess={noAccess(run())} />}>
              {(conversation) => <NaturalConversation agentId={props.agentId} conversation={conversation()} running={run().status === "running"} startedAt={Date.parse(run().startedAt)} dropPrompt agentRuns={agentRuns()} />}
            </Show>
          </section>
        </Show>
      </>;
    }}</Match>
  </Switch>;
}
