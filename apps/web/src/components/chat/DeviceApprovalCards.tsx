import { createEffect, createMemo, createSignal, For, Show, type JSX } from "solid-js";
import type { WsDeviceApprovalRequest } from "@mage/shared";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { ThreadWorking } from "./ThreadWorking";
import { AskApprovalCard, askTitle } from "./AskApprovalCard";
import { escapeHidden } from "./escape-hidden";
import type { DeviceApprovalItem } from "./createChatSession";

type ApprovalArguments = { command?: unknown; path?: unknown; content?: unknown; edits?: unknown };

const CUT_MARK = "… (cut)";

function text(value: unknown): string {
  if (typeof value === "string") return escapeHidden(value);
  try {
    return escapeHidden(JSON.stringify(value, null, 2) ?? "");
  } catch {
    return escapeHidden(String(value));
  }
}

const ACTIONS = new Map<string, { action: string; icon: IconName }>([
  ["device_bash", { action: "run a command", icon: "terminal" }],
  ["device_write", { action: "write a file", icon: "pencil" }],
  ["device_edit", { action: "edit a file", icon: "pencil" }],
  ["device_read", { action: "read a file", icon: "file-text" }],
]);

function argumentsOf(request: WsDeviceApprovalRequest): ApprovalArguments {
  return request.arguments && typeof request.arguments === "object" ? (request.arguments as ApprovalArguments) : {};
}

function Block(props: { label?: string; value: unknown; limited: boolean }): JSX.Element {
  const shown = () => text(props.value);
  return (
    <div class="device-approval-block">
      <Show when={props.label}><div class="device-approval-label">{props.label}</div></Show>
      <pre class="device-approval-text">{shown()}</pre>
      <Show when={props.limited && shown().includes(CUT_MARK)}>
        <p class="device-approval-warning">This card does not show all of the text. The call uses the full text.</p>
      </Show>
    </div>
  );
}

function Detail(props: { request: WsDeviceApprovalRequest }): JSX.Element {
  const args = () => argumentsOf(props.request);
  const command = () => (
    <>
      <Block value={args().command} limited={false} />
      <Show when={typeof props.request.cwd === "string" && props.request.cwd !== ""}>
        <p class="device-approval-cwd">in <code>{escapeHidden(props.request.cwd)}</code></p>
      </Show>
    </>
  );
  return (
    <Show when={props.request.tool !== "device_bash"} fallback={command()}>
      <Block value={args().path} limited={true} />
      <Show when={args().content !== undefined}>
        <Block label="Content" value={args().content} limited={true} />
      </Show>
      <Show when={args().edits !== undefined}>
        <Block label="Edits" value={args().edits} limited={true} />
      </Show>
    </Show>
  );
}

const askedAt = (item: DeviceApprovalItem) => item.request.ask?.requestedAt ?? 0;

/** Shows each device call and each request to ask an agent of the open chat that waits for the user. */
export function DeviceApprovalCards(props: {
  agentName: string;
  /** The agent of the chat runs on a linked gateway, so its turn waits for these answers. */
  linked: boolean;
  items: DeviceApprovalItem[];
  connectionLost: boolean;
  onAnswer: (approvalId: string, approve: boolean) => void;
  onChangeAccess: () => void;
}) {
  const timedOut = createMemo(() => props.items.filter((item) => item.state === "timeout"));
  // Oldest first. Device calls have no request time and stay first, in their own order.
  const waiting = createMemo(() => props.items.filter((item) => item.state !== "timeout").sort((a, b) => askedAt(a) - askedAt(b)));
  const byId = createMemo(() => new Map(props.items.map((item) => [item.request.approvalId, item])));

  // A live region that exists before its text changes. Each new card is read once, also with the same title again.
  const announced = new Set<string>();
  const [announcement, setAnnouncement] = createSignal<{ text: string }>();
  createEffect(() => {
    const added = waiting().filter((item) => item.request.ask && !announced.has(item.request.approvalId));
    if (!added.length) return;
    for (const item of added) announced.add(item.request.approvalId);
    setAnnouncement({ text: added.map((item) => askTitle(item.request.ask!)).join(". ") });
  });

  const deviceCard = (item: () => DeviceApprovalItem) => {
    const tool = ACTIONS.get(item().request.tool);
    const title = () => `${escapeHidden(props.agentName)} wants to ${tool?.action ?? "use a tool"} on this Mac`;
    return (
      <section class="device-approval" role="group" aria-label={title()}>
        <div class="device-approval-title">
          <Icon name={tool?.icon ?? "terminal"} aria-hidden="true" />
          <span>{title()}</span>
        </div>
        <Detail request={item().request} />
        <Show when={props.connectionLost}>
          <p class="device-approval-warning">The connection is lost. You cannot answer until it returns.</p>
        </Show>
        <div class="device-approval-actions">
          <Button
            data-device-approval-action="allow"
            disabled={item().state === "answered" || props.connectionLost}
            onClick={() => props.onAnswer(item().request.approvalId, true)}
          >
            Allow
          </Button>
          <Button
            disabled={item().state === "answered" || props.connectionLost}
            onClick={() => props.onAnswer(item().request.approvalId, false)}
          >
            Refuse
          </Button>
          <Button data-device-approval-action="access" variant="ghost" onClick={props.onChangeAccess}>
            Change access
          </Button>
        </div>
      </section>
    );
  };

  return (
    <>
      <p class="ask-announce" aria-live="polite">
        <Show when={announcement()} keyed>{(latest) => <span>{latest.text}</span>}</Show>
      </p>
      <Show when={props.items.length}>
        <div class="device-approvals">
          <For each={timedOut()}>
            {(item) => <p role="status" class="device-approval-timeout">
              {item.request.ask
                ? `${escapeHidden(item.request.ask.asking.name)}'s ${item.request.ask.addsTo === undefined ? "request to ask" : "addition to its request to"} ${escapeHidden(item.request.ask.asked.name)} got no answer in time.`
                : "A device call got no answer in time."}
            </p>}
          </For>
          <Show when={waiting().some((item) => !item.request.ask || props.linked)}>
            <div class="device-approval-waiting" role="status">
              <ThreadWorking decorative />
              <span>Waiting for your OK…</span>
            </div>
          </Show>
          {/* Keyed by ID, so an update of a card keeps its element, focus and scroll position. */}
          <For each={waiting().map((item) => item.request.approvalId)}>
            {(approvalId) => {
              const item = createMemo((last: DeviceApprovalItem | undefined) => byId().get(approvalId) ?? last!, undefined);
              return (
                <Show when={item().request.ask} fallback={deviceCard(item)}>
                  {(ask) => <AskApprovalCard ask={ask()} approvalId={approvalId}
                    answered={item().state === "answered"} connectionLost={props.connectionLost}
                    onAnswer={(approve) => props.onAnswer(approvalId, approve)} onChangeAccess={props.onChangeAccess} />}
                </Show>
              );
            }}
          </For>
        </div>
      </Show>
    </>
  );
}
