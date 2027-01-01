import { createResource, type JSX } from "solid-js";
import type { FeedItem } from "@mage/shared/types";
import { watchCached } from "../../api/cache";
import { qualifiedAgentId, type GatewayName } from "../../api/gateway";
import type { Agent } from "../../api/types";
import { agentsKey, loadAgents } from "../../lib/agent-list";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { UserText } from "./ChatBlocks";
import "./AgentMessage.css";

/** A message that an agent passed on for the person: the agent is the sender, on the left. */
export function AgentMessage(props: {
  message: Extract<FeedItem, { role: "user" }> & { agent: object };
  /** The linked gateway of this chat: the message names the agent by its ID there. */
  gateway: GatewayName;
  time: JSX.Element;
}) {
  const id = () => qualifiedAgentId(props.message.agent.id, props.gateway);
  // A list that cannot be read leaves the default picture.
  createResource(id, () => loadAgents(60_000).catch(() => []));
  const avatar = () => watchCached<Agent[]>(agentsKey)?.find((agent) => agent.id === id())?.avatar;
  return <div class="feed-agent-message">
    <span class="feed-agent-face" aria-hidden="true">
      <AgentAvatarFill avatar={avatar()} agentId={id()} draggable={false} />
    </span>
    <div class="feed-agent-body">
      <div class="feed-agent-head">
        <strong>{props.message.sender}</strong>{" "}
        <span>{props.message.agent.for ? `for ${props.message.agent.for} · ` : ""}{props.time}</span>
      </div>
      <div class="message feed-agent-bubble no-anim"><UserText text={props.message.text} /></div>
    </div>
  </div>;
}
