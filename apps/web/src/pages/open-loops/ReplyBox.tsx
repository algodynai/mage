import { type JSX, Show } from "solid-js";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { RemoteAgentMark } from "../../components/RemoteAgentMark";
import { ActionMenu } from "../../components/ui/ActionMenu";
import { Icon } from "../../components/ui/Icon";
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
  /** An impersonated session cannot send: the gateway refuses each write. */
  readOnly?: boolean;
  onPick: (agent: Agent) => void;
  onInput: (text: string) => void;
  onSend: () => void;
  onEscape: () => void;
}) {
  let field!: HTMLTextAreaElement;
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
    <form class="open-loops-box" onSubmit={(event) => { event.preventDefault(); props.onSend(); }}>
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
        disabled={!props.agent || props.readOnly || props.sending || !props.text.trim()}>
        <Icon name="arrow-up" aria-hidden="true" />
      </button>
    </div>
  </form>
  </>;
}
