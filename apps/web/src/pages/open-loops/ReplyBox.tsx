import { type JSX, Show } from "solid-js";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { PendingAttachments, ComposerAttachmentNotices } from "../../components/chat/PendingAttachments";
import { RemoteAgentMark } from "../../components/RemoteAgentMark";
import { ActionMenu } from "../../components/ui/ActionMenu";
import { Button } from "../../components/ui/Button";
import { Icon } from "../../components/ui/Icon";
import { FILE_INPUT_ACCEPT } from "../../lib/attachments";
import type { createChatAttachmentRuntime } from "../../lib/chat-runtime";
import type { Recipient as Agent } from "./reply";

function Face(props: { agent: Agent }) {
  return <span class="open-loops-avatar" style={{ "--size": "20px" }} aria-hidden="true">
    <AgentAvatarFill agentId={props.agent.id} avatar={props.agent.avatar} />
  </span>;
}

/** The box of the open row and of a new task. It gets the recipient as data, and holds no text of its own. */
export function ReplyBox(props: {
  /** Absent when there is no agent to send to. */
  agent?: Agent;
  /** The agents of the picker. */
  agents: Agent[];
  room?: string;
  /** The name of the text field. */
  name: string;
  placeholder: string;
  /** What the send does, when it is more than a reply. */
  notice?: string;
  /** Buttons before the send button. */
  actions?: JSX.Element;
  text: string;
  /** The send runs: the text cannot change. */
  sending?: boolean;
  /** Why the last send failed. */
  error?: string;
  /** The files of the message. Without them, the box takes none. */
  attach?: {
    files: ReturnType<typeof createChatAttachmentRuntime>;
    add: (files: FileList) => void;
    /** Files are dragged over this box. */
    drop: boolean;
    dropText: string;
  };
  /** An impersonated session cannot send: the gateway refuses each write. */
  readOnly?: boolean;
  onPick: (agent: Agent) => void;
  onInput: (text: string) => void;
  onSend: () => void;
  onEscape: () => void;
}) {
  let field!: HTMLTextAreaElement;
  let fileInput!: HTMLInputElement;
  /** The gateway of a linked agent that has the name of another agent of the picker. */
  const mark = (agent: Agent) => {
    const listed = props.agents.find((other) => other.id === agent.id);
    return props.agents.some((other) => other.id !== agent.id && other.name === agent.name)
      ? listed?.gateway : undefined;
  };
  const room = () => props.room ? ` in #${props.room}` : "";
  const to = () => `${props.agent!.name}${mark(props.agent!) ? ` @${mark(props.agent!)}` : ""}${room()}`;
  return <>
    {/* Always drawn, so that a screen reader hears the notice when it appears. */}
    <p class="open-loops-notice" aria-live="polite">{props.notice}</p>
    <Show when={props.error}>
      <p class="open-loops-failure" role="alert">
        <span class="open-loops-sr">Couldn’t send to {props.agent?.name}. </span>{props.error}
      </p>
    </Show>
    <Show when={props.attach}>{(attach) =>
      <ComposerAttachmentNotices drop={attach().drop} dropText={attach().dropText} error={attach().files.uploadError()} />
    }</Show>
    <form class="open-loops-box" onSubmit={(event) => { event.preventDefault(); props.onSend(); }}>
    <Show when={props.attach}>{(attach) => <PendingAttachments files={attach().files} locked={props.sending} />}</Show>
    <textarea ref={field} rows="1" aria-label={props.name}
      placeholder={props.readOnly ? "Read-only — exit impersonation to send." : props.placeholder}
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
      <Show when={props.attach}>
        <Button variant="ghost" class="pill-btn attach-btn" aria-label="Attach files"
          disabled={props.readOnly || props.sending} onClick={() => fileInput.click()}>
          <Icon name="paperclip" aria-hidden="true" />
        </Button>
      </Show>
      <Show when={props.agent}>{(agent) =>
        <ActionMenu selection label={`Send to ${to()}. Change agent`} class="open-loops-to" menuClass="open-loops-picker"
          disabled={props.readOnly || props.sending}
          trigger={<>
            <Face agent={agent()} />
            <span>To {agent().name}<RemoteAgentMark gateway={mark(agent())} />{room()}</span>
            <Icon name="chevron-down" size={13} aria-hidden="true" />
          </>}
          items={props.agents.map((other) => ({
            label: other.name,
            suffix: <RemoteAgentMark gateway={mark(other)} />,
            leading: <Face agent={other} />,
            checked: other.id === agent().id,
            onSelect: () => { props.onPick(other); field.focus(); },
          }))} />
      }</Show>
      <span class="open-loops-box-space" />
      {props.actions}
      <button type="submit" class="open-loops-send" aria-label="Send"
        disabled={!props.agent || props.readOnly || props.sending
          || (!props.text.trim() && !props.attach?.files.pendingFiles().length)}>
        <Icon name="arrow-up" aria-hidden="true" />
      </button>
    </div>
    {/* In the box, so that the notice and the error stay next to the box. */}
    <Show when={props.attach}>{(attach) =>
      <input type="file" ref={fileInput} hidden multiple accept={FILE_INPUT_ACCEPT} aria-label="Choose attachments"
        disabled={props.readOnly || props.sending} onChange={(event) => {
          if (event.currentTarget.files?.length) attach().add(event.currentTarget.files);
          event.currentTarget.value = "";
        }} />
    }</Show>
  </form>
  </>;
}
