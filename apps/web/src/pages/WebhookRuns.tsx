import { useParams } from "@solidjs/router";
import { createMemo, For, onCleanup, Show } from "solid-js";
import { gatewayKey } from "../api/gateway";
import { formatRunStart } from "../components/chat/agent-jobs";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { useAgentTarget } from "../lib/agent-target";
import { createCachedRead } from "../lib/cached-read";
import { agentsQuery, webhookCallsQuery } from "../lib/page-reads";
import { decodeRouteParam } from "../lib/path";
import { webhookCallDuration, webhookCallHref, webhookCallReasonText, webhookCallStatus } from "../lib/webhook-runs";
import { RunHistoryHeader, RunHistoryRow, RunHistoryToolbar } from "./RunHistoryParts";

/** The call history of one webhook: `/agents/:agentId/webhooks/:name/runs`. */
export function WebhookRuns() {
  const routeParams = useParams<{ agentId: string; name: string }>();
  const params = {
    get agentId() { return decodeRouteParam(routeParams.agentId); },
    get name() { return decodeRouteParam(routeParams.name); },
  };
  const { target, retry } = useAgentTarget(() => params.agentId);
  const gateway = () => { const current = target(); return current.state === "ready" ? current.gateway : undefined; };
  const agents = createCachedRead(agentsQuery);
  const agent = () => agents.data()?.find((item) => item.id === params.agentId);
  const agentName = () => agent()?.name ?? params.agentId;
  const chatHref = () => `/chat/${encodeURIComponent(params.agentId)}`;
  const webhooksHref = () => `${chatHref()}?panel=webhooks`;

  return (
    <main class="schedule-runs-page">
      <div class="schedule-runs">
        <RunHistoryToolbar agentId={params.agentId} agentName={agentName()} agent={agent()} backHref={webhooksHref()} backLabel="Back to webhooks" />
        <RunHistoryHeader
          agentName={agentName()} agentHref={chatHref()} sectionLabel="Webhooks" sectionHref={webhooksHref()}
          title={params.name} lead={`Webhook · each call starts a run of ${agentName()}`}
        />
        <Show when={target().state === "missing"}>
          <Notice icon="circle-alert" actionIcon={false} onAction={() => { retry(); void agents.refetch(); }}>
            This agent is unavailable. Check that its gateway is online.
          </Notice>
        </Show>
        <Show when={target().state === "loading"}>
          <Skeleton rows={4} barsPerRow={3} label="Loading run history" />
        </Show>
        <Show when={target().state === "ready"}>
          <Show when={gatewayKey(gateway(), params.agentId, params.name)} keyed>
            {(_key) => <WebhookCallHistory agentId={params.agentId} name={params.name} gateway={gateway()} agentName={agentName()} />}
          </Show>
        </Show>
      </div>
    </main>
  );
}

const failureText = (cause: unknown) => cause instanceof Error ? cause.message : "Failed to load webhook calls. Try again.";

function WebhookCallHistory(props: { agentId: string; name: string; gateway?: string; agentName: string }) {
  const result = createCachedRead(() => webhookCallsQuery(props.agentId, props.name, props.gateway));
  const poll = setInterval(() => { if (!result.loading()) void result.refetch(); }, 2_000);
  onCleanup(() => clearInterval(poll));
  const latest = result.data;
  const calls = () => latest() ?? [];
  const now = createMemo(() => { latest(); return Date.now(); });

  return (
    <>
      <Show when={result.loading() && !latest() && !result.error()}>
        <Skeleton rows={4} barsPerRow={3} label="Loading run history" />
      </Show>
      <Show when={result.error()}>{(cause) =>
        <Notice icon="circle-alert" actionIcon={false} actionLabel="Try again" onAction={() => { if (!result.loading()) void result.refetch(); }}>
          {calls().length ? "Couldn’t refresh the runs. These may be out of date." : failureText(cause())}
        </Notice>
      }</Show>
      <Show when={latest() && !result.error() && calls().length === 0}>
        <EmptyState icon="history" title="No runs yet">Each call to this webhook’s URL shows up here, including refused ones.</EmptyState>
      </Show>
      <Show when={calls().length}>
        <div class="schedule-run-list" role="list">
          <div class="schedule-run-columns" aria-hidden="true"><span>Started</span><span>Result</span><span>Time</span></div>
          <For each={calls()}>{(call) => (
            <RunHistoryRow
              started={formatRunStart(call.at)}
              dateTime={call.at}
              status={webhookCallStatus(call.outcome)}
              name={props.name}
              kind="call"
              text={webhookCallReasonText(call, props.agentName)}
              duration={webhookCallDuration(call, now())}
              href={webhookCallHref(props.agentId, call)}
            />
          )}</For>
        </div>
        <p class="schedule-run-count">All {calls().length} {calls().length === 1 ? "call" : "calls"}. Skipped and refused calls didn’t start a run.</p>
      </Show>
    </>
  );
}
