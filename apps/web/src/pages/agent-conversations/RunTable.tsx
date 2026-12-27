import { createMemo, For, Show } from "solid-js";
import { A, useNavigate } from "@solidjs/router";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { Icon } from "../../components/ui/Icon";
import { AgentRunStatus } from "../../components/chat/agent-run-status";
import { agentRunDay } from "../../components/chat/agent-run-time";
import { firstLine } from "../../components/chat/subagent-gist";
import { conversationHref } from "./conversation-facts";
import type { ListedRun } from "./page-state";

function Agent(props: { agentId: string; avatar?: string }) {
  return <span class="agent-conversations-page-avatar" style={{ "--size": "20px" }} aria-hidden="true">
    <AgentAvatarFill agentId={props.agentId} avatar={props.avatar} />
  </span>;
}

/** The All runs view. The explicit roles keep it a table when the phone layout changes the display. */
export function RunTable(props: { runs: ListedRun[]; now: number }) {
  const navigate = useNavigate();
  const byId = createMemo(() => new Map(props.runs.map((run) => [run.id, run])));
  return <table class="agent-conversations-page-table" role="table">
    <thead role="rowgroup">
      <tr role="row">
        <For each={["From → To", "Task", "Status", "Started", "Conversation"]}>{(name) => <th role="columnheader" scope="col">{name}</th>}</For>
      </tr>
    </thead>
    <tbody role="rowgroup">
      <For each={props.runs.map((run) => run.id)}>{(id) =>
        <Show when={byId().get(id)}>{(run) =>
          <tr role="row" data-run-id={id} onClick={(event) => {
            if (!(event.target as Element).closest("a")) navigate(conversationHref(run().conversationId, id, run().link));
          }}>
            <td role="cell">
              <A class="agent-conversations-page-pair" data-focus={`run:${id}`} href={conversationHref(run().conversationId, id, run().link)}>
                <Agent agentId={run().callerAgentId} avatar={run().callerAvatar} />
                <span>{run().callerName}</span>
                <Icon name="arrow-right" size={12} aria-label="to" role="img" />
                <Agent agentId={run().agentId} avatar={run().avatar} />
                <b>{run().name}</b>
              </A>
            </td>
            <td role="cell"><div>{run().task}</div></td>
            <td role="cell"><AgentRunStatus run={run()} now={props.now} /></td>
            <td role="cell">{agentRunDay(run().startedAt)}</td>
            <td role="cell">{run().origin.title ?? firstLine(run().origin.request)}</td>
          </tr>
        }</Show>
      }</For>
    </tbody>
  </table>;
}
