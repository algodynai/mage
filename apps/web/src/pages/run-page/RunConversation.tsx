import { createMemo, Show } from "solid-js";
import type { FeedItem } from "@mage/shared/types";
import type { FullHistoryMessage } from "../../api/types";
import { createAppViews } from "../../components/chat/appViews";
import type { ChatAgentRuns } from "../../components/chat/chat-agent-runs";
import { FeedTranscript } from "../../components/chat/FeedTranscript";
import { ReadOnlyTranscript } from "../../components/chat/ReadOnlyTranscript";
import type { createRunConversation } from "./run-conversation";
import { copyTranscriptCode } from "./copy-code";
import { RunMore } from "./RunParts";

export type RunConversation = ReturnType<typeof createRunConversation>;

type Feed = RunConversation["feed"];
type UserItem = Extract<FeedItem, { role: "user" }>;

/** The first message of a run is its prompt or webhook input, once the start of the run has loaded. */
export function firstUserMessage(feed: Feed): UserItem | undefined {
  const first = feed.items()[0];
  return !feed.hasBefore() && first?.role === "user" ? first : undefined;
}

function None(props: { text?: string }) {
  return <p class="run-none">{props.text ?? "No conversation was saved for this run."}</p>;
}

function Frame(props: { children: import("solid-js").JSX.Element }) {
  return <div class="chat-view hero-sent run-conversation"><div class="chat-body">{props.children}</div></div>;
}

/** A Natural conversation: the chat feed itself, read from the run window. `dropPrompt` leaves the prompt to the Prompt row. */
export function NaturalConversation(props: { agentId: string; conversation: RunConversation; running: boolean; dropPrompt: boolean; startedAt: number; agentRuns?: ChatAgentRuns }) {
  const appViews = createAppViews(() => null, () => []);
  const source = props.conversation.feed;
  const items = createMemo(() => props.dropPrompt && firstUserMessage(source) ? source.items().slice(1) : source.items());
  const feed = { ...source, items };
  const empty = () => source.status() === "ready" && !items().length && !props.running;
  return <Frame>
    <div class="messages feed-messages" onClick={(event) => void copyTranscriptCode(event)}>
      <Show when={source.hasBefore()}><RunMore label="Load earlier messages" onClick={() => void source.loadBefore()} /></Show>
      <Show when={!empty()} fallback={<None />}>
        <FeedTranscript drawBlocks agentId={props.agentId} feed={feed} details={props.conversation.details} sending={props.running}
          runningTail={props.running} precedingTimestamp={props.startedAt} mode="full" appViews={appViews} agentRuns={props.agentRuns} onUserMessage={async () => {}} showUserActions />
      </Show>
      <Show when={source.hasAfter()}><RunMore label="Load later messages" onClick={() => void source.loadAfter()} /></Show>
    </div>
  </Frame>;
}

/** A run made before Natural conversations: the saved messages of the run, drawn as the read-only chat draws them. */
export function OlderConversation(props: { agentId: string; messages: FullHistoryMessage[]; running: boolean; noAccess?: string }) {
  // The prompt is the first user message. The Prompt row shows it.
  const messages = createMemo(() => {
    const index = props.messages.findIndex((message) => message.role === "user");
    return index < 0 ? props.messages : props.messages.filter((_, at) => at !== index);
  });
  const empty = () => !props.running && !messages().some((message) => message.role === "assistant");
  return <Show when={!empty()} fallback={<None text={props.noAccess} />}>
    <div class="chat-view hero-sent run-conversation">
      <ReadOnlyTranscript agentId={props.agentId} messages={messages()} />
    </div>
  </Show>;
}
