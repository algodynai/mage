import { useNavigate } from "@solidjs/router";
import { createEffect, createResource, createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import type { WebhookCall } from "@mage/shared/types";
import { fetchRunDetail, fetchRunWindow, fetchTeamRunDetail, fetchTeamRunWindow, type RunFeedWindow } from "../../api/feed";
import { fetchScheduleRuns } from "../../api/schedules";
import { fetchWebhookCalls } from "../../api/webhooks";
import { createBackgroundAgentRuns, OpenConversationLink } from "../../components/chat/background-run";
import { FEED_PAGE_SIZE } from "../../components/chat/feed-window";
import { Notice } from "../../components/ui/Notice";
import { formatRunStart } from "../../components/chat/agent-jobs";
import { useAgentTarget } from "../../lib/agent-target";
import { useRequester } from "../../lib/requester";
import { elapsedTime } from "../../lib/schedule-format";
import { webhookNameFromRunKey, webhookRunsPath } from "../../lib/webhook-runs";
import { firstUserMessage, NaturalConversation } from "./RunConversation";
import { createRunAgent, RunCrumbs, RunFacts, RunLoadError, RunLoading, RunNoticeView, RunShell, RunStatusWord, RunUnavailable, type Crumb, type RunScrollPhase } from "./RunParts";
import { createRunConversation, pollWhile, statusOf } from "./run-conversation";
import { feedRunNotice, feedRunStatus, jobIdOfConversationKey, naturalConversationKey, runDuration } from "./run-status";

/**
 * The page of a run that is read from the chat feed: `/chat/:agentId?run=<key>`.
 * A webhook run has no run record, so the feed is its only source. The link of a job event only knows
 * the key of the conversation: the page looks up the run record of that job, and moves to the page of
 * that record. Without one, it draws what the feed knows.
 */
export function FeedRunPage(props: { agentId: string; run: string }) {
  const agent = createRunAgent(() => props.agentId);
  const [scrollPhase, setScrollPhase] = createSignal<RunScrollPhase | undefined>(undefined, { equals: false });
  const jobId = () => jobIdOfConversationKey(props.run);
  const [fallback, setFallback] = createSignal(jobId() === undefined);
  return <RunShell agentId={props.agentId} agent={agent} scrollPhase={scrollPhase}>
    <Show when={fallback()} fallback={
      <JobEventLookup agentId={props.agentId} run={props.run} jobId={jobId()!} agentName={agent.name()} onFallback={() => setFallback(true)} />
    }>
      <FeedRun agentId={props.agentId} run={props.run} job={jobId() !== undefined} agentName={agent.name()}
        onScrollUpdate={setScrollPhase} />
    </Show>
  </RunShell>;
}

function JobEventLookup(props: { agentId: string; run: string; jobId: string; agentName: string; onFallback: () => void }) {
  const navigate = useNavigate();
  const { target } = useAgentTarget(() => props.agentId);
  const gateway = () => { const current = target(); return current.state === "ready" ? current.gateway : undefined; };
  const requester = useRequester(gateway);
  let started = false;
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  createEffect(() => {
    const current = target();
    // Whatever goes wrong, the page still draws what the feed knows.
    if (current.state === "missing") return props.onFallback();
    if (current.state !== "ready" || started) return;
    const who = requester();
    if (who.gateway !== undefined && !who.ready) return;
    started = true;
    if (who.unknown || !who.isExtensionEnabled("scheduler") || !who.enableCronMonitoring) return props.onFallback();
    void fetchScheduleRuns(props.agentId, props.jobId, current.gateway).then((runs) => {
      if (lifetime.signal.aborted) return;
      const match = runs.find((candidate) => naturalConversationKey(candidate) === props.run);
      if (!match) return props.onFallback();
      navigate(`/agents/${encodeURIComponent(props.agentId)}/schedules/${encodeURIComponent(props.jobId)}/runs/${encodeURIComponent(match.id)}`, { replace: true });
    }, () => { if (!lifetime.signal.aborted) props.onFallback(); });
  });
  return <>
    <header class="run-head">
      <RunCrumbs items={crumbs(props.agentId, props.agentName, true, props.run)} />
      <div class="run-title-row"><div class="run-title"><h1>Run</h1></div></div>
    </header>
    <RunLoading />
  </>;
}

const crumbs = (agentId: string, agentName: string, job: boolean, runKey: string): Crumb[] => {
  const items: Crumb[] = [
    { label: agentName, href: `/chat/${encodeURIComponent(agentId)}` },
    job ? { label: "Jobs", href: `/chat/${encodeURIComponent(agentId)}`, tip: "Opens the Jobs panel" }
      : { label: "Webhooks", href: `/chat/${encodeURIComponent(agentId)}`, tip: "Opens the Webhooks panel" },
  ];
  if (!job) {
    const name = webhookNameFromRunKey(runKey);
    if (name !== undefined) items.push({ label: "Run history", href: webhookRunsPath(agentId, name) });
  }
  return items;
};

function FeedRun(props: { agentId: string; run: string; job: boolean; agentName: string; onScrollUpdate: (phase: RunScrollPhase) => void }) {
  const { target } = useAgentTarget(() => props.agentId);
  const [phase, setPhase] = createSignal<"loading" | "ready" | "missing" | "error">("loading");
  const [meta, setMeta] = createSignal<RunFeedWindow["run"]>();
  const [pollError, setPollError] = createSignal<string>();
  const [now, setNow] = createSignal(Date.now());
  const [calls] = createResource(
    () => {
      const name = props.job ? undefined : webhookNameFromRunKey(props.run);
      const current = target();
      if (name === undefined || current.state !== "ready" || meta()?.status === undefined) return false;
      return { agentId: props.agentId, name, gateway: current.gateway };
    },
    ({ agentId, name, gateway }) => fetchWebhookCalls(agentId, name, gateway).catch(() => [] as WebhookCall[]),
  );
  const webhookHistoryHref = () => {
    const name = props.job ? undefined : webhookNameFromRunKey(props.run);
    return name === undefined ? undefined : webhookRunsPath(props.agentId, name);
  };
  const callDuration = () => {
    const list = calls();
    const match = Array.isArray(list) ? list.find((candidate) => candidate.run === props.run) : undefined;
    if (!match?.finishedAt) return undefined;
    return elapsedTime(Date.parse(match.finishedAt) - Date.parse(match.at));
  };
  /** A team job or webhook run is not an own run of anybody. Its conversation is in the team runs of the agent. */
  let team = false;
  const conversation = createRunConversation<RunFeedWindow>({
    agentId: props.agentId,
    read: async (selector, signal) => {
      const readTeam = () => fetchTeamRunWindow(props.agentId, props.run, FEED_PAGE_SIZE, signal, selector) as Promise<RunFeedWindow>;
      let window: RunFeedWindow;
      try {
        window = team ? await readTeam() : await fetchRunWindow(props.agentId, props.run, selector, FEED_PAGE_SIZE, signal);
      } catch (error) {
        if (team || ![403, 404].includes(statusOf(error) ?? 0)) throw error;
        try {
          window = await readTeam();
        } catch {
          // The answer about the own run is the one to show.
          throw error;
        }
        team = true;
      }
      // An older gateway ignores `run` and answers with the Main chat.
      if (!window.run) throw new Error("This gateway cannot open runs.");
      return window;
    },
    readDetail: (id, signal) => (team ? fetchTeamRunDetail : fetchRunDetail)(props.agentId, props.run, id, signal),
    onWindow: (window) => setMeta(window.run),
  });
  const agentRuns = createBackgroundAgentRuns(props.agentId, () => meta() && props.run);
  let stopPolling: (() => void) | undefined;
  let alive = true;
  onCleanup(() => {
    alive = false;
    stopPolling?.();
    conversation.dispose();
  });
  const running = () => meta() !== undefined && meta()!.status === undefined;

  async function tick() {
    props.onScrollUpdate("before");
    try {
      await conversation.poll();
      void agentRuns()?.refresh();
      if (alive) setPollError(undefined);
    } catch (error) {
      if (alive) setPollError(error instanceof Error ? error.message : "Could not load messages.");
    } finally {
      if (alive) props.onScrollUpdate("after");
    }
  }
  async function load() {
    stopPolling?.();
    setPhase("loading");
    const opened = await conversation.open();
    if (!alive) return;
    if (!opened.ok) return setPhase(opened.status === 403 || opened.status === 404 ? "missing" : "error");
    setPhase("ready");
    if (running()) stopPolling = pollWhile(tick, running);
  }
  onMount(() => void load());

  createEffect(() => {
    if (!running()) return;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    onCleanup(() => clearInterval(clock));
  });

  const head = () => <header class="run-head">
    <RunCrumbs items={crumbs(props.agentId, props.agentName, props.job, props.run)} />
    <div class="run-title-row"><div class="run-title"><h1>Run</h1></div></div>
  </header>;
  return <Switch>
    <Match when={phase() === "loading"}>{head()}<RunLoading /></Match>
    <Match when={phase() === "missing"}>
      {head()}
      <RunUnavailable historyHref={props.job ? undefined : webhookHistoryHref()}>
        {props.job ? "It may belong to someone else’s job, or the job was deleted." : "It may belong to someone else’s webhook, or the webhook was deleted."}
      </RunUnavailable>
    </Match>
    <Match when={phase() === "error"}>{head()}<RunLoadError agentName={props.agentName} onRetry={() => void load()} /></Match>
    <Match when={meta()}>{(run) => {
      const status = () => feedRunStatus(run().status);
      const notice = () => feedRunNotice(status());
      const prompt = () => props.job ? undefined : firstUserMessage(conversation.feed);
      const duration = () => status() === "running"
        ? runDuration(run().startedAt, undefined, true, now())
        : callDuration();
      return <>
        <header class="run-head">
          <RunCrumbs items={crumbs(props.agentId, props.agentName, props.job, props.run)} />
          <div class="run-title-row">
            <div class="run-title">
              <h1>{run().name}</h1>
              <p class="run-meta">
                <RunStatusWord status={status()} />
                <span>{formatRunStart(new Date(run().startedAt).toISOString())}</span>
                <Show when={duration()}>{(text) => <span>{text()}</span>}</Show>
              </p>
              <OpenConversationLink runs={agentRuns()?.runs()} />
            </div>
          </div>
        </header>
        <Show when={pollError()}>{(error) => <Notice>{error()}</Notice>}</Show>
        <Show when={notice()}>{(current) => <RunNoticeView notice={current()} />}</Show>
        <Show when={prompt()}>{(message) =>
          <RunFacts facts={[{ id: "prompt", title: "Prompt", open: false, label: `sent to ${props.agentName}`, body: message().text }]} />
        }</Show>
        <section class="run-conversation-block">
          <div class="run-conv-label">Conversation</div>
          <NaturalConversation agentId={props.agentId} conversation={conversation} running={status() === "running"} startedAt={run().startedAt} dropPrompt={!props.job} agentRuns={agentRuns()} />
        </section>
      </>;
    }}</Match>
  </Switch>;
}
