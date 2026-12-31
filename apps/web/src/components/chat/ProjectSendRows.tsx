import { For, Show, type JSX } from "solid-js";
import { qualifiedAgentId, type GatewayName } from "../../api/gateway";
import { Icon } from "../ui/Icon";
import type { ActivityStep } from "./Activity";
import "./ProjectSendRows.css";

type ProjectSend = { title: string; summary: string; link: string; timestamp?: number };

/** The instructions that these calls passed on to a project, read from their results. */
function projectSends(items: ActivityStep[]): ProjectSend[] {
  return items.flatMap((item) => {
    if (item.type !== "tool" || item.name !== "project_send") return [];
    try {
      const { status, project, link, summary } = JSON.parse(item.result?.text ?? "");
      // A repeated send answers without this status: it passed nothing on.
      return status === "sent" ? [{ title: project.title, summary, link, timestamp: item.endedAt }] : [];
    } catch {
      return [];
    }
  });
}

/** The result names the lead by its ID on the gateway of the chat: a linked one needs its suffix here. */
function projectHref(link: string, gateway: GatewayName) {
  return link.replace(/^\/chat\/([^?]+)/, (_, lead: string) =>
    `/chat/${encodeURIComponent(qualifiedAgentId(decodeURIComponent(lead), gateway))}`);
}

/** One "Sent to" line for each instruction, below the activity of the answer. */
export function ProjectSendRows(props: {
  items: ActivityStep[];
  /** Only the owner of a project opens its chat: a room has other readers. */
  openable: boolean;
  gateway: GatewayName;
  time: (timestamp: number) => JSX.Element;
}) {
  return <For each={projectSends(props.items)}>{(send) =>
    <div class="feed-project-send">
      <Icon name="send" aria-hidden="true" />
      <span class="feed-project-send-label">Sent to </span>
      <b>{send.title}</b>
      <span aria-hidden="true">·</span>
      <span class="feed-project-send-summary" title={send.summary}>{send.summary}</span>
      <Show when={props.openable}>
        <span aria-hidden="true">·</span>
        <a class="feed-project-send-open" href={projectHref(send.link, props.gateway)}>Open project</a>
      </Show>
      {send.timestamp !== undefined && props.time(send.timestamp)}
    </div>
  }</For>;
}
