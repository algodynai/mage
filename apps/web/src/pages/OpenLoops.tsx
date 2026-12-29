import { A } from "@solidjs/router";
import { createSignal, For, Show } from "solid-js";
import type { OpenLoop } from "../api/open-loops";
import { useDurableMode, durableModeSettled } from "../api/durable-mode";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { ThreadWorking } from "../components/chat/ThreadWorking";
import { EmptyState } from "../components/ui/EmptyState";
import { Icon } from "../components/ui/Icon";
import { Button } from "../components/ui/Button";
import { renderMarkdownCached } from "../lib/markdown";
import { closeWord } from "./open-loops/close";
import { createOpenLoops } from "./open-loops/list-state";
import { createKeys } from "./open-loops/keys";
import { Message } from "./open-loops/Message";
import "../components/chat/styles/durable-thread-tabs.css";
import "./OpenLoops.css";

type State = ReturnType<typeof createOpenLoops>;

export function OpenLoops() {
  const durable = useDurableMode();
  return <Show when={durable() || !durableModeSettled()} fallback={
    <EmptyState variant="page" icon="inbox" title="Open loops isn’t available"
      actions={[{ label: "Open Settings", href: "/settings/general" }]}>
      Turn on Natural conversations in Settings to use it.
    </EmptyState>
  }>
    <Show when={durable()} fallback={<div class="open-loops"><Skeleton /></div>}>
      <Page />
    </Show>
  </Show>;
}

function age(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;

/** "today", "tomorrow", "Thursday" for the next six days, else "Jan 12". Calendar days of the browser. */
function dueWords(due: string, now: number) {
  const date = new Date(due + "T00:00:00Z");
  const today = new Date(now);
  const days = (date.getTime() - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000;
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return date.toLocaleDateString("en-US",
    { timeZone: "UTC", ...(days > 1 && days < 7 ? { weekday: "long" } : { month: "short", day: "numeric" }) });
}

/** The header line when the gateway checks for questions. */
function waitingSentence(items: OpenLoop[], now: number) {
  if (!items.length) return "No agent is waiting for you.";
  const lead = `${count(items.length, "item")} ${items.length === 1 ? "waits" : "wait"} for your answer`;
  const dues = items.flatMap((item) => item.due ?? []).sort();
  if (dues.length) {
    const first = dues.filter((due) => due === dues[0]).length;
    return `${lead}. ${first} ${first === 1 ? "is" : "are"} due ${dueWords(dues[0]!, now)}.`;
  }
  const minutes = Math.floor((now - Math.min(...items.map((item) => item.at))) / 60_000);
  if (minutes < 1) return lead + ".";
  const wait = minutes < 60 ? count(minutes, "minute")
    : minutes < 24 * 60 ? count(Math.floor(minutes / 60), "hour") : count(Math.floor(minutes / (24 * 60)), "day");
  return `${lead}, the oldest for ${wait}.`;
}

/** "Jony is working", "Jony, Pom and Iris are working". */
function workingSentence(names: string[]) {
  const all = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `${all} ${names.length > 1 ? "are" : "is"} working`;
}

function Avatar(props: { agent: OpenLoop["agent"]; size: number }) {
  return <span class="open-loops-avatar" style={{ "--size": props.size + "px" }} aria-hidden="true">
    <AgentAvatarFill agentId={props.agent.id} avatar={props.agent.avatar} />
  </span>;
}

/** `# room` and `⑂ thread title`, or "Main". With a name, the name comes first. */
function Place(props: { item: OpenLoop; name?: string; separator?: string }) {
  const place = () => props.item.place;
  return <span class="open-loops-place">
    <Show when={props.name}>{(name) =>
      <span>{name()}{place().room ? " in" : ""}{props.separator}</span>
    }</Show>
    <Show when={place().kind === "main" && (!props.name || props.separator)}><span>Main</span></Show>
    <Show when={place().room}>{(room) => <>
      <Icon name="hash" size={13} aria-hidden="true" /><span class="open-loops-loc">{room().name}</span>
    </>}</Show>
    <Show when={place().thread}>{(thread) => <>
      <Icon name="git-branch" size={13} aria-hidden="true" /><span class="open-loops-loc">{thread().title}</span>
    </>}</Show>
  </span>;
}

function Chevron() {
  return <Icon name="chevron-right" size={16} class="open-loops-chevron" aria-hidden="true" />;
}

function Skeleton() {
  return <section class="open-loops-skeleton" aria-busy="true" aria-label="Loading">
    <For each={[62, 48, 70, 54, 40]}>{(width) => <div><i /><i style={{ width: width + "%" }} /></div>}</For>
  </section>;
}

function Page() {
  // An undone close gives its row the focus.
  const state = createOpenLoops({ restored: (id) => {
    const page = document.querySelector(".open-loops");
    if (page) entry(page, id)?.querySelector<HTMLButtonElement>(".open-loops-row")?.focus();
  } });
  createKeys(state, {
    press: (item, button) => press(state, item, button),
    close: (item, page) => void close(state, item, page),
  });
  const lead = () => {
    if (!state.loaded()) return "Reading your agents’ chats";
    if (state.questionCheck()) return waitingSentence(state.waitingIds().map((id) => state.item(id)!), state.now());
    const replies = state.replyIds().length;
    return replies ? `${replies} new ${replies === 1 ? "reply" : "replies"}.` : "No new replies.";
  };
  return <Show when={state.loaded() || !state.failed()} fallback={
    <EmptyState variant="page" icon="inbox" title="Couldn’t load open loops" alert
      actions={[{ label: "Try again", icon: "rotate-cw", onClick: () => void state.refresh() }]} />
  }>
    <div class="open-loops">
      <p class="open-loops-sr" role="status">{state.announcement()}</p>
      <Show when={state.notice()} keyed>{(notice) => <Message notice={notice} onDone={state.dismiss} />}</Show>
      <div class="open-loops-column">
        <header class="open-loops-head">
          <h1>Open loops</h1>
          <p>{lead()}</p>
          <Show when={!state.questionCheck()}>
            <p>Question detection is off. Set a maintenance model in the gateway config to turn it on.</p>
          </Show>
        </header>
        <Show when={state.loaded()} fallback={<Skeleton />}>
          <Waiting state={state} />
          <Replies state={state} />
          <Working state={state} />
          <StillOpen state={state} />
          <p class="open-loops-keys">
            <span><kbd>J</kbd><kbd>K</kbd>Move</span>
            <span><kbd>↵</kbd>Open</span>
            <span><kbd>E</kbd>Close</span>
          </p>
        </Show>
      </div>
    </div>
  </Show>;
}

function linkLabel(kind: OpenLoop["place"]["kind"]) {
  return kind === "main" ? "Open chat" : kind === "room" ? "Open room" : "Open thread";
}

function markdown(text: string) {
  return renderMarkdownCached(text, { filesAsText: true });
}

function Exchange(props: { state: State; item: OpenLoop }) {
  return <div class="open-loops-detail">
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
        <Show when={data().request}>{(request) => <div class="open-loops-request">
          <b>{request().self ? "You" : request().author}</b>
          <div class="open-loops-markdown" innerHTML={markdown(request().text)} />
        </div>}</Show>
        <Show when={data().reply}>{(reply) =>
          <div class="open-loops-markdown open-loops-reply" innerHTML={markdown(reply().text)} />
        }</Show>
      </>}
    </Show>
    <Show when={props.item.type === "question"}>
      <div class="open-loops-markdown open-loops-reply open-loops-question" innerHTML={markdown(props.item.text)} />
    </Show>
    <div class="open-loops-links">
      <A class="open-loops-link" href={props.item.href}>
        {linkLabel(props.item.place.kind)}<Icon name="arrow-up-right" size={14} aria-hidden="true" />
      </A>
      <button type="button" class="open-loops-link"
        onClick={(event) => void close(props.state, props.item, event.currentTarget.closest<HTMLElement>(".open-loops")!)}>
        <Icon name="check" size={14} aria-hidden="true" />{closeWord(props.item)}
      </button>
    </div>
  </div>;
}

const rowButtons = (page: Element) => [...page.querySelectorAll<HTMLButtonElement>(".open-loops-row, .open-loops-group")];

/** After a row left: the next row that stayed, else a group that just appeared, else the row above. */
function focusAfter(page: Element, before: HTMLButtonElement[], button: HTMLButtonElement) {
  const at = before.indexOf(button);
  const next = before.slice(at + 1).find((other) => other.isConnected)
    ?? rowButtons(page).find((other) => !before.includes(other))
    ?? before.slice(0, at).reverse().find((other) => other.isConnected);
  next?.focus();
}

/** Press a row. When the open row leaves the list and had the focus, the focus goes to the next row. */
function press(state: State, item: OpenLoop, button: HTMLButtonElement) {
  const page = button.closest(".open-loops")!;
  const before = rowButtons(page);
  const focused = document.activeElement === button;
  state.toggle(item);
  if (focused && !button.isConnected) focusAfter(page, before, button);
}

const entry = (page: Element, id: string) =>
  [...page.querySelectorAll<HTMLElement>(".open-loops-item")].find((item) => item.dataset.id === id);

/** Close one item. The focus goes on to the next row, unless the user moved it elsewhere. */
async function close(state: State, item: OpenLoop, page: HTMLElement) {
  const leave = await state.close(item);
  if (!leave || !page.isConnected) return;
  const focused = document.activeElement;
  const before = rowButtons(page);
  const button = entry(page, item.id)?.querySelector<HTMLButtonElement>(".open-loops-row");
  const { ids, next, opened } = leave();
  const stayed = focused && focused !== document.body && focused.isConnected &&
    !ids.includes(focused.closest<HTMLElement>(".open-loops-item")?.dataset.id ?? "");
  if (stayed && !opened) return;
  const row = next === undefined ? undefined : entry(page, next)?.querySelector<HTMLButtonElement>(".open-loops-row");
  if (row) row.focus();
  else if (button) focusAfter(page, before, button);
}

function Row(props: { state: State; id: string; quiet?: boolean }) {
  return <Show when={props.state.item(props.id)}>{(item) => {
    const expanded = () => props.state.isOpen(props.id);
    const when = () => {
      const due = item().due;
      return due ? "Due " + dueWords(due, props.state.now()) : age(item().at, props.state.now());
    };
    return <li class="open-loops-item" data-id={props.id}
      classList={{ open: expanded(), "open-loops-question-item": item().type === "question" }}>
      <div class="open-loops-entry" classList={{ quiet: props.quiet, done: props.state.isClosing(props.id) }}>
      <button type="button" class="open-loops-circle" title={closeWord(item())}
        aria-label={`${closeWord(item())}: ${item().text}`}
        onClick={(event) => void close(props.state, item(), event.currentTarget.closest<HTMLElement>(".open-loops")!)}>
        <span><Icon name="check" size={11} aria-hidden="true" /></span>
      </button>
      <button type="button" class="open-loops-row" classList={{ "open-loops-quiet": props.quiet }}
        aria-expanded={expanded()} onClick={(event) => press(props.state, item(), event.currentTarget)}>
        <Show when={!props.quiet} fallback={<>
          <span class="open-loops-say">{item().text}</span>
          <span class="open-loops-when">
            <span>thread</span>
            <Avatar agent={item().agent} size={18} />
            <span class="open-loops-sr">{item().agent.name}</span>
            <span>{when()}</span>
          </span>
        </>}>
          <Avatar agent={item().agent} size={28} />
          <span class="open-loops-what">
            <Show when={expanded()} fallback={<>
              <span class="open-loops-say">{item().text}</span>
              <Place item={item()} name={item().agent.name} />
            </>}>
              <span class="open-loops-name">{item().agent.name}</span>
              <Place item={item()} />
            </Show>
          </span>
          <span class="open-loops-when" classList={{ "open-loops-due": !!item().due }}>{when()}</span>
        </Show>
      </button>
      </div>
      <Show when={expanded()}><Exchange state={props.state} item={item()} /></Show>
    </li>;
  }}</Show>;
}

/** The questions that a long list shows before "Show more". */
const cap = 10;

function Waiting(props: { state: State }) {
  const [all, setAll] = createSignal(false);
  const ids = () => props.state.waitingIds();
  // An open row that moves below the cap stays in view.
  const shown = () => all() ? ids() : ids().filter((id, index) => index < cap || props.state.isOpen(id));
  const hidden = () => ids().length - shown().length;
  const hasDue = () => ids().some((id) => props.state.item(id)?.due);
  return <Show when={ids().length}>
    <section aria-labelledby="open-loops-waiting">
      <div class="open-loops-section-head">
        <h2 id="open-loops-waiting">Waiting for you <span>{ids().length}</span></h2>
        <p>{hasDue() ? "Due first, then longest wait" : "Longest wait first"}</p>
      </div>
      <ul>
        <For each={shown()}>{(id) => <Row state={props.state} id={id} />}</For>
      </ul>
      <Show when={hidden()}>
        <button type="button" class="open-loops-more" onClick={(event) => {
          const section = event.currentTarget.closest("section")!;
          const first = ids().findIndex((id) => !shown().includes(id));
          setAll(true);
          section.querySelectorAll<HTMLButtonElement>(".open-loops-row")[first]?.focus();
        }}>Show {hidden()} more</button>
      </Show>
    </section>
  </Show>;
}

function Replies(props: { state: State }) {
  const total = () => props.state.replyIds().length;
  return <Show when={total()}>
    <section aria-labelledby="open-loops-replies">
      <div class="open-loops-section-head">
        <h2 id="open-loops-replies">New replies <span>{total()}</span></h2>
        <Show when={props.state.questionCheck()}><p>Nothing to answer</p></Show>
      </div>
      <ul>
        <For each={props.state.replyIds()}>{(id) => <Row state={props.state} id={id} />}</For>
      </ul>
    </section>
  </Show>;
}

function Working(props: { state: State }) {
  const [open, setOpen] = createSignal(false);
  const agents = () => [...new Map(props.state.working().map((item) => [item.agent.id, item.agent])).values()];
  return <Show when={agents().length}>
    <section>
      <button type="button" class="open-loops-group" aria-expanded={open()} onClick={() => setOpen(!open())}>
        <span class="open-loops-stack"><For each={agents()}>{(agent) => <Avatar agent={agent} size={24} />}</For></span>
        <span>{workingSentence(agents().map((agent) => agent.name))}</span>
        <ThreadWorking decorative />
        <Chevron />
      </button>
      <Show when={open()}>
        <ul>
          <For each={props.state.working()}>{(item) => <li class="open-loops-line">
            <Avatar agent={item.agent} size={24} />
            <div>
              <p>{item.text}</p>
              <p><Place item={item} name={item.agent.name} separator="," /></p>
            </div>
            <span class="open-loops-when">{age(item.at, props.state.now())}</span>
          </li>}</For>
        </ul>
      </Show>
    </section>
  </Show>;
}

function StillOpen(props: { state: State }) {
  const [open, setOpen] = createSignal(false);
  const count = () => props.state.quietIds().length;
  return <Show when={count()}>
    <section>
      <button type="button" class="open-loops-group" aria-expanded={open()} onClick={() => {
        if (open()) props.state.closeQuiet();
        setOpen(!open());
      }}>
        <b>Still open</b>
        <span class="open-loops-count">{count()}</span>
        <span class="open-loops-note">{count()} quiet {count() === 1 ? "thread" : "threads"}</span>
        <Chevron />
      </button>
      <Show when={open()}>
        <ul>
          <For each={props.state.quietIds()}>{(id) => <Row state={props.state} id={id} quiet />}</For>
        </ul>
      </Show>
    </section>
  </Show>;
}
