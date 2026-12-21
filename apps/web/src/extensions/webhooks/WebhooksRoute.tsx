import { A, useParams } from "@solidjs/router";
import { decodeRouteParam } from "../../lib/path";
import { WebhooksBody } from "../../pages/WebhooksConfig";

export default function WebhooksConfigPage() {
  const params = useParams<{ agentId: string }>();
  const agentId = () => decodeRouteParam(params.agentId);
  return (
    <main class="webhooks-page">
      <A class="webhooks-back" href={`/chat/${encodeURIComponent(agentId())}?panel=webhooks`}>Back to chat</A>
      <h1>Webhooks</h1>
      <WebhooksBody agentId={agentId()} />
    </main>
  );
}
