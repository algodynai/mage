import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { ClosedLoop, OpenLoop } from "../api/open-loops";
import { useDurableMode, durableModeSettled } from "../api/durable-mode";
import { createFileDrop } from "../components/chat/file-drop";
import { ThreadWorking } from "../components/chat/ThreadWorking";
import { impersonationStatus } from "../components/ImpersonationBanner";
import { EmptyState } from "../components/ui/EmptyState";
import { Icon } from "../components/ui/Icon";
import { Button } from "../components/ui/Button";
import { collapseMs, createOpenLoops } from "./open-loops/list-state";
import { createKeys } from "./open-loops/keys";
import { createAgents } from "./open-loops/agents";
import { createNewTask } from "./open-loops/new-task";
import { Message } from "./open-loops/Message";
import { ReplyBox } from "./open-loops/ReplyBox";
import { Avatar, Composer, count, Exchange, Links, Place, span, stored, DropForm } from "./open-loops/parts";
import { FullItem } from "./open-loops/FullItem";
import { AwayNote } from "./open-loops/AwayNote";
import { useIsPhone } from "../lib/viewport";
import { PageToolbar } from "../components/PageToolbar";
import "../components/chat/styles/durable-thread-tabs.css";
import "../components/chat/styles/chat-attachments.css";
import "./OpenLoops.css";

type State = ReturnType<typeof createOpenLoops>;
type Section = Parameters<State["collapses"]>[0];
type Agents = ReturnType<typeof createAgents>;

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

/** Empty for a memory loop without a date. */
function age(at: number | undefined, now: number) {
  if (at === undefined) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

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
  const dates = items.flatMap((item) => item.at ?? []);
  const wait = dates.length ? span(Math.min(...dates), now) : undefined;
  return wait ? `${lead}, the oldest for ${wait}.` : lead + ".";
}

/** "Jony is working", "Jony, Pom and Iris are working". */
function workingSentence(names: string[]) {
  const all = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `${all} ${names.length > 1 ? "are" : "is"} working`;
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
  const isPhone = useIsPhone();
  const agents = createAgents();
  // Here, so that a reopened item and a failed send can open the group.
  const [stillOpen, setStillOpen] = createSignal(false);
  // An undone close gives the focus to Back of the full-screen item, else to its row.
  const state = createOpenLoops({ full: isPhone, restored: (id) => {
    const page = document.querySelector(".open-loops");
    if (!page) return;
    const target = page.querySelector<HTMLButtonElement>(".open-loops-back")
      ?? entry(page, id)?.querySelector<HTMLButtonElement>(".open-loops-row");
    target?.focus();
  }, showQuiet: () => setStillOpen(true), answered: agents.answered, unlinked: agents.unlinked });
  const full = () => isPhone() && !!state.openItem();
  const task = createNewTask(agents, state);
  let page!: HTMLDivElement;
  let newButton: HTMLButtonElement | undefined;
  const readOnly = () => impersonationStatus()?.active;
  // A signal: a failed first load replaces the page element.
  const [dropRoot, setDropRoot] = createSignal<HTMLDivElement>();
  /**
   * The one form that takes the files of a drop on `target`: "task", or the ID of the item of a reply.
   * A row that sends or closes takes none.
   */
  const formAt = (target: EventTarget | null) => {
    const open = state.openItem()?.id;
    const row = target instanceof Element ? target.closest<HTMLElement>(".open-loops-item")?.dataset.id : undefined;
    // The full-screen item covers all else. On a list, New task also gets the files of a pointer elsewhere.
    const onRow = row !== undefined && (row === open || !!state.going(row));
    const form = full() ? open : onRow ? row : task.isOpen() ? "task" : open;
    return form === "task" || (form && !state.locked(form)) ? form : undefined;
  };
  const drop = createFileDrop({
    root: dropRoot,
    canAttach: () => (task.isOpen() || !!state.openItem()) && !readOnly(),
    refusal: () => formAt(drop.dragTarget()) === "task" && task.files.uploadingFiles()
      ? "Wait for the current upload to finish before attaching files." : "",
    onFiles: (files) => {
      const form = formAt(drop.dragTarget());
      if (form === "task") task.attach(files);
      else if (form) state.attach(state.item(form) ?? state.openItem()!, files);
    },
    onRefusal: task.files.setUploadError,
  });
  const dropForm = () => drop.isFileDragActive() ? formAt(drop.dragTarget()) : undefined;
  const openTask = () => {
    if (readOnly()) return;
    task.open();
    page.scrollIntoView?.({ block: "start" });
    page.querySelector<HTMLTextAreaElement>(".open-loops-new textarea")?.focus({ preventScroll: true });
  };
  const cancelTask = () => {
    task.close();
    newButton?.focus();
  };
  const sendNewTask = async () => {
    // The box goes away with its focus. A focus that moved elsewhere stays.
    if (await task.send() && newButton?.isConnected && document.activeElement === document.body) newButton.focus();
  };
  createKeys(state, {
    press: (item, button) => press(state, item, button),
    close: (item, page) => void close(state, item, page),
    newTask: openTask,
    cancelTask: () => {
      if (!document.activeElement?.closest(".open-loops-new")) return false;
      cancelTask();
      return true;
    },
  });
  const lead = () => {
    // A partial list must not say that no agent waits.
    if (!state.complete()) return "Reading your agents’ chats";
    // Posted questions wait also without question detection.
    if (state.questionCheck() || state.waitingIds().length) {
      return waitingSentence(state.waitingIds().map((id) => state.item(id)!), state.now());
    }
    const replies = state.replyIds().length;
    return replies ? `${replies} new ${replies === 1 ? "reply" : "replies"}.` : "No new replies.";
  };
  const newTaskButton = () =>
    <Button ref={(button: HTMLButtonElement) => newButton = button} variant="primary" size="md" icon="plus"
      class="open-loops-new-button" title="New task (N)" aria-expanded={task.isOpen()} disabled={readOnly()}
      onClick={() => task.isOpen() ? task.close() : openTask()}>New task</Button>;
  /** Over the list, or in the full-screen item: the list under it takes no input, and a screen reader skips it. */
  const message = () => <>
    <p class="open-loops-sr" role="status">{state.announcement()}</p>
    <Show when={state.notice()} keyed>{(notice) => <Message notice={notice} onDone={state.dismiss} />}</Show>
  </>;
  return <Show when={state.loaded() || !state.failed()} fallback={
    <EmptyState variant="page" icon="inbox" title="Couldn’t load open loops" alert
      actions={[{ label: "Try again", icon: "rotate-cw", onClick: () => void state.refresh() }]} />
  }>
    <DropForm.Provider value={dropForm}>
    <div class="open-loops" ref={(element) => { page = element; setDropRoot(element); }}>
      <Show when={full()} fallback={message()}>
        <FullItem state={state} agents={agents} message={message()} onBack={() => goBack(state, page)}
          onClose={(item) => void close(state, item, page)}
          onSend={(item) => void reply(state, item, page)}
          onStatus={(item) => void askStatus(state, item, page)} />
      </Show>
      <div class="open-loops-column">
        <header class="open-loops-head">
          <div>
            <h1>Open loops</h1>
            <p>{lead()}</p>
            <Show when={!state.questionCheck()}>
              <p>Question detection is off. Set a maintenance model in the gateway config to turn it on.</p>
            </Show>
          </div>
          <Show when={isPhone()} fallback={newTaskButton()}>
            <PageToolbar>
              <div class="open-loops-toolbar">
                <h1 class="shell-toolbar-title">Open loops</h1>
                {newTaskButton()}
              </div>
            </PageToolbar>
          </Show>
        </header>
        <Show when={task.isOpen()}>
          <div class="open-loops-new">
            <Show when={agents.failed()}>
              <p class="open-loops-failure" role="alert">Couldn’t load your agents.</p>
            </Show>
            <ReplyBox agent={task.agent()} agents={agents.list()} name="New task" placeholder="What needs doing?"
              text={task.draft().text} sending={task.draft().sending} error={task.draft().error} readOnly={readOnly()}
              actions={<Button variant="ghost" size="md" onClick={cancelTask}>Cancel</Button>}
              attach={{ files: task.files, add: task.attach, drop: dropForm() === "task", dropText: "Drop files into the new task." }}
              onPick={task.pick} onInput={task.type} onSend={() => void sendNewTask()} onEscape={cancelTask} />
          </div>
        </Show>
        {/* By name, so that a note keeps its button and its focus over the reads. */}
        <For each={state.away().map((away) => away.gateway)}>{(gateway) =>
          <AwayNote away={() => state.away().find((away) => away.gateway === gateway)}
            onRetry={() => state.retryGateway(gateway)} />
        }</For>
        <Show when={state.loaded()} fallback={<Skeleton />}>
          <Waiting state={state} agents={agents} />
          <Replies state={state} agents={agents} />
          <Working state={state} />
          <StillOpen state={state} agents={agents} open={stillOpen()} onOpen={setStillOpen} />
          <ClosedByAgents state={state} onReopen={(item) => void reopen(state, item, page, () => setStillOpen(true))} />
          <p class="open-loops-keys">
            <span><kbd>J</kbd><kbd>K</kbd>Move</span>
            <span><kbd>↵</kbd>Open</span>
            <span><kbd>E</kbd>Close</span>
            <span><kbd>N</kbd>New task</span>
          </p>
        </Show>
      </div>
    </div>
    </DropForm.Provider>
  </Show>;
}

function Detail(props: { state: State; agents: Agents; item: OpenLoop }) {
  const page = () => document.querySelector<HTMLElement>(".open-loops")!;
  return <div class="open-loops-detail">
    <Show when={props.item.place.kind === "memory" && props.state.isQuiet(props.item.id)}>
      <p class="open-loops-memory">From {props.item.agent.name}’s memory, {stored(props.item, props.state.now())}</p>
    </Show>
    <Exchange state={props.state} item={props.item} />
    <Composer state={props.state} agents={props.agents} item={props.item}
      onStatus={() => void askStatus(props.state, props.item, page())}
      onEscape={() => {
        const row = entry(page(), props.item.id)!.querySelector<HTMLButtonElement>(".open-loops-row")!;
        row.focus();
        press(props.state, props.item, row);
      }}
      onSend={() => void reply(props.state, props.item, page())} />
    <Links item={props.item}>
      <button type="button" class="open-loops-link"
        onClick={(event) => void close(props.state, props.item, event.currentTarget.closest<HTMLElement>(".open-loops")!)}>
        <Icon name="check" size={14} aria-hidden="true" />{props.state.closeWord(props.item)}
      </button>
    </Links>
  </div>;
}

const rowButtons = (page: Element) => [...page.querySelectorAll<HTMLButtonElement>(".open-loops-row, .open-loops-group")];

/** After a row left: the next row that stayed, else a group that just appeared, else the row above. */
function focusAfter(page: Element, before: HTMLButtonElement[], button: HTMLButtonElement, options?: FocusOptions) {
  const at = before.indexOf(button);
  const next = before.slice(at + 1).find((other) => other.isConnected)
    ?? rowButtons(page).find((other) => !before.includes(other))
    ?? before.slice(0, at).reverse().find((other) => other.isConnected);
  next?.focus(options);
}

/** Press a row. When the row that closes had the focus and leaves the list, the focus goes to the next row. */
function press(state: State, item: OpenLoop, button: HTMLButtonElement) {
  const page = button.closest(".open-loops")!;
  const before = rowButtons(page);
  const focused = button.closest(".open-loops-item")!.contains(document.activeElement);
  state.toggle(item);
  // The full-screen item takes the focus itself.
  if (phone() && state.isOpen(item.id)) return;
  if (state.isOpen(item.id)) focusOpen(page, item.id);
  else if (focused && button.isConnected) button.focus();
  else if (focused) focusAfter(page, before, button);
}

const phone = () => window.matchMedia("(max-width: 768px)").matches;

/** A row that opens gives the focus to its reply box, else to itself, and comes into view. */
function focusOpen(page: Element, id: string) {
  const row = entry(page, id);
  const target = impersonationStatus()?.active
    ? row?.querySelector<HTMLElement>(".open-loops-row") : row?.querySelector<HTMLElement>("textarea");
  target?.focus({ preventScroll: true });
  row?.scrollIntoView?.({ block: "nearest" });
}

/** Back to the list. The row of the item gets the focus, and the list does not move. */
function goBack(state: State, page: HTMLElement) {
  const item = state.openItem()!;
  const before = rowButtons(page);
  const button = entry(page, item.id)?.querySelector<HTMLButtonElement>(".open-loops-row");
  state.toggle(item);
  if (button?.isConnected) button.focus({ preventScroll: true });
  else if (button) focusAfter(page, before, button, { preventScroll: true });
  // A row below "Show more", or in a closed group: the button that shows it.
  else {
    const hidden = state.isQuiet(item.id) ? ".open-loops-group.still" : ".open-loops-more";
    page.querySelector<HTMLButtonElement>(hidden)?.focus({ preventScroll: true });
  }
}

const entry = (page: Element, id: string) =>
  [...page.querySelectorAll<HTMLElement>(".open-loops-item")].find((item) => item.dataset.id === id);

/** Close one item. The focus goes on to the next row, unless the user moved it elsewhere. */
const close = async (state: State, item: OpenLoop, page: HTMLElement) =>
  leaveRow(state, await state.close(item), item, page);

/** Send the draft of one item. */
const reply = async (state: State, item: OpenLoop, page: HTMLElement) =>
  leaveRow(state, await state.send(item), item, page);

const askStatus = async (state: State, item: OpenLoop, page: HTMLElement) =>
  leaveRow(state, await state.askStatus(item), item, page);

/**
 * Reopen one item of **Closed by agents**. The row that opens gets the focus, as a row that the user opens.
 * With no such row, the focus goes to the next Reopen button, else to the group row, else to the row above.
 */
async function reopen(state: State, item: ClosedLoop, page: HTMLElement, showQuiet: () => void) {
  // By ID: two items can have the same text.
  const rows = () => [...page.querySelectorAll<HTMLElement>(".open-loops-closed li")];
  const ids = rows().map((row) => row.dataset.id);
  const later = ids.slice(ids.indexOf(item.id) + 1);
  const above = rowButtons(page).filter((button) => !button.matches(".agents"));
  const done = await state.reopen(item);
  if (!done || !page.isConnected) return;
  if (done.opened !== undefined) {
    if (state.isQuiet(done.opened)) showQuiet();
    // The full-screen item takes the focus itself.
    if (!phone()) focusOpen(page, done.opened);
    return;
  }
  // A focus that the user moved elsewhere stays.
  const focused = document.activeElement;
  if (focused !== document.body && !focused?.closest(".open-loops-closed")) return;
  (rows().find((row) => later.includes(row.dataset.id))?.querySelector("button")
    ?? page.querySelector<HTMLButtonElement>(".open-loops-group.agents")
    ?? above.reverse().find((button) => button.isConnected))?.focus();
}

function leaveRow(state: State, leave: Awaited<ReturnType<State["close"]>>, item: OpenLoop, page: HTMLElement) {
  if (!leave || !page.isConnected) return;
  const focused = document.activeElement;
  const before = rowButtons(page);
  const button = entry(page, item.id)?.querySelector<HTMLButtonElement>(".open-loops-row");
  const { ids, next, opened } = leave();
  // The full-screen item moves to the next one and keeps the focus.
  if (phone() && state.openItem()) return;
  const stayed = focused && focused !== document.body && focused.isConnected &&
    !ids.includes(focused.closest<HTMLElement>(".open-loops-item")?.dataset.id ?? "");
  if (stayed && !opened) return;
  if (opened && next !== undefined) return focusOpen(page, next);
  const row = next === undefined ? undefined : entry(page, next)?.querySelector<HTMLButtonElement>(".open-loops-row");
  if (row) row.focus();
  else if (button) focusAfter(page, before, button);
}

/** Takes the height of an element to nothing while `leaving`, so that all below it slides up. */
function collapse(element: () => HTMLElement, leaving: () => boolean) {
  // A change of another row must not start the collapse again.
  const active = createMemo(leaving);
  createEffect(() => {
    if (!active()) return;
    const target = element();
    if (!target.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { marginTop, marginBottom } = getComputedStyle(target);
    const animation = target.animate([
      { height: target.offsetHeight + "px", marginTop, marginBottom, opacity: 1, overflow: "hidden" },
      { height: "0px", marginTop: "0px", marginBottom: "0px", opacity: 0, overflow: "hidden" },
    ], { duration: collapseMs, easing: "ease-out", fill: "forwards" });
    // A send that fails stops the row.
    onCleanup(() => animation.cancel());
  });
}

function Row(props: { state: State; agents: Agents; section: Section; id: string }) {
  const isPhone = useIsPhone();
  const quiet = () => props.section === "quiet";
  return <Show when={props.state.item(props.id)}>{(item) => {
    let element!: HTMLLIElement;
    // At phone width, the open item is full screen and its row stays closed: the list keeps its height.
    const expanded = () => !isPhone() && props.state.isOpen(props.id);
    // A memory loop has no chat: its open row keeps the head of the closed row.
    const head = () => !expanded() || item().place.kind === "memory";
    const when = () => {
      const due = item().due;
      return due ? "Due " + dueWords(due, props.state.now()) : age(item().at, props.state.now());
    };
    const going = () => props.state.going(props.id);
    const word = () => {
      if (going()) return going()!.word;
      // An open row shows the reason of a failed send above its box.
      return !expanded() && props.state.failedSend(props.id) ? "Not sent" : undefined;
    };
    collapse(() => element, () => going()?.phase === "collapse" && !props.state.collapses(props.section));
    return <li ref={element} class="open-loops-item" data-id={props.id}
      classList={{ open: expanded() }}>
      <div class="open-loops-entry" classList={{ quiet: quiet(), done: !!going() && going()!.phase !== "held" }}>
      <button type="button" class="open-loops-circle" title={props.state.closeWord(item())}
        aria-label={`${props.state.closeWord(item())}: ${item().text}`}
        onClick={(event) => void close(props.state, item(), event.currentTarget.closest<HTMLElement>(".open-loops")!)}>
        <span><Icon name="check" size={11} aria-hidden="true" /></span>
      </button>
      <button type="button" class="open-loops-row" classList={{ "open-loops-quiet": quiet() }}
        aria-expanded={expanded()} onClick={(event) => press(props.state, item(), event.currentTarget)}>
        <Show when={!quiet()} fallback={<>
          <span class="open-loops-say">{item().text}</span>
          <Show when={!word()} fallback={<span class="open-loops-when open-loops-word" classList={{ unsent: !going() }}>{word()}</span>}>
          <span class="open-loops-when">
            <Show when={!isPhone()}>
              <span>{item().place.kind === "memory" ? "memory" : item().type === "loop" ? "loop" : "thread"}</span>
            </Show>
            <Avatar agent={item().agent} size={18} />
            <span class="open-loops-sr">{item().agent.name}</span>
            <span>{when() || <span class="open-loops-sr">no date</span>}</span>
          </span>
          </Show>
        </>}>
          <Avatar agent={item().agent} size={28} />
          <span class="open-loops-what">
            <Show when={!head()} fallback={<>
              <span class="open-loops-say">{item().text}</span>
              <Place item={item()} name={item().agent.name} />
            </>}>
              <span class="open-loops-name">{item().agent.name}</span>
              <Place item={item()} />
            </Show>
          </span>
          <Show when={!word()} fallback={<span class="open-loops-when open-loops-word" classList={{ unsent: !going() }}>{word()}</span>}>
            <span class="open-loops-when" classList={{ "open-loops-due": !!item().due }}>
              {when() || <span class="open-loops-sr">no date</span>}
            </span>
          </Show>
        </Show>
      </button>
      </div>
      <Show when={expanded()}><Detail state={props.state} agents={props.agents} item={item()} /></Show>
    </li>;
  }}</Show>;
}

/** The questions that a long list shows before "Show more". */
const cap = 10;

function Waiting(props: { state: State; agents: Agents }) {
  const [all, setAll] = createSignal(false);
  const isPhone = useIsPhone();
  const ids = () => props.state.waitingIds();
  // An open row that moves below the cap stays in view, as a row with a failed send.
  const shown = () => all() ? ids() : ids().filter((id, index) =>
    index < cap || (!isPhone() && props.state.isOpen(id)) || props.state.failedSend(id));
  const hidden = () => ids().length - shown().length;
  const hasDue = () => ids().some((id) => props.state.item(id)?.due);
  let section!: HTMLElement;
  collapse(() => section, () => props.state.collapses("waiting"));
  return <Show when={ids().length}>
    <section ref={section} aria-labelledby="open-loops-waiting">
      <div class="open-loops-section-head">
        <h2 id="open-loops-waiting">Waiting for you <span>{ids().length}</span></h2>
        <p>{hasDue() ? "Due first, then longest wait" : "Longest wait first"}</p>
      </div>
      <ul>
        <For each={shown()}>{(id) => <Row state={props.state} agents={props.agents} section="waiting" id={id} />}</For>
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

function Replies(props: { state: State; agents: Agents }) {
  const total = () => props.state.replyIds().length;
  let section!: HTMLElement;
  collapse(() => section, () => props.state.collapses("replies"));
  return <Show when={total()}>
    <section ref={section} aria-labelledby="open-loops-replies">
      <div class="open-loops-section-head">
        <h2 id="open-loops-replies">New replies <span>{total()}</span></h2>
        <Show when={props.state.questionCheck()}><p>Nothing to answer</p></Show>
      </div>
      <ul>
        <For each={props.state.replyIds()}>{(id) => <Row state={props.state} agents={props.agents} section="replies" id={id} />}</For>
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

/** What agents and their memory keepers closed in the last 7 days. The rows take none of J, K and E. */
function ClosedByAgents(props: { state: State; onReopen: (item: ClosedLoop) => void }) {
  const [open, setOpen] = createSignal(false);
  const byId = createMemo(() => new Map(props.state.agentClosed().map((item) => [item.id, item])));
  // By ID, so that a new list keeps each button and its focus.
  const ids = () => [...byId().keys()];
  const total = () => ids().length;
  const missed = () => props.state.agentClosed().filter((item) => item.closed.unanswered).length;
  return <Show when={total()}>
    <section>
      <button type="button" class="open-loops-group agents" aria-expanded={open()} onClick={(event) => {
        setOpen(!open());
        // The row is last: its items open below the fold.
        if (open()) event.currentTarget.nextElementSibling?.scrollIntoView?.({ block: "nearest" });
      }}>
        <b>Closed by agents</b>
        <span class="open-loops-count">{total()}</span>
        <Show when={missed()}><span class="open-loops-note">{missed()} without your answer</span></Show>
        <Chevron />
      </button>
      <Show when={open()}>
        <ul class="open-loops-closed">
          <For each={ids()}>{(id) => <Show when={byId().get(id)}>{(item) => {
            const when = () => {
              const past = span(item().closed.at, props.state.now());
              return past ? past + " ago" : "just now";
            };
            return <li data-id={id}>
              <Avatar agent={item().agent} size={24} />
              <div>
                <p>{item().text}</p>
                <p>
                  Closed by {item().agent.name}{item().closed.by === "keeper" ? "’s memory keeper" : ""} {when()}
                  <Show when={item().closed.unanswered}>, <b>without your answer</b></Show>
                </p>
                <Show when={item().closed.reason}><p>{item().closed.reason}</p></Show>
              </div>
              <Button size="md" aria-label={`Reopen: ${item().text}`} disabled={impersonationStatus()?.active}
                onClick={() => props.onReopen(item())}>Reopen</Button>
            </li>;
          }}</Show>}</For>
        </ul>
      </Show>
    </section>
  </Show>;
}

function StillOpen(props: { state: State; agents: Agents; open: boolean; onOpen: (open: boolean) => void }) {
  const total = () => props.state.quietIds().length;
  const note = () => {
    const loops = props.state.quietIds().map((id) => props.state.item(id)!).filter((item) => item.type === "loop");
    const memory = loops.filter((item) => item.place.kind === "memory").length;
    const posted = loops.length - memory;
    const threads = total() - loops.length;
    return [memory && count(memory, "memory loop"), posted && count(posted, "posted loop"),
      threads && count(threads, "quiet thread")].filter(Boolean).join(", ");
  };
  let section!: HTMLElement;
  collapse(() => section, () => props.state.collapses("quiet"));
  return <Show when={total()}>
    <section ref={section}>
      <button type="button" class="open-loops-group still" aria-expanded={props.open} onClick={() => {
        if (props.open) props.state.closeQuiet();
        props.onOpen(!props.open);
      }}>
        <b>Still open</b>
        <span class="open-loops-count">{total()}</span>
        <span class="open-loops-note">{note()}</span>
        <Chevron />
      </button>
      <Show when={props.open}>
        <ul>
          <For each={props.state.quietIds()}>{(id) => <Row state={props.state} agents={props.agents} section="quiet" id={id} />}</For>
        </ul>
      </Show>
    </section>
  </Show>;
}
