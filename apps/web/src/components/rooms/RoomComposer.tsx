import { createEffect, createMemo, createSignal, Index, onCleanup, Show } from "solid-js";
import { roomMentionId, roomMentions, roomMentionTokens } from "@mage/shared/room-mentions";
import { roomAgentMention } from "../../api/rooms";
import type { RoomAgentProfile } from "../../lib/room-agents";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { createMentionPicker } from "./mention-picker";
import { FILE_INPUT_ACCEPT } from "../../lib/attachments";
import type { createChatAttachmentRuntime, PendingFile } from "../../lib/chat-runtime";
import { ComposerAttachmentNotices } from "../chat/PendingAttachments";
import { ComposerSend, ComposerSurface } from "../chat/ComposerSurface";
import type { createFileDrop } from "../chat/file-drop";
import "./RoomComposer.css";

export function createRoomDraft() {
  const [text, setText] = createSignal("");
  const draft: { text: typeof text; setText: typeof setText; attempt?: { text: string; fileKey: string; id: string } } = { text, setText };
  return draft;
}

export function RoomComposer(props: {
  agents: RoomAgentProfile[];
  workingAgentIds?: readonly string[];
  hasAgents?: boolean;
  registerInsert: (insert: (agent: RoomAgentProfile) => void) => void;
  /** Read when it shows and on each change: true moves the focus to the message field. */
  takeFocus?: () => boolean;
  registerReply?: (reply: (agent: RoomAgentProfile) => void) => void;
  onSend: (text: string, clientSendId: string, files: PendingFile[]) => Promise<void>;
  files: ReturnType<typeof createChatAttachmentRuntime>;
  drop?: ReturnType<typeof createFileDrop>;
  roomName: string;
  placeholder?: string;
  showMentionButton?: boolean;
  draft?: ReturnType<typeof createRoomDraft>;
  onAddAgent?: () => void;
}) {
  const attachments = props.files;
  let fileInput!: HTMLInputElement;
  let textarea!: HTMLTextAreaElement;
  let mirror: HTMLDivElement | undefined;
  const unsent = props.draft ?? createRoomDraft();
  const { text: message, setText: setMessage } = unsent;
  const [composing, setComposing] = createSignal(false);
  const [freshMention, setFreshMention] = createSignal("");
  const sending = () => attachments.uploadingFiles();
  const uploading = () => sending() && attachments.pendingFiles().length > 0;
  const [error, setError] = createSignal("");
  const canSend = () => props.agents.length > 0 || props.hasAgents === true;
  const agentIds = createMemo(() => props.agents.map((agent) => agent.id));
  const draft = createMemo(() => {
    const text = message();
    let end = 0;
    const mentions = roomMentionTokens(text, agentIds()).map(({ agentId, index }) => {
      const before = text.slice(end, index);
      end = index + 1 + roomMentionId(agentId).length;
      return { before, text: text.slice(index, end) };
    });
    return { mentions, tail: text.slice(end) };
  });
  const paintingMentions = () => draft().mentions.length > 0 && !composing();
  const picker = createMentionPicker({
    agents: () => props.agents.map((agent) => ({
      ...agent, token: roomAgentMention(agent), working: props.workingAgentIds?.includes(agent.id),
    })),
    text: message, setText: setMessage, textarea: () => textarea, locked: uploading,
    joinSpace: () => !!props.showMentionButton, onPlaced: () => syncMirror(),
  });
  const { place } = picker;
  function insert(agent: RoomAgentProfile) {
    const start = textarea.selectionStart;
    const prefix = message().slice(0, start);
    place(start, textarea.selectionEnd, (prefix && !/\s$/.test(prefix) ? " " : "") + `@${roomAgentMention(agent)} `);
  }
  props.registerInsert(insert);
  createEffect(() => { if (props.takeFocus?.()) queueMicrotask(() => textarea?.focus()); });
  props.registerReply?.((agent) => {
    if (uploading()) return;
    if (roomMentions(message(), agentIds()).includes(agent.id)) {
      textarea.focus();
      return;
    }
    const prefix = `@${roomAgentMention(agent)} `;
    place(0, 0, prefix, prefix.length + message().length);
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) setFreshMention(prefix.trimEnd());
  });

  function syncMirror() {
    if (!mirror) return;
    mirror.style.setProperty("--scrollbar-width", `${textarea.offsetWidth - textarea.clientWidth}px`);
    mirror.scrollTop = textarea.scrollTop;
    mirror.scrollLeft = textarea.scrollLeft;
  }
  createEffect(() => { draft(); syncMirror(); });
  createEffect(() => {
    if (!canSend() || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncMirror);
    observer.observe(textarea);
    onCleanup(() => observer.disconnect());
  });

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const text = message().trim();
    const files = attachments.pendingFiles();
    if ((!text && !files.length) || sending() || !canSend()) return;
    const fileKey = files.map(({ id }) => id).join(",");
    const previous = unsent.attempt;
    const attempt = previous?.text === text && previous.fileKey === fileKey ? previous : { text, fileKey, id: crypto.randomUUID() };
    unsent.attempt = attempt;
    attachments.setUploadingFiles(true);
    attachments.setUploadError("");
    setError("");
    try {
      await props.onSend(text || "Attached file(s).", attempt.id, files);
      attachments.clearFiles();
      if (message().trim() === text) setMessage("");
      picker.close();
      unsent.attempt = undefined;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not send message.");
    } finally { attachments.setUploadingFiles(false); }
  }

  function keydown(event: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (event.isComposing) return;
    if (picker.keydown(event)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  return <form class="room-comp-wrap" onSubmit={send}>
    <Show when={canSend()} fallback={
      <Show when={props.onAddAgent} fallback={<p class="room-comp-note">Add an agent to start</p>}>
        <Button onClick={props.onAddAgent}>Add an agent to start</Button>
      </Show>
    }>
      <ComposerAttachmentNotices drop={props.drop?.isFileDragActive()} error={error() || attachments.uploadError()} />
      <input type="file" ref={fileInput} hidden multiple accept={FILE_INPUT_ACCEPT} aria-label="Choose attachments"
        disabled={sending()} onChange={(event) => {
          if (!sending() && event.currentTarget.files?.length) attachments.attachFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }} />
      <ComposerSurface files={attachments}
        attachDisabled={sending()} onAttach={() => fileInput.click()}
        tools={<Show when={props.showMentionButton && props.agents.length > 0}>
          <Button variant="ghost" classList={{ "pill-btn": true }} aria-label="Mention an agent" disabled={sending()} onClick={picker.openAtCaret}>
            <Icon name="at-sign" aria-hidden="true" />
          </Button>
        </Show>}
        actions={<>
          <Show when={props.agents.length}><span class="room-comp-hint">Agents reply when you or another agent @mentions them.</span></Show>
          <ComposerSend type="submit" label="Send" disabled={sending() || (!message().trim() && !attachments.pendingFiles().length)} />
        </>}
      >
        <picker.Menu label="Agents in this room" empty={(query) => `No agent named "${query}" in this room`} />
        <div class="room-comp-field" classList={{ "room-comp-painted": paintingMentions() }}>
          <Show when={draft().mentions.length > 0}>
            <div class="room-comp-mirror" ref={mirror} aria-hidden="true">
              <Index each={draft().mentions}>{(mention, index) => <>
                {mention().before}<span class="room-comp-mention"
                  classList={{ "room-comp-mention-fresh": index === 0 && !mention().before && mention().text === freshMention() }}
                  onAnimationEnd={() => setFreshMention("")}>
                  <span class="room-comp-mention-at">@</span>{mention().text.slice(1)}
                </span>
              </>}</Index>{draft().tail}
            </div>
          </Show>
          <textarea ref={textarea} class="input" readOnly={uploading()} aria-label="Message" placeholder={props.placeholder ?? `Message ${props.roomName}`} rows={1} value={message()}
            role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={picker.open()} aria-controls={picker.open() ? picker.listId : undefined}
            aria-activedescendant={picker.activeId()}
            onInput={(event) => {
              const text = event.currentTarget.value;
              if (!text.startsWith(freshMention() + " ")) setFreshMention("");
              setMessage(text);
              picker.sync(event.currentTarget);
            }}
            onPaste={(event) => {
              const files = event.clipboardData?.files;
              if (!files?.length) return;
              event.preventDefault();
              if (!sending()) attachments.attachFiles(files);
            }}
            onScroll={syncMirror}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onClick={(event) => picker.sync(event.currentTarget)}
            onKeyUp={picker.syncAfterKey}
            onBlur={picker.close}
            onKeyDown={keydown} />
        </div>
      </ComposerSurface>
    </Show>
  </form>;
}
