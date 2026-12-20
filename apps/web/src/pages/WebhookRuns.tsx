import { useParams } from "@solidjs/router";
import { createMemo, createResource, For, onCleanup, Show } from "solid-js";
import type { WebhookCall } from "@mage/shared/types";
import { fetchAgents } from "../api/agents";
import { gatewayKey } from "../api/gateway";
import { fetchWebhookCalls } from "../api/webhooks";
import { formatRunStart } from "../components/chat/agent-jobs";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { useAgentTarget } from "../lib/agent-target";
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
  const [agents, { refetch: refetchAgents }] = createResource(() => fetchAgents().catch(() => []));
  const agent = () => agents.state === "ready" ? agents.latest?.find((item) => item.id === params.agentId) : undefined;
  const agentName = () => agent()?.name ?? params.agentId;
  const chatHref = () => `/chat/${encodeURIComponent(params.agentId)}`;

  return (
    <main class="schedule-runs-page">
      <div class="schedule-runs">
        <RunHistoryToolbar agentId={params.agentId} agentName={agentName()} agent={agent()} backHref={chatHref()} />
        <RunHistoryHeader
          agentName={agentName()} agentHref={chatHref()} sectionLabel="Webhooks" sectionHref={chatHref()}
          title={params.name} lead={`Webhook · each call starts a run of ${agentName()}`}
        />
        <Show when={target().state === "missing"}>
          <Notice icon="circle-alert" actionIcon={false} onAction={() => { retry(); void refetchAgents(); }}>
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

function WebhookCallHistory(props: { agentId: string; name: string; gateway?: string; agentName: string }) {
  type CallResults = { calls: WebhookCall[]; error?: string };
  const [result, { refetch }] = createResource(
    () => ({ agentId: props.agentId, name: props.name, gateway: props.gateway }),
    ({ agentId, name, gateway }, { value }): Promise<CallResults> =>
      fetchWebhookCalls(agentId, name, gateway)
        .then((calls): CallResults => ({ calls: Array.isArray(calls) ? calls : [] }))
        .catch((cause): CallResults => ({
          calls: value?.calls ?? [],
          error: cause instanceof Error ? cause.message : "Failed to load webhook calls. Try again.",
        })),
  );
  const poll = setInterval(() => { if (!result.loading) void refetch(); }, 2_000);
  onCleanup(() => clearInterval(poll));
  // A new visit starts empty. Reading `latest` before the first answer would suspend the page instead.
  const latest = () => (result.state === "ready" || result.state === "refreshing" ? result.latest : undefined);
  const calls = () => latest()?.calls ?? [];
  const now = createMemo(() => { latest(); return Date.now(); });

  return (
    <>
      <Show when={result.loading && !latest()}>
        <Skeleton rows={4} barsPerRow={3} label="Loading run history" />
      </Show>
      <Show when={latest()?.error}>{(error) =>
        <Notice icon="circle-alert" actionIcon={false} actionLabel="Try again" onAction={() => { if (!result.loading) void refetch(); }}>
          {calls().length ? "Couldn’t refresh the runs. These may be out of date." : error()}
        </Notice>
      }</Show>
      <Show when={latest() && !latest()?.error && calls().length === 0}>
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
