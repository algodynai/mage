import { Icon } from "./ui/Icon";
import { Button } from "./ui/Button";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onMount,
  on,
  Show,
  type Accessor,
} from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Modal } from "./ui/Modal";
import { searchGatewayChats, searchSessions } from "../api/chat";
import { getDurableMode } from "../api/durable-mode";
import { fetchGatewayList, rawAgentId } from "../api/gateway";
import { roomHref } from "../api/rooms";
import { API_BASE, apiFetch } from "../api/core";
import type { ChatSearchHit } from "@mage/shared/types";
import type { Agent, SessionSearchResult } from "../api/types";
import { AgentAvatarFill } from "./AgentAvatarFill";
import { searchTime } from "../lib/search-time";

/** A conversation hit, with the linked gateway that answered it. */
type ChatHit = ChatSearchHit & { gateway?: string };
type SearchHit = SessionSearchResult | ChatHit;

// The most hits that one gateway answers.
const CHAT_HIT_LIMIT = 50;
// The limit that room requests of a linked gateway use.
const LINKED_TIMEOUT_MS = 15_000;

function isOlderChat(item: SearchHit): boolean {
  return "sessionId" in item && item.legacy === true && !item.agentId.includes("@");
}

/** What one conversation search run reports as it goes. `undefined` names the local gateway. */
type ChatRun = {
  /** The linked gateways that have not answered. */
  pending: (names: string[]) => void;
  /** The gateways that have more hits than they answered. */
  capped: (gateways: (string | undefined)[]) => void;
  /** The linked gateways that did not answer. */
  failed: (names: string[]) => void;
  hits: (hits: ChatHit[]) => void;
};

/** One request to each gateway. It rejects only when the local gateway fails. */
async function searchChats(query: string, signal: AbortSignal, run: ChatRun) {
  if (!(await getDurableMode()).enabled || signal.aborted) return;
  const pending = new Set<string>();
  const failed: string[] = [];
  const capped: (string | undefined)[] = [];
  const search = async (gateway: string | undefined, limit: AbortSignal) => {
    const result = await searchGatewayChats(gateway, query, limit);
    if (result.capped) {
      // The local gateway is named first, whatever answers first.
      if (gateway === undefined) capped.unshift(gateway);
      else capped.push(gateway);
      run.capped([...capped]);
    }
    run.hits(result.items.map((hit) => ({ ...hit, gateway })));
  };
  const searchLinked = async (name: string) => {
    const limit = new AbortController();
    const stop = () => limit.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => limit.abort(), LINKED_TIMEOUT_MS);
    try {
      await search(name, limit.signal);
    } catch {
      failed.push(name);
      run.failed([...failed]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      pending.delete(name);
      run.pending([...pending]);
    }
  };
  // The local request does not wait for the list of links.
  const [local] = await Promise.allSettled([
    search(undefined, signal),
    fetchGatewayList(signal).then((list) => {
      if (list.state !== "ready") return;
      for (const name of list.names) pending.add(name);
      run.pending([...pending]);
      return Promise.all(list.names.map(searchLinked));
    }),
  ]);
  if (local.status === "rejected") throw local.reason;
}

async function readAgents(signal: AbortSignal): Promise<Agent[]> {
  const response = await apiFetch(`${API_BASE}/agents`, { signal });
  if (!response.ok) throw new Error("Unable to read agents");
  return response.json();
}

export function SearchPalette(props: { onClose: () => void }) {
  const navigate = useNavigate();
  const listId = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [items, setItems] = createSignal<SearchHit[]>([]);
  // The hits of the previous query stay, dimmed, until this one has an answer. Otherwise the dialog collapses on each letter.
  const [stale, setStale] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal(false);
  const [selected, setSelected] = createSignal(0);
  const [retry, setRetry] = createSignal(0);
  const [agents, setAgents] = createSignal<Agent[]>([]);
  const [pending, setPending] = createSignal<string[]>([]);
  const [capped, setCapped] = createSignal<(string | undefined)[]>([]);
  const [failed, setFailed] = createSignal<string[]>([]);
  let inputRef!: HTMLInputElement;
  let touchStart: { x: number; y: number; scrolled: boolean } | undefined;
  const touchStartAt = (event: TouchEvent & { target: Element }) => {
    const touch = event.touches[0];
    if (!touch) return;
    const list = event.target.closest?.(".session-search-results");
    touchStart = {
      x: touch.clientX,
      y: touch.clientY,
      scrolled: (list?.scrollTop ?? 0) > 0,
    };
  };
  const touchEnded = (event: TouchEvent & { target: Element }) => {
    const start = touchStart;
    touchStart = undefined;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const down = touch.clientY - start.y;
    const sideways = Math.abs(touch.clientX - start.x);
    if (down < 72 || down <= sideways * 1.5 || start.scrolled) return;
    props.onClose();
  };
  const olderStart = createMemo(() => {
    const index = items().findIndex(isOlderChat);
    return index < 0 ? items().length : index;
  });
  const agentName = (id: string) => agents().find((agent) => agent.id === id)?.name || id;
  const stillSearching = () => {
    if (!items().length || !pending().length) return "Searching…";
    return `Still searching ${new Intl.ListFormat("en", { type: "conjunction" }).format(pending())}…`;
  };
  let movedSelection = false;
  onMount(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    onCleanup(() => {
      document.body.style.overflow = previous;
    });
  });
  const open = (item: SearchHit) => {
    props.onClose();
    if ("sessionId" in item) {
      const chat = `/chat/${encodeURIComponent(item.agentId)}`;
      const anchor = isOlderChat(item) && item.messageIndex !== undefined
        ? `#legacy-message=${item.messageIndex}` : "";
      navigate(`${chat}?session=${encodeURIComponent(item.sessionId)}${anchor}`);
    } else {
      const page = item.kind === "chat" ? `/chat/${encodeURIComponent(item.agentId)}`
        : roomHref({ id: rawAgentId(item.roomId, item.gateway), gateway: item.gateway });
      const thread = item.threadId === undefined ? "" : `?thread=${encodeURIComponent(item.threadId)}`;
      // The state changes on each open, so that the page goes to the same hit again.
      navigate(`${page}${thread}#m=${encodeURIComponent(item.id)}`, { state: { feedSearch: Date.now() } });
    }
  };
  createEffect(on([() => query().trim(), retry], ([value]) => {
    batch(() => {
      if (!value) setItems([]);
      setStale(items().length > 0);
      setPending([]);
      setCapped([]);
      setFailed([]);
      setError(false);
      setLoading(Boolean(value));
    });
    movedSelection = false;
    if (!value) return;
    let current = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      let chatHits: ChatHit[] = [];
      let sessionHits: SessionSearchResult[] = [];
      const publish = () => {
        if (!current) return;
        const selectedHit = items()[selected()];
        const next = [
          ...chatHits,
          ...sessionHits.filter((hit) => !isOlderChat(hit)),
          ...sessionHits.filter(isOlderChat),
        ];
        if (stale() && !next.length) return;
        batch(() => {
          setStale(false);
          setItems(next);
          setSelected(movedSelection ? Math.max(0, next.indexOf(selectedHit)) : 0);
        });
      };
      void Promise.allSettled([
        searchSessions(value, controller.signal).then((result) => {
          sessionHits = result.items;
          publish();
        }),
        searchChats(value, controller.signal, {
          pending: (names) => current && setPending(names),
          capped: (gateways) => current && setCapped(gateways),
          failed: (names) => current && setFailed(names),
          hits: (result) => {
            chatHits = [...chatHits, ...result].sort((a, b) => b.timestamp - a.timestamp);
            publish();
          },
        }),
        // The rows of session hits show agent names. A failure leaves the IDs.
        readAgents(controller.signal).then((list) => current && setAgents(list), () => {}),
      ]).then(([legacy, chats]) => {
        if (!current) return;
        batch(() => {
          if (stale()) setItems([]);
          setStale(false);
          setLoading(false);
        });
        if (!items().length && (legacy.status === "rejected" || chats.status === "rejected")) {
          setError(true);
        }
      });
    }, 200);
    onCleanup(() => {
      current = false;
      clearTimeout(timer);
      controller.abort();
    });
  }));
  const searchStatus = () => <>
    <Icon name="loader-circle" size={12} aria-hidden="true" />
    <span>{stillSearching()}</span>
  </>;
  const renderOption = (item: SearchHit, index: Accessor<number>) => {
    const time = searchTime("sessionId" in item ? item.lastActivity : item.timestamp);
    return (
      <button
        class="session-search-result"
        id={`${listId}-${index()}`}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={selected() === index()}
        onClick={() => open(item)}
      >
        <span class="session-search-avatar" aria-hidden="true">
          {"kind" in item && item.kind === "room"
            ? "#"
            : <AgentAvatarFill avatar={item.avatar} agentId={item.agentId} />}
        </span>
        <span class="session-search-line">
          <b class="session-search-title">
            {"sessionId" in item
              ? <Highlight text={item.title || item.firstUserMessage || item.sessionId} query={query()} />
              : item.kind === "room" ? item.roomName : item.agentName}
          </b>
          <Show when={"gateway" in item && item.gateway}>
            {(gateway) => <span class="session-search-muted">@{gateway()}</span>}
          </Show>
          <Show when={"kind" in item && item.threadTitle}>
            {(title) => <span class="session-search-muted session-search-thread">· {title()}</span>}
          </Show>
          <Show when={"sessionId" in item ? agentName(item.agentId)
            : item.kind === "room" ? item.sender : item.role === "user" && "You"}>
            {(who) => <span class="session-search-muted">· {who()}</span>}
          </Show>
          <time class="session-search-time" title={time.title}>{time.label}</time>
        </span>
        <Show when={item.snippet}>
          {(snippet) => (
            <span class="session-search-snippet">
              <Highlight text={snippet()} query={query()} />
            </span>
          )}
        </Show>
      </button>
    );
  };
  return (
    <div
      class="session-search"
      onTouchStart={touchStartAt}
      onTouchEnd={touchEnded}
      onTouchCancel={() => { touchStart = undefined; }}
    >
      <Modal title="Search chats" titleHidden onClose={props.onClose} size="lg">
        <div class="session-search-field">
          <Icon name="search" size={18} aria-hidden="true" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Search chats"
            aria-autocomplete="list"
            aria-controls={listId}
            aria-expanded={items().length > 0}
            aria-activedescendant={
              items().length ? `${listId}-${selected()}` : undefined
            }
            placeholder="Search your chats"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (!items().length) return;
              if (stale()) {
                if (event.key === "Enter") event.preventDefault();
                return;
              }
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                movedSelection = true;
                setSelected(
                  (index) =>
                    (index +
                      (event.key === "ArrowDown" ? 1 : items().length - 1)) %
                    items().length
                );
                document
                  .getElementById(`${listId}-${selected()}`)
                  ?.scrollIntoView?.({ block: "nearest" });
              } else if (event.key === "Enter") {
                event.preventDefault();
                open(items()[selected()]);
              }
            }}
          />
          <Show when={query()} fallback={<kbd class="session-search-key session-search-esc">esc</kbd>}>
            <Button
              variant="ghost"
              icon="x"
              aria-label="Clear search"
              tabIndex={-1}
              onClick={() => {
                setQuery("");
                inputRef.focus();
              }}
            >
              {null}
            </Button>
          </Show>
        </div>
        <Show when={error()}>
          <div class="session-search-state session-search-error" role="alert">
            <Icon name="circle-alert" size={16} aria-hidden="true" />
            <span>Couldn’t search your chats.</span>
            <Button variant="ghost" size="sm" onClick={() => setRetry((count) => count + 1)}>Try again</Button>
          </div>
        </Show>
        <Show when={query().trim() && !error() && !items().length}>
          <div class="session-search-state" role="status">
            <Show
              when={loading()}
              fallback={`No chat mentions “${query().trim()}”. Try fewer or different words.`}
            >
              {searchStatus()}
            </Show>
          </div>
        </Show>
        <Show when={!items().length}>
          <For each={failed()}>{(name) => <div class="session-search-state">Could not search {name}.</div>}</For>
        </Show>
        <Show when={items().length}>
          <div
            class="session-search-results"
            classList={{ "session-search-stale": stale() }}
            aria-busy={stale()}
            id={listId}
            role="listbox"
            aria-label="Matching chats"
          >
            <For each={items().slice(0, olderStart())}>{renderOption}</For>
            <Show when={olderStart() < items().length}>
              <div role="group" aria-labelledby={`${listId}-older`}>
                <div class="session-search-group-head">
                  <h2 class="session-search-group-title" id={`${listId}-older`}>Older chats</h2>
                  <span>Before Natural conversations · open read-only</span>
                </div>
                <For each={items().slice(olderStart())}>
                  {(item, index) => renderOption(item, () => olderStart() + index())}
                </For>
              </div>
            </Show>
          </div>
          <div class="session-search-footer">
            {/* In the footer, so that the hits above do not move when a search starts or ends. */}
            <Show when={!loading()} fallback={<div class="session-search-progress" role="status">{searchStatus()}</div>}>
              <span class="session-search-hint"><kbd class="session-search-key">↑</kbd><kbd class="session-search-key">↓</kbd> Move</span>
              <span class="session-search-hint"><kbd class="session-search-key">↵</kbd> Open</span>
              <span class="session-search-hint"><kbd class="session-search-key">esc</kbd> Close</span>
            </Show>
            <For each={failed()}>
              {(name) => <span class="session-search-failed">Could not search {name}.</span>}
            </For>
            <For each={capped()}>
              {(gateway) => (
                <span class="session-search-capped">
                  Showing the {CHAT_HIT_LIMIT} latest matches{gateway === undefined ? "" : ` of ${gateway}`}. Add a word to narrow them.
                </span>
              )}
            </For>
          </div>
        </Show>
      </Modal>
      <style>{`
      .session-search .ui-modal-overlay {
        align-items: flex-start;
        padding: min(12vh, 96px) 16px 16px;
      }
      .session-search .ui-modal {
        display: flex; flex-direction: column; width: min(640px, 100%); max-height: 80dvh;
        overflow: hidden; border: none; border-radius: 14px; background: var(--raised);
        box-shadow: inset 0 0 0 1px var(--line), var(--elev-3);
      }
      .session-search .ui-modal__body { flex: 1; min-height: 0; padding: 0; gap: 0; }
      .session-search-field { display: flex; align-items: center; gap: 12px; flex: none; height: 56px; padding: 0 12px 0 18px; color: var(--ink-faint); }
      .session-search-field > svg { flex: none; }
      .session-search-field input {
        flex: 1; width: 100%; min-width: 0; padding: 0;
        border: none; outline: none; background: transparent; color: var(--ink);
        font: inherit; font-size: 16px; line-height: 24px; caret-color: var(--ink);
      }
      .session-search-field input::placeholder { color: var(--ink-faint); opacity: 1; }
      .session-search-key {
        display: inline-grid; place-items: center; min-width: 20px; height: 20px; padding: 0 5px;
        border-radius: var(--r-sm); background: var(--field); color: var(--ink-muted);
        font: 500 11px/1 var(--font);
      }
      .session-search-esc { margin-right: 6px; }
      .session-search .session-search-field > .ui-button {
        justify-content: center; flex: none; width: 30px; height: 30px; padding: 0; border-radius: var(--r-md);
      }
      .session-search .session-search-field > .ui-button:hover:not(:disabled) { color: var(--ink); }
      .session-search-state {
        display: flex; align-items: center; gap: 8px; flex: none; margin: 0; padding: 14px 18px;
        box-shadow: inset 0 1px 0 var(--line); color: var(--ink-muted); font-size: 14px; line-height: 20px;
      }
      .session-search-state > svg { flex: none; }
      .session-search-error > svg { color: var(--danger); }
      .session-search .session-search-error .ui-button {
        height: auto; padding: 0 2px; color: var(--ink); font-size: inherit; line-height: inherit;
        text-decoration: underline; text-decoration-color: var(--line-control); text-underline-offset: 3px;
      }
      .session-search .session-search-error .ui-button:hover:not(:disabled) { background: transparent; text-decoration-color: var(--ink-muted); }
      .session-search-results {
        flex: 0 1 auto; min-height: 0; max-height: min(56vh, 480px); overflow-y: auto; padding: 6px;
        box-shadow: inset 0 1px 0 var(--line); scrollbar-width: thin;
        scrollbar-color: var(--ink-faint) transparent;
      }
      .session-search-results > * { transition: opacity 120ms ease; }
      /* The delay hides the change when the answer comes quickly. */
      .session-search-stale > * { opacity: .55; transition-delay: 120ms; }
      .session-search-group-head { display: flex; align-items: baseline; gap: 8px; padding: 14px 12px 4px; }
      .session-search-group-title { margin: 0; color: var(--ink-muted); font-size: 12px; line-height: 16px; font-weight: 600; }
      .session-search-group-head span { color: var(--ink-faint); font-size: 12px; line-height: 16px; }
      .session-search-result {
        display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: 2px 12px; width: 100%; padding: 10px 12px;
        border: none; border-radius: var(--r-lg); background: transparent; color: var(--ink);
        font: inherit; text-align: left; cursor: pointer;
      }
      .session-search-result:hover { background: var(--hover); }
      .session-search-result[aria-selected="true"] { background: var(--selected); }
      .session-search-result:active { background: var(--line-control); }
      .session-search-result:focus-visible { outline: 2px solid var(--accent-ink); outline-offset: -2px; }
      .session-search-avatar {
        display: grid; place-items: center; grid-row: span 2; align-self: start; width: 32px; height: 32px; margin-top: 2px;
        border-radius: 50%; overflow: hidden; background: var(--canvas); color: var(--ink-muted); font-size: 16px;
      }
      .session-search-avatar img { width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
      .session-search-line { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-size: 13px; line-height: 18px; }
      .session-search-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink); font-weight: 600; }
      .session-search-muted { color: var(--ink-faint); white-space: nowrap; }
      .session-search-thread { min-width: 0; flex-shrink: 100; overflow: hidden; text-overflow: ellipsis; }
      .session-search-time {
        margin-left: auto; padding-left: 12px; color: var(--ink-faint); font-size: 12px;
        font-variant-numeric: tabular-nums; white-space: nowrap;
      }
      .session-search-snippet {
        grid-column: 2; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
        color: var(--ink-muted); font-size: 14px; line-height: 20px; overflow-wrap: anywhere;
      }
      .session-search mark {
        padding: 0 1px; border-radius: 2px; background: var(--warning-wash); color: var(--ink); font-weight: 500;
      }
      .session-search-footer {
        display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 6px 16px; padding: 10px 18px;
        box-shadow: inset 0 1px 0 var(--line); color: var(--ink-faint); font-size: 12px; line-height: 16px;
      }
      .session-search-hint { display: inline-flex; align-items: center; gap: 4px; }
      .session-search-progress { display: flex; flex: 1; align-items: center; gap: 6px; min-width: 0; height: 20px; }
      .session-search-progress > svg { flex: none; }
      .session-search-progress > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .session-search-capped { margin-left: auto; }
      @media (max-width: 480px) {
        .session-search .ui-modal-overlay { padding: 0; align-items: stretch; }
        .session-search .ui-modal { width: 100%; max-height: none; border-radius: 0; }
        .session-search-results { flex: 1; max-height: none; }
        .session-search-esc, .session-search-hint { display: none; }
        .session-search-footer:not(:has(.session-search-capped, .session-search-failed, .session-search-progress)) { display: none; }
        .session-search-capped { margin-left: 0; }
      }
      .desktop-window .session-search .ui-modal-overlay {
        padding-top: max(min(12vh, 96px), var(--desktop-titlebar-height));
      }
      .desktop-window .session-search .ui-modal {
        max-height: min(80dvh, calc(100dvh - var(--desktop-titlebar-height) - 16px));
      }
      @media (max-width: 480px) {
        .desktop-window .session-search .ui-modal-overlay { padding-top: 0; }
        .desktop-window .session-search .ui-modal { max-height: none; }
        .desktop-window .session-search .ui-modal__body { padding-top: var(--desktop-titlebar-height); }
      }
    `}</style>
    </div>
  );
}

function Highlight(props: { text: string; query: string }) {
  const parts = () => {
    const words = props.query
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    if (!words.length) return [props.text];
    const pattern = words
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    return props.text.split(new RegExp(`(${pattern})`, "gi"));
  };
  return (
    <For each={parts()}>
      {(part, index) => (index() % 2 ? <mark>{part}</mark> : part)}
    </For>
  );
}
