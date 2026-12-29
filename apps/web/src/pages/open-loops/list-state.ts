import { batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { fetchOpenLoopExchange, setOpenLoopHandled, type ClosedLoop, type OpenLoop, type OpenLoopExchange, type OpenLoopList } from "../../api/open-loops";
import type { GatewayName } from "../../api/gateway";
import { markRoomRead } from "../../api/rooms";
import { impersonationStatus, refetchImpersonationStatus } from "../../components/ImpersonationBanner";
import { capabilities } from "../../lib/capabilities";
import { markAgentReadAt } from "../../lib/agent-activity";
import { refreshRooms } from "../../lib/rooms";
import { closeItem, closeWord, inClosedThreads, reopenItem, sameThread } from "./close";
import { createGatewayReads } from "./gateway-reads";
import { roomOf } from "./linked";
import { attempt, sendRedirect, sendReply, type Recipient, type Sending } from "./reply";

type Section = "waiting" | "replies" | "quiet";
/** The open row. It stays in its section also when the server no longer lists it there. */
type Open = { item: OpenLoop; section: Section };
/** The message after a close or an undo. */
export type Notice = { text: string; failed?: boolean; undo?: () => void };
/** A closed row leaves: the items that go, and the row below in the same section. */
export type Leaving = { ids: string[]; next?: string; opened: boolean };
/** The items that are done with, and the message. A close has an Undo, a reply has none. */
type Done = { text: string; left: OpenLoop[]; undo?: () => Promise<void> };
/** The unsent reply to one item. */
export type Draft = Open & Sending & {
  text: string;
  /** The agent of the row when the text started. A room row can change its agent while the user types. */
  agent: OpenLoop["agent"];
  /** Another agent than that of the item: the send starts a new thread with it. */
  to?: Recipient;
};

/** What "Ask for status" sends. */
const statusQuestion = "Where does this stand?";

/** The time that the full check shows before a closed row leaves. */
const closingMs = 220;
const pause = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ? undefined : new Promise<void>((resolve) => setTimeout(resolve, closingMs));
const reason = (error: unknown) => error instanceof Error ? error.message : "";

async function sendMark(item: OpenLoop, mark: number): Promise<boolean> {
  const { agent, place } = item;
  if (!place.room) return markAgentReadAt(agent.id, place.thread?.id ?? null, mark);
  await markRoomRead({ ...roomOf(item), threadId: place.thread?.id }, mark);
  void refreshRooms();
  return true;
}

/** Only a multi-user gateway has impersonation. There, an unknown status sends no mark. */
const sectionOf = ({ status }: OpenLoop): Section =>
  status === "waiting" ? "waiting" : status === "new" ? "replies" : "quiet";

/** How long a thread stays out of Still open after a reply: the run starts after the room post returns. */
const hushMs = 60_000;
const threadKey = ({ agent, place }: OpenLoop) => place.thread && `${place.room?.id ?? agent.id}/${place.thread.id}`;
/** What hides after a reply. A memory loop has no thread, so it hides by its own ID. */
const hushKey = (item: OpenLoop) => item.place.kind === "memory" ? item.id : threadKey(item);

/** A memory loop can have no date. It comes after all dated items. */
const since = ({ at }: OpenLoop) => at ?? Number.MAX_SAFE_INTEGER;

/** The server order of questions: with a due date first, earliest first, then the longest wait. */
const byDue = (a: OpenLoop, b: OpenLoop) =>
  (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99") || since(a) - since(b);

const mayMark = () => !capabilities.multiUser || impersonationStatus()?.active === false;

/**
 * The open loops of the page: the list, the open row with its last exchange, and the read marks.
 * It reads the lists only while the page is open. This gateway keeps the last good one, and a linked gateway
 * that does not answer keeps only the rows that the page holds.
 */
export function createOpenLoops({ full, restored, answered, unlinked }: {
  full: () => boolean; restored: (id: string) => void;
  answered: (gateway: string) => void; unlinked: (gateway: string) => void;
}) {
  // One list for each gateway, this one without a name.
  const [lists, setLists] = createSignal<ReadonlyMap<GatewayName, OpenLoop[]>>(new Map());
  const list = createMemo(() => [...lists()].sort(([a], [b]) => (a ?? "").localeCompare(b ?? "")).flatMap(([, items]) => items));
  const setList = (gateway: GatewayName, items: OpenLoop[]) => setLists((current) => new Map(current).set(gateway, items));
  // What agents closed, as each gateway gave it.
  const [closes, setCloses] = createSignal<ReadonlyMap<GatewayName, ClosedLoop[]>>(new Map());
  const setClosesOf = (gateway: GatewayName, items: ClosedLoop[]) =>
    setCloses((current) => new Map(current).set(gateway, items));
  const agentClosed = createMemo(() => [...closes().values()].flat().sort((a, b) => b.closed.at - a.closed.at));
  const [questionCheck, setQuestionCheck] = createSignal(true);
  const [failed, setFailed] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const [open, setOpen] = createSignal<Open>();
  // The replies that I read in the full-screen item. They stay in their section until the list shows again.
  const [kept, setKept] = createSignal<ReadonlyMap<string, Open>>(new Map());
  const [exchange, setExchange] = createSignal<{ data?: OpenLoopExchange; failed?: boolean }>({});
  // Replies that are read and that the list can still name as new.
  const [read, setRead] = createSignal<ReadonlyMap<string, number>>(new Map());
  const [visible, setVisible] = createSignal(!document.hidden);
  // The rows that a close still runs for. They stay, also when the server no longer lists them.
  const [closing, setClosing] = createSignal<ReadonlyMap<string, Open>>(new Map());
  // Closed items, each with its gateway and the number of its last list read that can still name it.
  const [closed, setClosed] = createSignal<ReadonlyMap<string, { gateway: GatewayName; last: number }>>(new Map());
  const [notice, setNotice] = createSignal<Notice>();
  const [announcement, setAnnouncement] = createSignal("");
  const [threadClosed, setThreadClosed] = createSignal<ReadonlySet<string>>(new Set());
  // One draft for each item, while the page is open.
  const [drafts, setDrafts] = createSignal<ReadonlyMap<string, Draft>>(new Map());
  const patch = (id: string, change: Partial<Draft>) => setDrafts((current) => {
    const draft = current.get(id);
    return draft ? new Map(current).set(id, { ...draft, ...change }) : current;
  });
  /** A row with unsent text, or with a send that runs, stays in its section. */
  const holds = (draft: Draft) => draft.text !== "" || !!draft.sending;
  // The threads that got a reply a moment ago.
  const [hushed, setHushed] = createSignal<ReadonlySet<string>>(new Set());
  const hushTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const hush = (item: OpenLoop) => {
    const key = hushKey(item);
    if (!key) return;
    setHushed((current) => new Set(current).add(key));
    // A later reply in the same thread starts the time again.
    clearTimeout(hushTimers.get(key));
    hushTimers.set(key,
      setTimeout(() => setHushed((current) => new Set([...current].filter((other) => other !== key))), hushMs));
  };
  const word = (item: OpenLoop) => closeWord(item, threadClosed().has(item.id));
  const sent = new Map<string, number>();
  let request = 0;
  /** The age of the list item that the last exchange read was for. */
  let requestedAt = 0;
  /** The exchange request that runs, and whether the list changed since it started. */
  let exchangeReading = 0;
  let exchangeStale = false;
  /** The last exchange read failed: what the row shows can be old. */
  let exchangeFailed = false;
  let disposed = false;

  const load = async (item: OpenLoop) => {
    const current = ++request;
    const before = requestedAt;
    requestedAt = item.at ?? 0;
    exchangeReading = current;
    exchangeStale = false;
    try {
      const data = await fetchOpenLoopExchange(item);
      if (current !== request || disposed) return;
      exchangeFailed = false;
      setExchange({ data });
    } catch {
      if (current !== request || disposed) return;
      // A shown exchange stays, and the next list read tries again.
      exchangeFailed = true;
      requestedAt = before;
      setExchange((shown) => shown.data ? shown : { failed: true });
    } finally {
      if (current === request && !disposed) {
        exchangeReading = 0;
        if (exchangeStale) void load(item);
      }
    }
  };

  /** A list of one gateway. It changes nothing of the items of another one. */
  const apply = (gateway: GatewayName, { items, closed = [], questionCheck }: OpenLoopList, read: number) => {
    const focused = document.activeElement;
    // A row that is drawn again leaves the document, so its item ID is read first.
    const id = focused?.closest<HTMLElement>(".open-loops-item")?.dataset.id;
    batch(() => {
      setClosed((current) => new Map([...current]
        .filter(([, hidden]) => hidden.gateway !== gateway || hidden.last >= read)));
      setList(gateway, items);
      setClosesOf(gateway, closed);
      if (gateway === undefined) {
        setQuestionCheck(questionCheck);
        setFailed(false);
      }
      // A held row follows the list to another section, but a quiet item does not pull it down.
      const listed = (row: Open): Open | undefined => {
        const found = items.find((item) => item.id === row.item.id && item.status !== "working");
        if (!found || (found.status === "quiet" && row.section !== "quiet")) return;
        return { item: found, section: sectionOf(found) };
      };
      // A memory loop that left the list is closed: it waits no more. Unsent text stays, in Still open.
      const gone = ({ item }: Open) => item.gateway === gateway && item.place.kind === "memory"
        && !items.some(({ id }) => id === item.id);
      const still = ({ item }: Open): Open => ({ item: { ...item, status: "quiet" }, section: "quiet" });
      setDrafts((current) => new Map([...current].map(([id, draft]) =>
        [id, { ...draft, ...(gone(draft) && holds(draft) ? still(draft) : listed(draft)) }])));
      const row = untrack(open);
      if (row && gone(row) && !untrack(closing).has(row.item.id)) {
        const draft = untrack(drafts).get(row.item.id);
        setOpen(draft && holds(draft) ? still(row) : undefined);
        return;
      }
      setKept((current) => new Map([...current].map(([id, row]) => [id, { ...row, ...listed(row) }])));
      const next = row && listed(row);
      if (!next) return;
      const found = next.item;
      setOpen(next);
      if (found.status === "waiting" || found.type === "loop") {
        // A repeated question or posted loop keeps its ID and time: only the exchange tells.
        if (exchangeReading === request) exchangeStale = true;
        else void load(found);
      }
      else if ((found.at ?? 0) > requestedAt) void load(found);
    });
    // A row that moves in the list must not lose the keyboard focus.
    if (!(focused instanceof HTMLElement) || document.activeElement === focused) return;
    if (focused.isConnected) focused.focus({ preventScroll: true });
    // In another section the row is drawn again, with a new row button and reply box.
    else if (id) {
      const drawn = [...document.querySelectorAll<HTMLElement>(".open-loops-item")].find((item) => item.dataset.id === id);
      if (focused instanceof HTMLTextAreaElement) {
        const box = drawn?.querySelector("textarea");
        box?.focus({ preventScroll: true });
        box?.setSelectionRange(focused.selectionStart, focused.selectionEnd, focused.selectionDirection ?? undefined);
      } else if (focused.matches(".open-loops-row")) {
        drawn?.querySelector<HTMLElement>(".open-loops-row")?.focus({ preventScroll: true });
      }
    }
  };

  // The gateways whose threads are read now, and whether one more read must follow.
  const checking = new Map<GatewayName, boolean>();
  /** The list does not tell which threads are closed. One read of the threads of a gateway runs at a time. */
  const checkThreads = async (gateway: GatewayName) => {
    if (checking.has(gateway)) return void checking.set(gateway, true);
    checking.set(gateway, false);
    const asked = [...rows().byId.values()].filter((item) => item.gateway === gateway);
    const ids = await inClosedThreads(asked, threadClosed());
    const again = checking.get(gateway);
    checking.delete(gateway);
    if (disposed) return;
    setThreadClosed((current) =>
      new Set([...[...current].filter((id) => !asked.some((item) => item.id === id)), ...ids]));
    if (again) void checkThreads(gateway);
  };

  /** The link to a gateway is gone: it leaves with all its items, also with the held rows. */
  const forget = (gateway: string) => batch(() => {
    const others = <T extends Open>(rows: ReadonlyMap<string, T>) =>
      new Map([...rows].filter(([, row]) => row.item.gateway !== gateway));
    setLists((current) => new Map([...current].filter(([name]) => name !== gateway)));
    setCloses((current) => new Map([...current].filter(([name]) => name !== gateway)));
    setDrafts(others);
    setKept(others);
    setClosing(others);
    if (untrack(open)?.item.gateway === gateway) openRow(undefined);
  });

  const reads = createGatewayReads({
    listed: (gateway, result, read) => {
      apply(gateway, result, read);
      void checkThreads(gateway);
    },
    // The next read repairs the list of this gateway.
    failed: () => setFailed(true),
    silent: (gateway) => batch(() => {
      setList(gateway, []);
      setClosesOf(gateway, []);
    }),
    removed: (gateway) => {
      unlinked(gateway);
      forget(gateway);
    },
    answered,
    done: () => setNow(Date.now()),
  });
  const refresh = () => {
    if (capabilities.multiUser && !impersonationStatus()) void refetchImpersonationStatus();
    reads.refresh();
  };

  const hideRead = (id: string, at: number | undefined) => setRead((current) => {
    const next = new Map(current);
    if (at === undefined) next.delete(id);
    else next.set(id, at);
    return next;
  });

  createEffect(() => {
    const row = open();
    if (!row || !full()) setKept(new Map());
    else if (row.section === "replies") setKept((current) => new Map(current).set(row.item.id, row));
  });

  // An open row marks its conversation when it shows the exchange to the user.
  createEffect(() => {
    list(); // A failed mark goes out again after the next read.
    const item = open()?.item;
    const data = exchange().data;
    if (!item || data?.mark === undefined || !visible() || !mayMark()) return;
    const mark = data.mark;
    if (sent.get(item.id) === mark) return;
    sent.set(item.id, mark);
    untrack(() => {
      hideRead(item.id, data.reply?.at ?? item.at);
      void sendMark(item, mark).catch(() => false).then((saved) => {
        if (disposed) return;
        if (saved) return void refresh();
        // A newer mark of this conversation stands on its own.
        if (sent.get(item.id) !== mark) return;
        sent.delete(item.id);
        hideRead(item.id, undefined);
      });
    });
  });

  onMount(() => {
    let burst: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      setVisible(!document.hidden);
      if (!document.hidden) void refresh();
    };
    const nudge = () => { burst ??= setTimeout(() => { burst = undefined; void refresh(); }, 250); };
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 15_000);
    window.addEventListener("focus", update);
    window.addEventListener("room-activity", nudge);
    document.addEventListener("visibilitychange", update);
    void refresh();
    onCleanup(() => {
      disposed = true;
      reads.stop();
      clearInterval(timer);
      clearTimeout(burst);
      window.removeEventListener("focus", update);
      window.removeEventListener("room-activity", nudge);
      document.removeEventListener("visibilitychange", update);
    });
  });

  const rows = createMemo(() => {
    const row = open();
    const held = new Map<string, Open>([
      ...kept(),
      ...[...drafts()].filter(([, draft]) => holds(draft)),
      ...closing(),
      ...(row ? [[row.item.id, row] as const] : []),
    ]);
    const items = list().filter((item) => item.status === "working" || !closed().has(item.id));
    const waiting: OpenLoop[] = [], replies: OpenLoop[] = [], quiet: OpenLoop[] = [];
    const sections = { waiting, replies, quiet };
    const left = new Map(held);
    // A held row keeps its place in the list: items with the same date do not change places.
    for (const item of items) {
      if (item.status === "working") continue;
      const row = left.get(item.id);
      if (row) {
        left.delete(item.id);
        sections[row.section].push(row.item);
      } else if (item.status === "new" ? !((read().get(item.id) ?? -1) >= (item.at ?? 0))
        // A posted loop is not the thread that got the reply.
        : !(item.status === "quiet" && (item.type === "thread" || item.place.kind === "memory")
          && hushed().has(hushKey(item) ?? ""))) sections[sectionOf(item)].push(item);
    }
    for (const { item, section } of left.values()) sections[section].push(item);
    waiting.sort(byDue);
    replies.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    quiet.sort((a, b) => since(a) - since(b));
    // Newest first.
    const working = items.filter((item) => item.status === "working").sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    return {
      waiting, replies, quiet, working,
      byId: new Map([...waiting, ...replies, ...quiet].map((item) => [item.id, item])),
    };
  });

  const show = (next: Notice) => {
    setNotice(next);
    // The same words twice must be announced twice.
    setAnnouncement("");
    if (!next.failed) queueMicrotask(() => setAnnouncement(next.text));
  };

  const openRow = (row: Open | undefined) => {
    batch(() => {
      ++request;
      setExchange({});
      setOpen(row);
    });
    if (row) void load(row.item);
  };

  const sectionIds = (section: Section) => rows()[section].map((item) => item.id);

  /** The closed rows leave. Returns what the page needs to place the focus. */
  const leave = ({ text, left, undo }: Done, item: OpenLoop, section: Section, wasOpen?: Open): Leaving => {
    const ids = left.map((other) => other.id);
    const before = sectionIds(section);
    const at = before.indexOf(item.id);
    const next = [...before.slice(at + 1), ...before.slice(0, at)].find((id) => !ids.includes(id));
    const nextItem = next === undefined ? undefined : rows().byId.get(next);
    const row = open();
    const opened = row?.item.id === item.id;
    const restore = () => {
      // The link can end while the undo runs: its items do not come back.
      if (item.gateway !== undefined && !reads.linked(item.gateway)) return;
      batch(() => {
        setClosed((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
        for (const gateway of new Set(left.map((other) => other.gateway))) {
          setList(gateway, [...(lists().get(gateway) ?? []).filter((other) => !ids.includes(other.id)),
            ...left.filter((other) => other.gateway === gateway)]);
        }
        const again = wasOpen ?? (row && ids.includes(row.item.id) ? row : undefined);
        if (again) openRow(again);
      });
      show({ text: "Close undone" });
      setNotice(undefined);
      restored(item.id);
    };
    batch(() => {
      setClosed((current) => new Map([...current, ...left.map(({ id, gateway }) =>
        [id, { gateway, last: reads.count(gateway) }] as const)]));
      setClosing((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
      setKept((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
      if (opened) openRow(nextItem && { item: nextItem, section });
      else if (row && ids.includes(row.item.id)) openRow(undefined);
    });
    setDrafts((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
    show({ text, undo: undo && (() => {
      setNotice(undefined);
      void undo().then(() => { if (!disposed) restore(); void refresh(); },
        (error) => show({ text: `Couldn’t undo. ${reason(error)}`, failed: true }));
    }) });
    void refresh();
    return { ids, next, opened };
  };

  /** Undefined when the close failed or already runs. */
  const close = async (item: OpenLoop): Promise<(() => Leaving) | undefined> => {
    // The close of a thread takes all its items, also one with a send that runs.
    const thread = threadKey(item);
    if (closing().has(item.id) || [...drafts()].some(([id, draft]) =>
      draft.sending && (id === item.id || (!!thread && threadKey(draft.item) === thread)))) return;
    const wasOpen = open()?.item.id === item.id ? open() : undefined;
    const section = wasOpen?.section ?? sectionOf(item);
    const held = [...list().filter((other) => other.status !== "working"), ...rows().byId.values()];
    setClosing((current) => new Map([...current, [item.id, { item, section }]]));
    try {
      const [done] = await Promise.all([
        closeItem(item, [...new Map(held.map((other) => [other.id, other])).values()]), pause(),
      ]);
      // Full screen, Undo opens the item again also after a step to another one. Desktop rows stay as they are.
      return disposed ? undefined : () => leave(done, item, section, full() ? wasOpen : undefined);
    } catch (error) {
      setClosing((current) => new Map([...current].filter(([id]) => id !== item.id)));
      show({ text: `Couldn’t ${word(item).toLowerCase()}. ${reason(error)}`, failed: true });
      void refresh();
    }
  };

  /** The row that shows a reopened item. A question or a posted loop can stand for a thread without a row. */
  const rowOf = (item: ClosedLoop) => {
    const listed = (lists().get(item.gateway) ?? []).filter(({ status }) => status !== "working");
    return listed.find(({ id }) => id === item.id) ?? (item.type !== "thread" ? undefined : listed.find((other) =>
      (other.type === "question" || (other.type === "loop" && other.place.kind !== "memory")) && sameThread(item, other)));
  };

  const reopening = new Set<string>();
  /** Undefined when nothing was reopened. `opened` is the ID of the row that opened. */
  const reopen = async (item: ClosedLoop): Promise<{ opened?: string } | undefined> => {
    if (reopening.has(item.id)) return;
    reopening.add(item.id);
    try {
      await reopenItem(item);
      // The reason of a try that failed is no more true.
      setNotice((shown) => shown?.failed ? undefined : shown);
      // A read that runs already can be older than the reopen.
      const listed = await reads.next(item.gateway);
      if (disposed) return;
      // Without a new list the item still leaves: it is open again.
      if (!listed) {
        setClosesOf(item.gateway, (closes().get(item.gateway) ?? []).filter(({ id }) => id !== item.id));
      }
      const found = listed ? rowOf(item) : undefined;
      if (found) openRow({ item: found, section: sectionOf(found) });
      setAnnouncement("");
      queueMicrotask(() => setAnnouncement("Reopened"));
      return { opened: found?.id };
    } catch (error) {
      show({ text: `Couldn’t reopen. ${reason(error)}`, failed: true });
      void refresh();
    } finally {
      reopening.delete(item.id);
    }
  };

  const type = (item: OpenLoop, text: string) => {
    const section = open()?.item.id === item.id ? open()!.section : sectionOf(item);
    setDrafts((current) => {
      const draft = current.get(item.id);
      const agent = draft?.text ? draft.agent : item.agent;
      return new Map(current).set(item.id, { ...draft, item, section, agent, text });
    });
  };

  /**
   * Sends the draft of an item. With `fixed`, that text goes out and the box stays as it is.
   * Undefined when nothing was sent. The send goes on also when the page goes.
   */
  const send = async (item: OpenLoop, fixed?: string): Promise<(() => Leaving) | undefined> => {
    if (fixed && !drafts().has(item.id)) type(item, "");
    const draft = drafts().get(item.id);
    const text = fixed ?? draft?.text.trim();
    // A close of the thread takes this item too.
    const thread = threadKey(item);
    if (!draft || !text || draft.sending || [...closing()].some(([id, row]) =>
      id === item.id || (!!thread && threadKey(row.item) === thread))) return;
    const to = fixed ? undefined : draft.to;
    // A status goes to the agent that the row has now.
    const agent = to ?? (fixed ? item.agent : draft.agent);
    // The exchange that the open row shows, unless it can be old.
    const shown = open()?.item.id === item.id && !exchangeReading && !exchangeFailed ? exchange().data : undefined;
    // The new thread of a posted item without a chat. A redirect has none: its thread is of another agent.
    let started: string | undefined;
    const sent = await attempt(draft, (change) => patch(item.id, change), agent.id, text, (id) => {
      if (to) return sendRedirect({ ...item, agent: draft.agent }, to, text, id, shown);
      if (item.place.kind === "none") started = id;
      return sendReply({ ...item, agent }, text, id, shown);
    });
    if (!sent) {
      if (disposed) return;
      // The open row shows the reason above its box.
      if (open()?.item.id !== item.id) show({ text: `Couldn’t send to ${agent.name}`, failed: true });
      void refresh();
      return;
    }
    if (!disposed && !to) hush(item);
    // The message is sent: a mark that fails is no error. The item can come back at a later read.
    // A redirect leaves the source thread open, so also a quiet item is handled.
    // A handled memory loop is closed: a reply closes only one that waited for me.
    const handled = to || (item.place.kind === "memory" ? item.status === "waiting" : item.type !== "thread");
    if (handled) await setOpenLoopHandled(item, true, started).catch(() => {});
    if (disposed) return;
    // The row can be in another section by now, or gone with its link.
    const row = drafts().get(item.id);
    if (!row) return void show({ text: `Sent to ${agent.name}` });
    return () => leave({ text: `Sent to ${agent.name}`, left: [item] }, item, row.section);
  };

  return {
    send,
    draft: (id: string) => drafts().get(id),
    type,
    askStatus: (item: OpenLoop) => send(item, statusQuestion),
    /** The agent of the item brings the normal reply back. */
    pick: (item: OpenLoop, agent: Recipient) => {
      type(item, drafts().get(item.id)?.text ?? "");
      patch(item.id, { to: agent.id === drafts().get(item.id)!.agent.id ? undefined : agent, error: undefined });
    },
    show,
    close,
    closeWord: word,
    isClosing: (id: string) => closing().has(id),
    openItem: () => open()?.item,
    notice,
    dismiss: () => setNotice(undefined),
    announcement,
    loaded: () => lists().has(undefined),
    /** Each linked gateway answered or failed once. */
    complete: () => lists().has(undefined) && reads.settled(),
    away: reads.away,
    retryGateway: reads.retry,
    failed,
    now,
    refresh,
    questionCheck,
    waitingIds: () => rows().waiting.map((item) => item.id),
    replyIds: () => rows().replies.map((item) => item.id),
    quietIds: () => rows().quiet.map((item) => item.id),
    isQuiet: (id: string) => rows().quiet.some((item) => item.id === id),
    item: (id: string) => rows().byId.get(id),
    working: () => rows().working,
    agentClosed,
    reopen,
    isOpen: (id: string) => open()?.item.id === id,
    /** Where the open item is in its section, and the items before and after it. */
    position: () => {
      const row = open();
      const ids = row ? sectionIds(row.section) : [];
      const at = row ? ids.indexOf(row.item.id) : -1;
      return { at: at + 1, total: ids.length, previous: ids[at - 1], next: ids[at + 1] };
    },
    /** Opens another item of the same section. */
    step: (id: string) => {
      const item = rows().byId.get(id);
      if (item) openRow({ item, section: open()!.section });
    },
    exchange,
    retry: () => {
      const item = open()?.item;
      if (!item) return;
      setExchange({});
      if (exchangeReading !== request) void load(item);
    },
    /** The quiet group closed: its open row must not load or mark from then on. */
    closeQuiet: () => {
      if (open()?.section !== "quiet") return;
      batch(() => {
        ++request;
        setOpen(undefined);
        setExchange({});
      });
    },
    toggle: (item: OpenLoop) => {
      const closing = open()?.item.id === item.id;
      batch(() => {
        ++request;
        setExchange({});
        setOpen(closing ? undefined : { item, section: sectionOf(item) });
      });
      if (!closing) void load(item);
    },
  };
}
