import { createMemo, For, Show } from "solid-js";
import type { AgentRun } from "@mage/shared/types";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { Icon } from "../../components/ui/Icon";
import { AgentRunStatus } from "../../components/chat/agent-run-status";
import { agentRunDay } from "../../components/chat/agent-run-time";
import { firstLine } from "../../components/chat/subagent-gist";

function Agent(props: { agentId: string; avatar?: string }) {
  return <span class="agent-conversations-page-avatar" style={{ "--size": "20px" }} aria-hidden="true">
    <AgentAvatarFill agentId={props.agentId} avatar={props.avatar} />
  </span>;
}

/** The All runs view. The explicit roles keep it a table when the phone layout changes the display. */
export function RunTable(props: { runs: AgentRun[]; now: number; openId?: string; onOpen: (run: AgentRun, target: HTMLElement) => void }) {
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
          <tr role="row" tabIndex={0} data-run-id={id} data-focus={`run:${id}`} aria-current={props.openId === id || undefined}
            onClick={(event) => props.onOpen(run(), event.currentTarget)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              props.onOpen(run(), event.currentTarget);
            }}>
            <td role="cell">
              <span class="agent-conversations-page-pair">
                <Agent agentId={run().callerAgentId} avatar={run().callerAvatar} />
                <span>{run().callerName}</span>
                <Icon name="arrow-right" size={12} aria-label="to" role="img" />
                <Agent agentId={run().agentId} avatar={run().avatar} />
                <b>{run().name}</b>
              </span>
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
