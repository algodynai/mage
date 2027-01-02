import { A } from "@solidjs/router";
import { createContext, Show, useContext, type JSX } from "solid-js";
import type { OpenLoop } from "../../api/open-loops";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { impersonationStatus } from "../../components/ImpersonationBanner";
import { Button } from "../../components/ui/Button";
import { Icon } from "../../components/ui/Icon";
import { MessageBody, type Drawing } from "../../components/chat/MessageBody";
import { createChatAttachmentRuntime } from "../../lib/chat-runtime";
import { renderMarkdownCached } from "../../lib/markdown";
import type { createAgents } from "./agents";
import { linkLabel } from "./linked";
import type { createOpenLoops, Press } from "./list-state";
import type { Answering } from "../../components/chat/drawn-block/open-state";
import { useRequester } from "../../lib/requester";
import { choicesOf, unsent } from "./outbox";
import { ReplyBox } from "./ReplyBox";

/** The parts that the open row of desktop and the full-screen item of a phone share. */

type State = ReturnType<typeof createOpenLoops>;
type Agents = ReturnType<typeof createAgents>;

export const count = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;

/** "5 minutes", "1 hour", "10 days". Nothing below one minute. */
export function span(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return;
  return minutes < 60 ? count(minutes, "minute")
    : minutes < 24 * 60 ? count(Math.floor(minutes / 60), "hour") : count(Math.floor(minutes / (24 * 60)), "day");
}

export function Avatar(props: { agent: OpenLoop["agent"]; size: number }) {
  return <span class="open-loops-avatar" style={{ "--size": props.size + "px" }} aria-hidden="true">
    <AgentAvatarFill agentId={props.agent.id} avatar={props.agent.avatar} />
  </span>;
}

/** `# room` and `⑂ thread title`, "Main", or the source of an item without a chat. With a name, the name comes first. */
export function Place(props: { item: OpenLoop; name?: string; separator?: string }) {
  const place = () => props.item.place;
  if (place().kind === "memory") return <span class="open-loops-place">
    <Icon name="brain" size={13} aria-hidden="true" /><span class="open-loops-loc">{props.item.agent.name}’s memory</span>
  </span>;
  return <span class="open-loops-place">
    <Show when={props.name}>{(name) =>
      <span>{name()}{place().room && !props.item.page ? " in" : ""}{props.separator}</span>
    }</Show>
    <Show when={place().kind === "main" && (!props.name || props.separator)}><span>Main</span></Show>
    <Show when={place().room}>{(room) => <>
      <Icon name="hash" size={13} aria-hidden="true" /><span class="open-loops-loc">{room().name}</span>
    </>}</Show>
    <Show when={place().thread}>{(thread) => <>
      <Icon name="git-branch" size={13} aria-hidden="true" /><span class="open-loops-loc">{thread().title}</span>
    </>}</Show>
    <Show when={place().kind === "none" && props.item.source}>{(source) => <>
      <Icon name="link" size={13} aria-hidden="true" /><span class="open-loops-loc">{source().title ?? new URL(source().url).host}</span>
    </>}</Show>
  </span>;
}

/** When the note of a memory loop was stored, in words. */
export function stored({ at }: OpenLoop, now: number) {
  if (at === undefined) return "no date stored";
  const past = span(at, now);
  return `last updated ${past ? past + " ago" : "just now"}`;
}

function markdown(text: string) {
  return renderMarkdownCached(text, { filesAsText: true });
}

/**
 * My message, the reply or note, then the question. A reply draws its blocks. An item with a page has no request and no
 * second copy of the question: its head has the question.
 */
export function Exchange(props: { state: State; item: OpenLoop; onPress: (press: Press) => void }) {
  const draft = () => props.state.draft(props.item.id);
  const requester = useRequester(() => props.item.gateway);
  const viewerId = () => requester().multiUser ? requester().user?.id : "local";
  /** Only the page of a room reply has a record here: a chat item leaves with its answer. */
  const record = () => props.state.exchange().data?.reply?.answered;
  const answer: Answering = {
    record,
    otherName: () => {
      const by = record()?.by;
      return by && by.id !== viewerId() ? by.name : undefined;
    },
    open: () => !props.state.locked(props.item.id) && !record(),
    pending: () => !!draft()?.sending,
    error: (button) => draft()?.button === button ? draft()!.error : undefined,
    press: (button, sentence, pressed) => props.onPress({ button, sentence, values: pressed }),
    takeFocus: () => false,
  };
  const drawing = (source: () => string): Drawing => ({
    live: false,
    get controls() { return !impersonationStatus()?.active && !props.state.locked(props.item.id); },
    answer,
    get values() { return choicesOf(props.item.id, source()).values; },
    get disclosures() { return choicesOf(props.item.id, source()).disclosures; },
  });
  return <>
    <Show when={props.state.exchange().data} fallback={
      <Show when={props.state.exchange().failed} fallback={
        <div class="open-loops-loading" aria-busy="true" aria-label="Loading"><i /><i /></div>
      }>
        <p class="open-loops-error" role="alert">
          Couldn’t load this exchange. <Button size="sm" onClick={props.state.retry}>Try again</Button>
        </p>
      </Show>
    }>
      {(data) => <>
        <Show when={!props.item.page && data().request}>{(request) => <div class="open-loops-request">
          <b>{request().self ? "You" : request().author}</b>
          <div class="open-loops-markdown" innerHTML={markdown(request().text)} />
        </div>}</Show>
        <Show when={props.state.updated(props.item.id)}>
          <button type="button" class="open-loops-updated" onClick={(event) => {
            // The line goes with its focus: the row, or Back of a phone, takes it.
            const owner = event.currentTarget.closest(".open-loops-item, .open-loops-full")!;
            const target = owner.querySelector<HTMLButtonElement>(".open-loops-row, .open-loops-back")!;
            props.state.update();
            target.focus({ preventScroll: true });
          }}>
            <Icon name="rotate-cw" size={14} aria-hidden="true" />Updated, reopen
          </button>
        </Show>
        <Show when={data().reply}>{(reply) =>
          <Show when={props.item.place.kind !== "memory"} fallback={
            <div class="open-loops-markdown open-loops-reply" innerHTML={markdown(reply().text)} />
          }>
            <MessageBody class="open-loops-markdown open-loops-reply" text={reply().text} options={{ filesAsText: true }}
              drawing={drawing(() => reply().text)} />
          </Show>
        }</Show>
      </>}
    </Show>
    <Show when={props.item.type === "question" && !props.item.page}>
      <div class="open-loops-markdown open-loops-reply open-loops-question" innerHTML={markdown(props.item.text)} />
    </Show>
  </>;
}

/** What a box without a draft shows: no file is ever added to it. */
const noFiles = createChatAttachmentRuntime();

/** The form that gets the files which are dragged over the page: "task", or the ID of an item. */
export const DropForm = createContext<() => string | undefined>(() => undefined);

/** The reply box of an item, with its notice, its error and the agent picker. */
export function Composer(props: {
  state: State; agents: Agents; item: OpenLoop;
  onSend: () => void; onEscape: () => void;
}) {
  const draft = () => props.state.draft(props.item.id);
  const dropForm = useContext(DropForm);
  const own = () => draft() && unsent(draft()!) ? draft()!.agent : props.item.agent;
  const to = () => draft()?.to;
  const agent = () => to() ?? own();
  const memory = () => props.item.place.kind === "memory";
  const locked = () => props.state.locked(props.item.id);
  return <ReplyBox room={to() ? undefined : props.item.place.room?.name}
    agent={agent()} agents={props.agents.with(own(), props.item.gateway)}
    name={`Message to ${agent().name}`}
    placeholder={to() ? `Tell ${agent().name} what to do`
      : props.item.page ? "Or answer in your own words…" : `Reply to ${agent().name}`}
    notice={to() && `Starts a new thread with ${agent().name} and quotes this ${memory() ? "loop" : "message"}.`}
    text={draft()?.text ?? ""} sending={locked()} error={draft()?.button ? undefined : draft()?.error}
    readOnly={impersonationStatus()?.active}
    onEscape={props.onEscape}
    attach={{ files: draft()?.files ?? noFiles, dropText: "Drop files into the reply.",
      add: (files) => props.state.attach(props.item, files), drop: dropForm() === props.item.id }}
    onPick={(other) => props.state.pick(props.item, other)}
    onInput={(text) => props.state.type(props.item, text)}
    onSend={props.onSend} />;
}

/** The last link of an open waiting loop. */
export function MarkUnread(props: { state: State; id: string; onClick: () => void }) {
  return <Show when={props.state.markable(props.id)}>
    <button type="button" class="open-loops-link" disabled={impersonationStatus()?.active} onClick={() => props.onClick()}>
      <span class="open-loops-point" aria-hidden="true" />Mark as unread
    </button>
  </Show>;
}

/** The link to the chat, thread, room or source. `children` come after them. */
export function Links(props: { item: OpenLoop; children?: JSX.Element }) {
  return <div class="open-loops-links">
    <Show when={props.item.place.kind !== "none"}>
      <A class="open-loops-link" href={props.item.href}>
        {linkLabel(props.item.place)}<Icon name="arrow-up-right" size={14} aria-hidden="true" />
      </A>
    </Show>
    <Show when={props.item.source}>{(source) =>
      <a class="open-loops-link open-loops-source" href={source().url} target="_blank" rel="noopener noreferrer">
        <span>Open {source().title ?? "source"}</span><Icon name="arrow-up-right" size={14} aria-hidden="true" />
      </a>
    }</Show>
    {props.children}
  </div>;
}
