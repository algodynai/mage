import { batch, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { fetchOpenLoopExchange, fetchOpenLoops, type OpenLoop, type OpenLoopExchange } from "../../api/open-loops";
import { markRoomRead } from "../../api/rooms";
import { impersonationStatus, refetchImpersonationStatus } from "../../components/ImpersonationBanner";
import { capabilities } from "../../lib/capabilities";
import { markAgentReadAt } from "../../lib/agent-activity";
import { refreshRooms } from "../../lib/rooms";

type Section = "waiting" | "replies" | "quiet";
/** The open row. It stays in its section also when the server no longer lists it there. */
type Open = { item: OpenLoop; section: Section };

async function sendMark({ agent, place }: OpenLoop, mark: number): Promise<boolean> {
  if (!place.room) return markAgentReadAt(agent.id, place.thread?.id ?? null, mark);
  await markRoomRead({ id: place.room.id, threadId: place.thread?.id }, mark);
  void refreshRooms();
  return true;
}

/** Only a multi-user gateway has impersonation. There, an unknown status sends no mark. */
const sectionOf = ({ status }: OpenLoop): Section =>
  status === "waiting" ? "waiting" : status === "new" ? "replies" : "quiet";

/** The server order of questions: with a due date first, earliest first, then the longest wait. */
const byDue = (a: OpenLoop, b: OpenLoop) => (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99") || a.at - b.at;

const mayMark = () => !capabilities.multiUser || impersonationStatus()?.active === false;

/**
 * The open loops of the page: the list, the open row with its last exchange, and the read marks.
 * It reads the list only while the page is open, and keeps the last good one.
 */
export function createOpenLoops() {
  const [list, setList] = createSignal<OpenLoop[]>();
  const [questionCheck, setQuestionCheck] = createSignal(true);
  const [failed, setFailed] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const [open, setOpen] = createSignal<Open>();
  const [exchange, setExchange] = createSignal<{ data?: OpenLoopExchange; failed?: boolean }>({});
  // Replies that are read and that the list can still name as new.
  const [read, setRead] = createSignal<ReadonlyMap<string, number>>(new Map());
  const [visible, setVisible] = createSignal(!document.hidden);
  const sent = new Map<string, number>();
  let request = 0;
  /** The age of the list item that the last exchange read was for. */
  let requestedAt = 0;
  let reading = false;
  let again = false;
  /** The exchange request that runs, and whether the list changed since it started. */
  let exchangeReading = 0;
  let exchangeStale = false;
  let disposed = false;

  const load = async (item: OpenLoop) => {
    const current = ++request;
    const before = requestedAt;
    requestedAt = item.at;
    exchangeReading = current;
    exchangeStale = false;
    try {
      const data = await fetchOpenLoopExchange(item.id);
      if (current === request && !disposed) setExchange({ data });
    } catch {
      if (current !== request || disposed) return;
      // A shown exchange stays, and the next list read tries again.
      requestedAt = before;
      setExchange((shown) => shown.data ? shown : { failed: true });
    } finally {
      if (current === request && !disposed) {
        exchangeReading = 0;
        if (exchangeStale) void load(item);
      }
    }
  };

  const apply = ({ items, questionCheck }: Awaited<ReturnType<typeof fetchOpenLoops>>) => {
    const focused = document.activeElement;
    batch(() => {
      setList(items);
      setQuestionCheck(questionCheck);
      setFailed(false);
      const row = untrack(open);
      const found = row && items.find((item) => item.id === row.item.id && item.status !== "working");
      if (!row || !found) return;
      if (found.status === "waiting") {
        setOpen({ item: found, section: "waiting" });
        // A repeated question keeps its ID, time and text: only the exchange tells.
        if (exchangeReading === request) exchangeStale = true;
        else void load(found);
      }
      else if (found.status === "new") {
        setOpen({ item: found, section: "replies" });
        if (found.at > requestedAt) void load(found);
      } else if (row.section === "quiet") setOpen({ item: found, section: "quiet" });
    });
    // A row that moves in the list must not lose the keyboard focus.
    if (focused instanceof HTMLElement && focused.isConnected && document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  };

  const refresh = async () => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    if (capabilities.multiUser && !impersonationStatus()) void refetchImpersonationStatus();
    try {
      const result = await fetchOpenLoops();
      if (!disposed) apply(result);
    } catch {
      // The next read repairs the list.
      if (!disposed) setFailed(true);
    } finally {
      reading = false;
      setNow(Date.now());
      if (again && !disposed) {
        again = false;
        void refresh();
      }
    }
  };

  const hideRead = (id: string, at: number | undefined) => setRead((current) => {
    const next = new Map(current);
    if (at === undefined) next.delete(id);
    else next.set(id, at);
    return next;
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
      clearInterval(timer);
      clearTimeout(burst);
      window.removeEventListener("focus", update);
      window.removeEventListener("room-activity", nudge);
      document.removeEventListener("visibilitychange", update);
    });
  });

  const rows = createMemo(() => {
    const items = list() ?? [];
    const row = open();
    const others = items.filter((item) => item.id !== row?.item.id || item.status === "working");
    const waiting = others.filter((item) => item.status === "waiting");
    const replies = others.filter((item) => item.status === "new" && !((read().get(item.id) ?? -1) >= item.at));
    const quiet = others.filter((item) => item.status === "quiet");
    if (row?.section === "waiting") waiting.push(row.item);
    if (row?.section === "replies") replies.push(row.item);
    if (row?.section === "quiet") quiet.push(row.item);
    waiting.sort(byDue);
    replies.sort((a, b) => b.at - a.at);
    quiet.sort((a, b) => a.at - b.at);
    return {
      waiting, replies, quiet, working: items.filter((item) => item.status === "working"),
      byId: new Map([...waiting, ...replies, ...quiet].map((item) => [item.id, item])),
    };
  });

  return {
    loaded: () => list() !== undefined,
    failed,
    now,
    refresh,
    questionCheck,
    waitingIds: () => rows().waiting.map((item) => item.id),
    replyIds: () => rows().replies.map((item) => item.id),
    quietIds: () => rows().quiet.map((item) => item.id),
    item: (id: string) => rows().byId.get(id),
    working: () => rows().working,
    isOpen: (id: string) => open()?.item.id === id,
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
