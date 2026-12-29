import { Show } from "solid-js";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { Icon } from "../../components/ui/Icon";
import type { OpenLoop } from "../../api/open-loops";

/** The reply box of the open row. It gets the recipient as data, and holds no text of its own. */
export function ReplyBox(props: {
  agent: OpenLoop["agent"];
  room?: string;
  text: string;
  /** The send of this item runs: the text cannot change. */
  sending?: boolean;
  /** Why the last send failed. */
  error?: string;
  /** An impersonated session cannot send: the gateway refuses each write. */
  readOnly?: boolean;
  onInput: (text: string) => void;
  onSend: () => void;
  onEscape: () => void;
}) {
  const to = () => `To ${props.agent.name}${props.room ? ` in #${props.room}` : ""}`;
  return <>
    <Show when={props.error}>
      <p class="open-loops-failure" role="alert">
        <span class="open-loops-sr">Couldn’t send to {props.agent.name}. </span>{props.error}
      </p>
    </Show>
    <form class="open-loops-box" onSubmit={(event) => { event.preventDefault(); props.onSend(); }}>
    <textarea rows="1" aria-label={`Message to ${props.agent.name}`}
      placeholder={props.readOnly ? "Read-only — exit impersonation to send." : `Reply to ${props.agent.name}`}
      value={props.text} readOnly={props.sending} disabled={props.readOnly}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      onKeyDown={(event) => {
        // A key of a text composition (IME) belongs to it. Safari tells that only by the key code.
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          props.onEscape();
        } else if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          props.onSend();
        }
      }} />
    <div class="open-loops-box-bar">
      <span class="open-loops-to">
        <span class="open-loops-avatar" style={{ "--size": "20px" }} aria-hidden="true">
          <AgentAvatarFill agentId={props.agent.id} avatar={props.agent.avatar} />
        </span>
        <span>{to()}</span>
      </span>
      <button type="submit" class="open-loops-send" aria-label="Send" disabled={props.readOnly || props.sending || !props.text.trim()}>
        <Icon name="arrow-up" size={17} strokeWidth={2.25} aria-hidden="true" />
      </button>
    </div>
  </form>
  </>;
}
