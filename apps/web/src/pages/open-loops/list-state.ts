import type { AnswerValues } from "@mage/shared/types";
import { batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { fetchOpenLoopExchange, type ClosedLoop, type OpenLoop, type OpenLoopExchange, type OpenLoopList } from "../../api/open-loops";
import type { GatewayName } from "../../api/gateway";
import { markRoomRead } from "../../api/rooms";
import { impersonationStatus, refetchImpersonationStatus } from "../../components/ImpersonationBanner";
import { capabilities } from "../../lib/capabilities";
import { markAgentReadAt } from "../../lib/agent-activity";
import { renderMarkdownBlocks } from "../../lib/markdown";
import { refreshRooms } from "../../lib/rooms";
import { closeItem, closeWord, inClosedThreads, reopenItem, sameThread } from "./close";
import { createGatewayReads } from "./gateway-reads";
import { linkLabel, roomOf } from "./linked";
import { createPlaces } from "./places";
import { createReadMarks } from "./read-marks";
import { connect, createDraftFiles, drafts, drop, forgetChoices, keepFiles, patch, post, running, seen, setDrafts, threadKey, unsent, type Draft, type Open, type Section } from "./outbox";
import { refuseStop, type Recipient } from "./reply";

/** The message after a close, an undo or a reopen. */
export type Notice = { text: string; failed?: boolean; undo?: () => void; link?: { label: string; href: string } };
/** A closed row leaves: the items that go, and the row below in the same section. */
export type Leaving = { ids: string[]; next?: string };
/** The items that are done with, and the message. A close has an Undo, a reply has none. */
type Done = { text: string; left: OpenLoop[]; undo?: () => Promise<void>; link?: Notice["link"] };
/** A press on the button of a page: its sentence, and the values of the page. */
export type Press = { button: string; sentence: string; values: AnswerValues };

/** How long a row shows its word, and then how long it takes to collapse. */
const confirmMs = 400;
export const collapseMs = 250;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const moves = () => "animate" in Element.prototype && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A row that a send or a close takes away. It keeps its section and its place until it leaves. */
type Going = Open & {
  close?: boolean;
  /** The rows over it when it started to leave: items with the same date do not change places. */
  above: string[];
  /**
   * `held` only keeps the row in place while a close of its thread runs. The check is full from `pending`, and the
   * word shows from `confirm`.
   */
  phase: "held" | "pending" | "confirm" | "collapse";
  word?: "Sent" | "Closed" | "Handled";
  /** Marks the wait that moves this row on. A later send of the same row starts its own. */
  wait?: object;
  /** The draft as it went out: the box shows it until the row leaves. */
  draft?: Draft;
};
const reason = (error: unknown) => error instanceof Error ? error.message : "";

/** What a second post of an item can change under a page: the question, the page, its reply, the place, the source. */
const version = ({ text, place, source, href }: OpenLoop, { reply }: OpenLoopExchange) =>
  JSON.stringify([text, reply?.text, reply?.message, place.kind, place.room?.id, place.thread?.id,
    source?.url, source?.title, href]);

/**
 * The gateway gives a room plain text only. A drawn block says that the item left the room after the last list read:
 * its page must not go to the room.
 */
const stale = ({ place }: OpenLoop, { reply }: OpenLoopExchange) => !!place.room && !!reply?.text.includes("openui-lang")
  && renderMarkdownBlocks(reply.text, { visualFences: true }).some((block) => block.visual);

async function sendMark(item: OpenLoop, mark: number): Promise<boolean> {
  const { agent, place } = item;
  if (!place.room) return markAgentReadAt(agent.id, place.thread?.id ?? null, mark);
  await markRoomRead({ ...roomOf(item), threadId: place.thread?.id }, mark);
  void refreshRooms();
  return true;
}

/** Only a multi-user gateway has impersonation. There, an unknown status sends no mark. */
const sectionOf = ({ status }: OpenLoop): Section => status === "new" ? "replies" : "waiting";

/** An older linked gateway sends no read state: its loops take no mark. */
const takesMarks = ({ gateway, read }: OpenLoop) => gateway === undefined || read !== undefined;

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
  // The rows that leave. They stay, also when the server no longer lists them.
  const [going, setGoing] = createSignal<ReadonlyMap<string, Going>>(new Map());
  const hold = (id: string, row: Going) => setGoing((current) => new Map(current).set(id, row));
  const release = (ids: string[]) => setGoing((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
  // Closed items, each with its gateway and the number of its last list read that can still name it.
  const [closed, setClosed] = createSignal<ReadonlyMap<string, { gateway: GatewayName; last: number }>>(new Map());
  const [notice, setNotice] = createSignal<Notice>();
  const [announcement, setAnnouncement] = createSignal("");
  const [threadClosed, setThreadClosed] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(() => keepFiles([...going().values()].flatMap(({ draft }) => draft?.files ?? [])));
  onCleanup(() => keepFiles([]));
  const marks = createReadMarks((gateway) => reads.count(gateway));
  const places = createPlaces();
  const listedById = createMemo(() => new Map(list().map((item) => [item.id, item])));
  /** The item of the list, while it waits for me. A held row of a quiet item waits no more. */
  const waitingItem = (id: string) => {
    const item = listedById().get(id);
    return item?.status === "waiting" ? item : undefined;
  };
  /** A row with unsent text, or with a send that runs, stays in its section. */
  const holds = (draft: Draft) => unsent(draft) || !!draft.sending || draft.error !== undefined;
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
  /** The open item of the last list read. A row that shows a block can keep an older one. */
  let latest: OpenLoop | undefined;
  /** The newer version of the open item, while the row shows an older one. */
  const [newer, setNewer] = createSignal<{ item: OpenLoop; data: OpenLoopExchange }>();
  /** The open row draws a block: the person can have chosen something in it. */
  const drawn = () => {
    const row = untrack(open);
    return !!row && row.item.place.kind !== "memory" && !!untrack(exchange).data?.reply?.text.includes("openui-lang");
  };

  const load = async (item: OpenLoop) => {
    const current = ++request;
    const before = requestedAt;
    requestedAt = item.at ?? 0;
    exchangeReading = current;
    exchangeStale = false;
    try {
      const data = await fetchOpenLoopExchange(item);
      if (current !== request || disposed) return;
      // The item changed during the read: this exchange is not of the item that the list has now.
      const listed = latest?.id === item.id ? latest : item;
      if (version(listed, data) !== version(item, data)) {
        exchangeStale = true;
        requestedAt = before;
        return;
      }
      if (stale(item, data)) {
        // One more list read, which tells the place. A failed one leaves the next timed read.
        if (!exchangeFailed) void refresh();
        throw new Error("The list is old");
      }
      exchangeFailed = false;
      if (drawn()) {
        const row = untrack(open)!;
        const next = latest ?? row.item;
        if (version(next, data) !== version(row.item, untrack(exchange).data!)) return void setNewer({ item: next, data });
        batch(() => {
          setNewer(undefined);
          setOpen({ ...row, item: next });
        });
      }
      seen.set(item.id, data);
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
        if (exchangeStale) void load(latest?.id === item.id ? latest : item);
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
      marks.listed(gateway, read);
      places.listed(gateway, items.filter((item) => item.status === "waiting"), read, (item) => !marks.read(item));
      setList(gateway, items);
      setClosesOf(gateway, closed);
      if (gateway === undefined) {
        setQuestionCheck(questionCheck);
        setFailed(false);
      }
      // A held row follows the list to another section. A quiet item stays where it is.
      const listed = (row: Open): Open | undefined => {
        const found = items.find((item) => item.id === row.item.id && item.status !== "working");
        if (!found || found.status === "quiet") return;
        return { item: found, section: sectionOf(found) };
      };
      // A memory loop that left the list is closed: it waits no more. Unsent text keeps its row.
      const gone = ({ item }: Open) => item.gateway === gateway && item.place.kind === "memory"
        && !items.some(({ id }) => id === item.id);
      const still = ({ item, section }: Open): Open => ({ item: { ...item, status: "quiet" }, section });
      setDrafts((current) => new Map([...current].map(([id, draft]) =>
        [id, { ...draft, ...(gone(draft) && holds(draft) ? still(draft) : listed(draft)) }])));
      const row = untrack(open);
      if (row && gone(row) && !untrack(going).has(row.item.id)) {
        const draft = untrack(drafts).get(row.item.id);
        setOpen(draft && holds(draft) ? still(row) : undefined);
        return;
      }
      setKept((current) => new Map([...current].map(([id, row]) => [id, { ...row, ...listed(row) }])));
      const next = row && listed(row);
      if (!next) return;
      const found = next.item;
      // A shown block stays until the exchange tells that nothing under it changed.
      const pinned = drawn();
      latest = found;
      if (!pinned) setOpen(next);
      if (pinned || found.status === "waiting" || found.type === "loop") {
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
    places.forget(gateway);
    setDrafts(others);
    setKept(others);
    setGoing(others);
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
    drafted: () => [...drafts().values()].flatMap(({ item }) => item.gateway ?? []),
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

  // An open loop is read while the page shows. A failed mark goes out again after the next list read.
  createEffect(() => {
    list();
    const id = open()?.item.id;
    if (!id || !visible() || !mayMark()) return;
    untrack(() => {
      // With a newer version, the person saw the shown one.
      const item = waitingItem(id) && (drawn() ? open()!.item : waitingItem(id));
      if (item && takesMarks(item) && !marks.read(item)) void marks.save(item, true).catch(() => {});
    });
  });

  onMount(() => {
    onCleanup(connect({
      answered: (id) => {
        alreadyPages.add(id);
        show({ text: alreadyAnswered });
      },
      sent: (item) => {
        // A list read that runs already can still have the item.
        hide([item]);
        void refresh();
      },
      failed: sendFailed,
    }));
    // The sends that failed while the page was away.
    for (const draft of drafts().values()) if (draft.error !== undefined && !draft.sending) comeBack(draft);
    let burst: ReturnType<typeof setTimeout> | undefined;
    const update = (event: Event) => {
      // The user comes back to the tab: a new visit. The places stay under an open loop.
      if (event.type === "visibilitychange" && !document.hidden && !untrack(open)) places.revisit(reads.count);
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
      ...going(),
      ...(row ? [[row.item.id, row] as const] : []),
    ]);
    // A send that runs takes its row away, also before the gateway has the message.
    for (const [id, draft] of drafts()) if (draft.sending && !going().has(id)) held.delete(id);
    const items = list().filter((item) => item.status === "working"
      || (!closed().has(item.id) && (!drafts().get(item.id)?.sending || going().has(item.id))));
    const waiting: OpenLoop[] = [], replies: OpenLoop[] = [];
    const sections = { waiting, replies };
    const left = new Map(held);
    // A held row keeps its place in the list: items with the same date do not change places.
    for (const item of items) {
      if (item.status === "working") continue;
      const row = left.get(item.id);
      if (row) {
        left.delete(item.id);
        sections[row.section].push(row.item);
      // A quiet item has no row: it is in its agent, its room or the Memory panel.
      } else if (item.status === "waiting" || (item.status === "new" && !((read().get(item.id) ?? -1) >= (item.at ?? 0)))) {
        sections[sectionOf(item)].push(item);
      }
    }
    for (const { item, section } of left.values()) sections[section].push(item);
    waiting.sort(places.compare);
    replies.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    for (const [id, { section, above }] of going()) {
      const ids = sections[section].map((item) => item.id);
      const from = ids.indexOf(id);
      if (from < 0) continue;
      const [row] = sections[section].splice(from, 1);
      const rest = ids.filter((other) => other !== id);
      sections[section].splice(1 + Math.max(-1, ...above.map((other) => rest.indexOf(other))), 0, row!);
    }
    // Newest first.
    const working = items.filter((item) => item.status === "working").sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
    return {
      waiting, replies, working,
      byId: new Map([...waiting, ...replies].map((item) => [item.id, item])),
    };
  });

  const show = (next: Notice) => {
    setNotice(next);
    // The same words twice must be announced twice.
    setAnnouncement("");
    if (!next.failed) queueMicrotask(() => setAnnouncement(next.text));
  };

  /** Switches a waiting loop between read and unread. An open loop is always read: `close` folds it first. */
  const toggleRead = (id: string, close: () => void) => {
    const item = waitingItem(id);
    if (!item || going().has(id) || !mayMark()) return;
    if (!takesMarks(item)) {
      return show({ text: `Update the gateway “${item.gateway}” to mark its items as read.`, failed: true });
    }
    const isOpen = open()?.item.id === id;
    const read = !isOpen && !marks.read(item);
    if (isOpen) close();
    setAnnouncement("");
    queueMicrotask(() => setAnnouncement(`Marked as ${read ? "read" : "unread"}`));
    void marks.save(item, read)
      .catch((error) => show({ text: `Couldn’t mark as ${read ? "read" : "unread"}. ${reason(error)}`, failed: true }));
  };

  const closedElsewhere = (item: OpenLoop) => item.status === "quiet" ? seen.get(item.id) : undefined;

  /** An older version that the row showed goes with its choices. */
  const leaveVersion = () => {
    const next = untrack(newer);
    if (next) forgetChoices(next.item.id);
    latest = undefined;
    setNewer(undefined);
  };

  const openRow = (row: Open | undefined) => {
    batch(() => {
      ++request;
      leaveVersion();
      const kept = row && closedElsewhere(row.item);
      setExchange(kept ? { data: kept } : {});
      setOpen(row);
    });
    if (row && !closedElsewhere(row.item)) void load(row.item);
  };

  const sectionIds = (section: Section) => rows()[section].map((item) => item.id);
  /** A row that starts to leave, with its place. */
  const leavingRow = (item: OpenLoop, section: Section) => {
    const ids = sectionIds(section);
    return { item, section, above: ids.slice(0, Math.max(0, ids.indexOf(item.id))) };
  };
  /** The section where the row of an item shows now. */
  const sectionFor = (item: OpenLoop) =>
    (["waiting", "replies"] as const).find((section) => sectionIds(section).includes(item.id)) ?? sectionOf(item);

  /** The items stay away until a list read that starts from now on. */
  const hide = (items: OpenLoop[]) => setClosed((current) => new Map([...current, ...items.map(({ id, gateway }) =>
    [id, { gateway, last: reads.count(gateway) }] as const)]));

  /** Shows the word on the rows, then collapses them. False when they do not leave any more. */
  const confirm = async (ids: string[], word: Going["word"]) => {
    const token = {};
    const change = (phase: Going["phase"]) => setGoing((current) => new Map([...current].map(([id, row]) =>
      [id, ids.includes(id) ? { ...row, word, phase, wait: token } : row])));
    const stays = () => !disposed && ids.every((id) => going().get(id)?.wait === token);
    change("confirm");
    await wait(confirmMs);
    if (!stays()) return false;
    change("collapse");
    // The full-screen item covers the list: there is nothing to see.
    const covered = full() && ids.includes(open()?.item.id ?? "");
    if (moves() && !covered) await wait(collapseMs);
    return stays();
  };

  /** The closed rows leave. Returns what the page needs to place the focus. */
  const leave = ({ text, left, undo, link }: Done, item: OpenLoop, section: Section, wasOpen?: Open): Leaving => {
    // Without an Undo it is a send: it can still run, and then it keeps the item away.
    const ids = left.map((other) => other.id);
    const before = sectionIds(section);
    const at = before.indexOf(item.id);
    const next = [...before.slice(at + 1), ...before.slice(0, at)].find((id) => !ids.includes(id) && !going().has(id));
    const row = open();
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
      if (undo) hide(left);
      release(ids);
      setKept((current) => new Map([...current].filter(([id]) => !ids.includes(id))));
      if (row && ids.includes(row.item.id)) openRow(undefined);
    });
    show({ text, link, undo: undo && (() => {
      setNotice(undefined);
      void undo().then(() => { if (!disposed) restore(); void refresh(); },
        (error) => show({ text: `Couldn’t undo. ${reason(error)}`, failed: true }));
    }) });
    void refresh();
    return { ids, next };
  };

  /**
   * Undefined when the close failed, already runs, or waited for a send that failed. It gives the word to each row
   * that it takes away, after the gateway.
   */
  const close = async (item: OpenLoop): Promise<(() => Leaving) | undefined> => {
    if (going().has(item.id)) return;
    const thread = threadKey(item);
    const inThread = (other: OpenLoop) => !!thread && threadKey(other) === thread;
    const wasOpen = open()?.item.id === item.id ? open() : undefined;
    const section = wasOpen?.section ?? sectionFor(item);
    // The rows of the thread stay in place: the list can drop them before the close answers.
    const others = [...rows().byId.values()].filter((other) =>
      other.id !== item.id && inThread(other) && !going().has(other.id));
    const mine = [item, ...others].map(({ id }) => id);
    const before = drafts();
    // A draft keeps one object for its files, so the files of now are read here.
    const filesBefore = new Map([...before].map(([id, draft]) => [id, draft.files.pendingFiles()]));
    batch(() => {
      for (const other of others) {
        hold(other.id, { ...leavingRow(other, sectionFor(other)), close: true, phase: "held" });
      }
      hold(item.id, { ...leavingRow(item, section), close: true, phase: "pending" });
    });
    try {
      // The close of the thread takes a row with a send that runs. It waits, and does not close after a failure.
      const sends = running(inThread);
      if (sends.length && !(await Promise.all(sends)).every(Boolean)) return void release(mine);
      const held = [...list().filter((other) => other.status !== "working"), ...rows().byId.values()];
      const done = await closeItem(item, [...new Map(held.map((other) => [other.id, other])).values()]);
      const left = done.left.map(({ id }) => id);
      const leaving = mine.filter((id) => left.includes(id));
      release(mine.filter((id) => !left.includes(id)));
      // The gateway closed them: their unsent text goes now, also when the page goes during the word. The rows
      // that leave show it until then.
      batch(() => {
        setGoing((current) => new Map([...current].map(([id, row]) =>
          [id, leaving.includes(id) ? { ...row, draft: drafts().get(id) } : row])));
        // Not a text or a send of a later visit: this close can end after the page went and came back.
        drop(left.filter((id) => {
          const was = before.get(id), now = drafts().get(id);
          return was?.born === now?.born && was?.text === now?.text && was?.ids === now?.ids && was?.to === now?.to
            && filesBefore.get(id) === now?.files.pendingFiles();
        }));
      });
      if (!await confirm(leaving, done.word)) return;
      // Full screen, Undo opens the item again also after a step to another one. Desktop rows stay as they are.
      return () => leave(done, item, section, full() ? wasOpen : undefined);
    } catch (error) {
      release(mine);
      show({ text: `Couldn’t ${word(item).toLowerCase()}. ${reason(error)}`, failed: true });
      void refresh();
    }
  };

  /** The row that shows a reopened item. A question or a posted loop can stand for a thread without a row. */
  const rowOf = (item: ClosedLoop) => {
    const listed = (lists().get(item.gateway) ?? []).filter(({ id }) => rows().byId.has(id));
    return listed.find(({ id }) => id === item.id) ?? (item.type !== "thread" ? undefined : listed.find((other) =>
      (other.type === "question" || (other.type === "loop" && other.place.kind !== "memory")) && sameThread(item, other)));
  };

  /** Where a reopened item without a row is. */
  const whereIs = ({ type, place, agent, href }: ClosedLoop): Notice => {
    if (place.kind === "memory") return { text: `Reopened in ${agent.name}’s memory`,
      link: { label: "Open memory", href: `/chat/${agent.id}?panel=memory` } };
    if (type === "thread") return { text: "Thread reopened", link: { label: "Open thread", href } };
    // A posted item without a chat has no link of its own.
    return { text: "Reopened. It does not wait for you",
      link: { label: place.kind === "none" ? "Open chat" : linkLabel(place), href } };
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
      // Without a new list, the page cannot tell whether the item has a row.
      if (listed && !found) show(whereIs(item));
      else {
        setAnnouncement("");
        queueMicrotask(() => setAnnouncement("Reopened"));
      }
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
      const agent = draft && unsent(draft) ? draft.agent : item.agent;
      const files = draft?.files ?? createDraftFiles();
      return new Map(current).set(item.id,
        // Unsent content keeps the place where the person started it.
        { ...draft, born: draft?.born ?? {}, item, section, agent, text, files,
          typed: draft && unsent(draft) ? draft.typed : item.place });
    });
  };

  /** A send runs, or a close takes the row away. */
  const locked = (id: string) => !!(going().get(id)?.draft ?? drafts().get(id))?.sending || going().has(id);

  const attach = (item: OpenLoop, added: FileList) => {
    type(item, drafts().get(item.id)?.text ?? "");
    drafts().get(item.id)!.files.attachFiles(added);
  };

  /** A failed row comes back: it opens when no other row is open above phone width. */
  const comeBack = (draft: Draft) => {
    if (!open() && !full()) openRow(draft);
  };

  /** A send failed: its row stops, or comes back. The focus does not move. */
  const sendFailed = (id: string, agent: OpenLoop["agent"], why: string) => {
    const confirming = going().has(id);
    release([id]);
    // The open row shows the reason above its box.
    if (!confirming || open()?.item.id !== id) show({ text: `Couldn’t send to ${agent.name}. ${why}`, failed: true });
    // A row that the link took away does not come back.
    const draft = drafts().get(id);
    if (!confirming && draft) comeBack(draft);
    void refresh();
  };

  /** The items whose press found an answer on the gateway. */
  const alreadyPages = new Set<string>();
  const alreadyAnswered = "Already answered in the chat";

  /**
   * Sends the draft of an item. The row leaves without a wait for the gateway. Undefined when nothing leaves.
   * A `press` sends only its sentence, to the agent of the item. The text and the files of the box leave with the row.
   */
  const send = async (item: OpenLoop, press?: Press): Promise<(() => Leaving) | undefined> => {
    if (press && !locked(item.id)) type(item, drafts().get(item.id)?.text ?? "");
    const draft = drafts().get(item.id);
    const text = press?.sentence ?? draft?.text.trim() ?? "";
    // A close of the thread takes this item too.
    const thread = threadKey(item);
    const files = press ? [] : draft?.files.pendingFiles() ?? [];
    if (!draft || (!text && !files.length) || draft.sending || [...going()].some(([id, row]) =>
      id === item.id || (row.close && !!thread && threadKey(row.item) === thread))) return;
    // Here, before the word: such a text shows its error and never "Sent".
    try {
      refuseStop(text);
    } catch (error) {
      return void patch(item.id, { error: reason(error), button: undefined });
    }
    const to = press ? undefined : draft.to;
    // A private text goes to a room only after one more Send.
    const room = item.place.room;
    if (!press && !to && room && draft.typed && !draft.typed.room) {
      return void patch(item.id, { typed: item.place, button: undefined,
        error: `This question is now in #${room.name}. Send again to post your text there.` });
    }
    const agent = press ? item.agent : to ?? draft.agent;
    // The exchange that the open row shows, unless it can be old.
    const shown = closedElsewhere(item)
      // A shown block always gives its own: a press and a quote go with what the person saw.
      ?? (open()?.item.id === item.id && (drawn() || (!exchangeReading && !exchangeFailed)) ? exchange().data : undefined);
    const section = sectionFor(item);
    batch(() => {
      const snapshot = { ...draft, sending: true, error: undefined };
      hold(item.id, { ...leavingRow(item, section), phase: "confirm", word: "Sent", draft: snapshot });
      alreadyPages.delete(item.id);
      post({ ...draft, item, section, button: press?.button }, { text, files, agent, to, shown, values: press?.values });
    });
    if (!await confirm([item.id], "Sent")) return;
    // A redirect goes to another chat than that of the item.
    const link = item.page && !to && item.place.kind !== "none"
      ? { label: linkLabel(item.place), href: item.href } : undefined;
    return () => leave(alreadyPages.has(item.id) ? { text: alreadyAnswered, left: [item] }
      : { text: `Sent to ${agent.name}`, left: [item], link }, item, section);
  };

  return {
    send,
    draft: (id: string) => going().get(id)?.draft ?? drafts().get(id),
    type,
    attach,
    locked,
    /** The agent of the item brings the normal reply back. */
    pick: (item: OpenLoop, agent: Recipient) => {
      type(item, drafts().get(item.id)?.text ?? "");
      patch(item.id, { to: agent.id === drafts().get(item.id)!.agent.id ? undefined : agent, error: undefined });
    },
    show,
    close,
    closeWord: word,
    going: (id: string) => going().get(id),
    /** Each row of the section collapses, also one below "Show more": the section goes with them. */
    collapses: (section: Section) => {
      const ids = sectionIds(section);
      return ids.length > 0 && ids.every((id) => going().get(id)?.phase === "collapse");
    },
    /** A send of this row failed, and its text waits. */
    failedSend: (id: string) => drafts().get(id)?.error !== undefined && !drafts().get(id)!.sending,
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
    item: (id: string) => rows().byId.get(id),
    /** Undefined on a row that is not a waiting loop. */
    toggleRead,
    unreadFirst: () => places.unreadFirst(rows().waiting),
    markable: (id: string) => {
      const item = waitingItem(id);
      return !!item && takesMarks(item);
    },
    unread: (id: string) => {
      const item = waitingItem(id);
      return item && !marks.read(item);
    },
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
    /** The open row shows an older version of this item. */
    updated: (id: string) => newer()?.item.id === id,
    /** Shows the newer version, with its start values. */
    update: () => {
      const next = newer();
      const row = open();
      if (!next || !row) return;
      leaveVersion();
      // The block of the old version goes first, so the new one starts fresh.
      setExchange({});
      setOpen({ ...row, item: next.item });
      seen.set(next.item.id, next.data);
      setExchange({ data: next.data });
    },
    retry: () => {
      const item = open()?.item;
      if (!item) return;
      setExchange({});
      if (exchangeReading !== request) void load(item);
    },
    toggle: (item: OpenLoop) => {
      const closing = open()?.item.id === item.id;
      batch(() => {
        ++request;
        leaveVersion();
        const kept = closedElsewhere(item);
        setExchange(kept ? { data: kept } : {});
        setOpen(closing ? undefined : { item, section: sectionOf(item) });
      });
      if (!closing && !closedElsewhere(item)) void load(item);
    },
  };
}
