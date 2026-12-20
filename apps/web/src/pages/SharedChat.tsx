import { useParams } from "@solidjs/router";
import { createResource, createSignal } from "solid-js";
import { fetchSharedChat } from "../api/chat-shares";
import { ReadOnlyChatFrame } from "../components/chat/ReadOnlyChatFrame";
import { ReadOnlyTranscript } from "../components/chat/ReadOnlyTranscript";
import chatViewStyles from "../components/chat/ChatView.css?inline";

export function SharedChat() {
  const params = useParams<{ token: string }>();
  const [failed, setFailed] = createSignal(false);
  const [chat, { refetch }] = createResource(() => params.token, (token) => {
    setFailed(false);
    return fetchSharedChat(token).catch(() => {
      setFailed(true);
      return null;
    });
  });
  const status = () => chat.loading ? "loading" : chat() ? "ready" : failed() ? "error" : "missing";
  return <div class="chat-view hero-sent shared-chat">
    <style>{chatViewStyles}</style>
    <ReadOnlyChatFrame
      label="Older chat shared by link · read-only"
      title={chat()?.title}
      status={status()}
      loadingText="Loading shared chat…"
      missing={{ title: "This link doesn’t work anymore", text: "The owner may have revoked it, or the chat was deleted." }}
      backHref="/"
      onRetry={() => void refetch()}
      toolbar={{ name: chat()?.agentName }}
      barIcon="link"
      barText="Shared with you by link. You can read it, not reply."
    >
      <ReadOnlyTranscript agentId={chat()?.agentId ?? ""} messages={chat()?.messages ?? []} />
    </ReadOnlyChatFrame>
  </div>;
}
