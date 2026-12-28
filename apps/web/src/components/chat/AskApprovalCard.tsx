import type { DeviceAskDetails } from "@mage/shared";
import { AgentFiles } from "./AgentFiles";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { escapeHidden } from "./escape-hidden";
import "./AskApprovalCard.css";

/** The words after the name of the asking agent, in the lines that say who needs the OK of the user. */
export function needsOkWords(ask: DeviceAskDetails): string {
  const wants = ask.addsTo === undefined ? "ask" : "add to its request to";
  return `needs your OK to ${wants} ${escapeHidden(ask.asked.name)}`;
}

export function askTitle(ask: DeviceAskDetails): string {
  const wants = ask.addsTo === undefined ? "ask" : "add to its request to";
  return `${escapeHidden(ask.asking.name)} wants to ${wants} ${escapeHidden(ask.asked.name)} on this Mac`;
}

/** One request of a linked agent to ask an agent of this computer. It needs no chat, so a run detail can show it too. */
export function AskApprovalCard(props: {
  ask: DeviceAskDetails;
  approvalId: string;
  /** The page sent an answer. The buttons stay off until the card goes away. */
  answered: boolean;
  /** The page lost its own connection. `ask.connected` covers the link to the asking gateway. */
  connectionLost: boolean;
  onAnswer: (approve: boolean) => void;
  onChangeAccess: () => void;
}) {
  const lost = () => props.connectionLost || !props.ask.connected;
  const off = () => props.answered || lost();
  return (
    <section class="device-approval ask-approval" role="group" aria-label={askTitle(props.ask)}
      data-approval-id={props.approvalId} tabIndex={-1}>
      <div class="device-approval-title">
        <Icon name="bot-message-square" aria-hidden="true" />
        <span>{askTitle(props.ask)}</span>
      </div>
      {props.ask.addsTo !== undefined && <p class="ask-approval-task">Request: {escapeHidden(props.ask.addsTo)}</p>}
      <div class="ask-approval-request" role="region" aria-label="Request" tabIndex={0}>{escapeHidden(props.ask.message)}</div>
      <AgentFiles files={props.ask.files} form="text" />
      <p class="ask-approval-note">{escapeHidden(props.ask.asked.name)} uses its own tools and the files on this Mac, without asking you about each command.</p>
      {lost() && <p class="device-approval-warning">The connection is lost. You cannot answer until it returns.</p>}
      <div class="device-approval-actions">
        <Button data-device-approval-action="allow" disabled={off()} onClick={() => props.onAnswer(true)}>Allow</Button>
        <Button disabled={off()} onClick={() => props.onAnswer(false)}>Refuse</Button>
        <Button class="ask-approval-access" variant="ghost" onClick={props.onChangeAccess}>Change access</Button>
      </div>
    </section>
  );
}
