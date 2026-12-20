import { useLocation, useNavigate } from "@solidjs/router";
import { createResource, createSignal, onCleanup } from "solid-js";
import { continueLegacyChat, fetchDurableChat, fetchLegacyChat } from "../../api/legacy-sessions";
import type { Agent } from "../../api/types";
import { Button } from "../ui/Button";
import { ReadOnlyChatFrame } from "./ReadOnlyChatFrame";
import { ReadOnlyTranscript } from "./ReadOnlyTranscript";
import chatViewStyles from "./ChatView.css?inline";

/** An older chat in the Durable shell, or, with `durable`, a Durable chat in the old shell after a rollback. Both are read-only. */
export function LegacyChatViewer(props: { agent: Pick<Agent, "id" | "name" | "avatar" | "role" | "description">; sessionId: string; durable?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const requestSignal = () => AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [chat, { refetch }] = createResource(() => (props.durable ? fetchDurableChat : fetchLegacyChat)(props.agent.id, props.sessionId, requestSignal()).catch(() => {
    if (!lifetime.signal.aborted) setLoadFailed(true);
    return null;
  }));
  const [continuing, setContinuing] = createSignal(false);
  const [continueFailed, setContinueFailed] = createSignal(false);
  // Read the resource only once it has settled: reading it while loading would hand the page to the route's Suspense fallback.
  const data = () => chat.loading ? undefined : chat();
  const status = () => chat.loading ? "loading" : chat() ? "ready" : loadFailed() ? "error" : "missing";

  const anchor = () => {
    const match = /^#legacy-message=(\d+)$/.exec(location.hash);
    if (!match) return;
    const index = Number(match[1]);
    if (Number.isSafeInteger(index)) return index;
  };

  const continueChat = async () => {
    if (continuing()) return;
    setContinueFailed(false);
    setContinuing(true);
    try {
      const thread = await continueLegacyChat(props.agent.id, props.sessionId, requestSignal());
      if (!lifetime.signal.aborted) {
        navigate(`/chat/${encodeURIComponent(props.agent.id)}?thread=${encodeURIComponent(thread.id)}`);
      }
    } catch {
      if (!lifetime.signal.aborted) setContinueFailed(true);
    } finally {
      if (!lifetime.signal.aborted) setContinuing(false);
    }
  };

  return <div class="chat-view hero-sent legacy-chat">
    <style>{chatViewStyles}</style>
    <ReadOnlyChatFrame
      label={props.durable ? "Natural conversation · read-only" : "Older chat · read-only"}
      title={props.durable ? undefined : data()?.title}
      status={status()}
      loadingText="Loading chat…"
      missing={{ title: "This chat isn’t available", text: "It may have been deleted, or it belongs to someone else." }}
      backHref={`/chat/${encodeURIComponent(props.agent.id)}`}
      onRetry={() => {
        setLoadFailed(false);
        void refetch();
      }}
      toolbar={{ name: props.agent.name, subtitle: props.agent.role?.trim() || props.agent.description, agent: props.agent }}
      barIcon="lock"
      barText={props.durable
        ? "Natural conversations are off, so this conversation is read-only. Turn them on in Settings to continue it."
        : "Older chats are read-only. Continue copies it into a new thread so you can reply."}
      barAction={props.durable ? undefined : (
        <Button variant="primary" icon={continuing() ? "loader-circle" : undefined} loading={continuing()} loadingLabel="Continuing…" disabled={continuing()} onClick={() => void continueChat()}>
          Continue
        </Button>
      )}
      barError={continueFailed() ? "Couldn’t continue this chat. Try again." : undefined}
    >
      <ReadOnlyTranscript agentId={props.agent.id} messages={data()?.messages ?? []} highlightHistoryIndex={anchor()} />
    </ReadOnlyChatFrame>
    <style>{`
      .legacy-chat .legacy-message-highlight { border-radius: var(--radius-md); outline: 2px solid var(--accent-ink); outline-offset: 4px; }
    `}</style>
  </div>;
}
