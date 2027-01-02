import { Icon, iconName } from "./ui/Icon";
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
  untrack,
} from "solid-js";
import { A, useLocation, useNavigate } from "@solidjs/router";
import { Modal } from "./ui/Modal";
import { searchGatewayChats, searchSessions } from "../api/chat";
import { getDurableMode, useDurableMode } from "../api/durable-mode";
import { fetchGatewayList, rawAgentId } from "../api/gateway";
import { roomHref } from "../api/rooms";
import { API_BASE, apiFetch } from "../api/core";
import type { ChatSearchHit } from "@mage/shared/types";
import type { Agent, SessionSearchResult } from "../api/types";
import { AgentAvatarFill } from "./AgentAvatarFill";
import { searchTime } from "../lib/search-time";
import { goToResults, recentResults, type PaletteResult } from "./palette/results";
import { createResultSources } from "./palette/sources";
import { rememberArchivedItem } from "../lib/extension-items";
import type { ClosedRow } from "./palette/closed-results";

/** A conversation hit, with the linked gateway that answered it. */
type ChatHit = ChatSearchHit & { gateway?: string };
type SearchHit = SessionSearchResult | ChatHit;

// The most hits that one gateway answers.
const CHAT_HIT_LIMIT = 50;
// The limit that room requests of a linked gateway use.
const LINKED_TIMEOUT_MS = 15_000;
// With more name matches than this and one more, this many show, and then "Show more".
const GO_TO_LIMIT = 5;
const MORE = "more";

const hitKey = (hit: SearchHit) => JSON.stringify("sessionId" in hit ? ["session", hit.agentId, hit.sessionId]
  : ["chat", hit.gateway, hit.kind === "chat" ? hit.agentId : hit.roomId, hit.threadId, hit.id]);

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
  /** The closed threads and archived items whose name matches. */
  closed: (chats: ClosedRow[]) => void;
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
    // An older gateway sends no closed chats.
    run.closed((result.closedChats ?? []).map((chat) => ({ ...chat, gateway })));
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
  /** The row that the person selected. Without one, the first row is selected. */
  const [chosen, setChosen] = createSignal<string>();
  const [expanded, setExpanded] = createSignal(false);
  const [retry, setRetry] = createSignal(0);
  const [agents, setAgents] = createSignal<Agent[]>([]);
  const [pending, setPending] = createSignal<string[]>([]);
  const [capped, setCapped] = createSignal<(string | undefined)[]>([]);
  const [failed, setFailed] = createSignal<string[]>([]);
  const [closed, setClosed] = createSignal<ClosedRow[]>([]);
  let inputRef!: HTMLInputElement;
  let listRef: HTMLDivElement | undefined;
  const location = useLocation();
  // With Natural conversations off, the sidebar lists sessions, so no source starts.
  const durable = useDurableMode();
  const sources = createMemo(() => durable() ? untrack(() => createResultSources(location, () => props.onClose(), closed)) : []);
  const typed = () => query().trim();
  const recent = createMemo(() => typed() ? [] : recentResults(sources()));
  const goTo = createMemo(() => typed() ? goToResults(sources(), typed()) : []);
  const goToShown = createMemo(() => expanded() || goTo().length <= GO_TO_LIMIT + 1 ? goTo() : goTo().slice(0, GO_TO_LIMIT));
  const held = () => goTo().length - goToShown().length;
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
  const results = () => typed() ? goToShown() : recent();
  /** The keys of all rows, in their order. */
  const rows = createMemo(() => [
    ...results().map((result) => result.key),
    ...(held() ? [MORE] : []),
    ...items().map(hitKey),
  ]);
  const selected = () => {
    const key = chosen();
    return key !== undefined && rows().includes(key) ? key : rows()[0];
  };
  const optionId = (key: string) => `${listId}-${rows().indexOf(key)}`;
  // A newer match can push the selected row past the limit. The row stays, so the rest opens.
  createEffect(() => {
    if (goTo().findIndex((result) => result.key === chosen()) >= goToShown().length) setExpanded(true);
  });
  const showMore = () => {
    const next = goTo()[GO_TO_LIMIT]?.key;
    batch(() => {
      setExpanded(true);
      setChosen(next);
    });
  };
  const agentName = (id: string) => agents().find((agent) => agent.id === id)?.name || id;
  const stillSearching = () => {
    if (!items().length || !pending().length) return durable() ? "Searching messages…" : "Searching…";
    return `Still searching ${new Intl.ListFormat("en", { type: "conjunction" }).format(pending())}…`;
  };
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
      if (item.kind === "chat" && item.item?.archived && item.threadId !== undefined) {
        rememberArchivedItem({ gateway: item.gateway, agentId: item.agentId, threadId: item.threadId }, item.item);
      }
      const page = item.kind === "chat" ? `/chat/${encodeURIComponent(item.agentId)}`
        : roomHref({ id: rawAgentId(item.roomId, item.gateway), gateway: item.gateway });
      const thread = item.threadId === undefined ? "" : `?thread=${encodeURIComponent(item.threadId)}`;
      // The state changes on each open, so that the page goes to the same hit again.
      navigate(`${page}${thread}#m=${encodeURIComponent(item.id)}`, { state: { feedSearch: Date.now() } });
    }
  };
  /** Closed rows show above other rows, so new ones leave the selection where it is. A stale hit is not held. */
  const showClosed = (chats: ClosedRow[]) => {
    const first = selected();
    const kept = goTo().some((result) => result.key === first)
      || (!stale() && items().some((hit) => hitKey(hit) === first));
    if (kept && chats.some((chat) => !closed().includes(chat))) setChosen(first);
    setClosed(chats);
  };
  createEffect(on([() => query().trim(), retry], ([value]) => {
    batch(() => {
      if (!value) {
        setItems([]);
        setClosed([]);
      }
      setStale(items().length > 0);
      setPending([]);
      setCapped([]);
      setFailed([]);
      setError(false);
      setLoading(Boolean(value));
    });
    if (!value) return;
    let current = true;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      let chatHits: ChatHit[] = [];
      let sessionHits: SessionSearchResult[] = [];
      let closedChats: ClosedRow[] = [];
      const publish = () => {
        if (!current) return;
        const next = [
          ...chatHits,
          ...sessionHits.filter((hit) => !isOlderChat(hit)),
          ...sessionHits.filter(isOlderChat),
        ];
        if (stale() && !next.length && !closedChats.length) return;
        batch(() => {
          showClosed(closedChats);
          setStale(false);
          setItems(next);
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
          closed: (chats) => { closedChats = [...closedChats, ...chats]; },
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
          showClosed(closedChats);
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
  // A new query selects the first row and closes "Show more".
  createEffect(on(typed, () => {
    batch(() => {
      setChosen(undefined);
      setExpanded(false);
    });
    if (listRef) listRef.scrollTop = 0;
  }, { defer: true }));
  const move = (by: 1 | -1) => {
    const all = rows();
    const next = all[(all.indexOf(selected()!) + by + all.length) % all.length]!;
    setChosen(next);
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: "nearest" });
  };
  const openSelected = () => {
    const key = selected()!;
    const hit = items().find((item) => hitKey(item) === key);
    // A result and "Show more" open with a click on the row, so that a link does what its own click does.
    if (!hit) document.getElementById(optionId(key))?.click();
    else if (!stale()) open(hit);
  };
  const searchStatus = () => <>
    <Icon name="loader-circle" size={12} aria-hidden="true" />
    <span>{stillSearching()}</span>
  </>;
  const renderResult = (result: PaletteResult) => {
    const time = () => result.at === undefined ? undefined : searchTime(result.at);
    const face = () => {
      const value = result.face;
      if (value === "hash") return <span class="session-search-sign">#</span>;
      if ("icon" in value) return <span class="session-search-sign"><Icon name={value.icon} aria-hidden="true" /></span>;
      return <span class="session-search-portrait">{value.avatar()}</span>;
    };
    return (
      <A
        class="session-search-result session-search-go"
        classList={{ "session-search-large": result.large, "session-search-unread": result.unread }}
        activeClass="route-active"
        inactiveClass=""
        id={optionId(result.key)}
        href={result.href}
        title={result.title}
        draggable={false}
        role="option"
        tabIndex={-1}
        aria-selected={selected() === result.key}
        onClick={(event: MouseEvent) => result.onClick?.(event)}
      >
        <span class="session-search-face" aria-hidden="true">{face()}</span>
        <span class="session-search-go-line">
          <span class="session-search-name">{result.name}</span>
          <span class="session-search-what">{result.gateway ? `@${result.gateway} · ` : ""}{result.what}</span>
        </span>
        <span class="session-search-end">
          <Show when={result.unread}>
            <span class="session-search-dot" role="img" aria-label={result.needsYou ? "Needs you" : "Unread"} />
          </Show>
          <Show when={time()}>{(value) => <time title={value().title}>{value().label}</time>}</Show>
        </span>
      </A>
    );
  };
  const renderOption = (item: SearchHit) => {
    const time = searchTime("sessionId" in item ? item.lastActivity : item.timestamp);
    // A hit of the chat of an item, such as a project, shows as the item and not as a thread of an agent.
    const chatItem = "kind" in item ? item.item : undefined;
    return (
      <button
        class="session-search-result"
        id={optionId(hitKey(item))}
        type="button"
        role="option"
        tabIndex={-1}
        aria-selected={selected() === hitKey(item)}
        onClick={() => open(item)}
      >
        <span class="session-search-avatar" aria-hidden="true">
          {chatItem ? <Icon name={iconName(chatItem.type.icon)} aria-hidden="true" />
            : "kind" in item && item.kind === "room"
            ? "#"
            : <AgentAvatarFill avatar={item.avatar} agentId={item.agentId} />}
        </span>
        <span class="session-search-line">
          <b class="session-search-title">
            {"sessionId" in item
              ? <Highlight text={item.title || item.firstUserMessage || item.sessionId} query={query()} />
              : item.kind === "room" ? item.roomName : chatItem?.title ?? item.agentName}
          </b>
          <Show when={"gateway" in item && item.gateway}>
            {(gateway) => <span class="session-search-muted">@{gateway()}</span>}
          </Show>
          <Show when={!chatItem && "kind" in item && item.threadTitle}>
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
      classList={{ "session-search-palette": durable() }}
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
            aria-expanded={rows().length > 0}
            aria-activedescendant={rows().length ? optionId(selected()!) : undefined}
            placeholder={durable() ? "Go to a chat or search messages" : "Search your chats"}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (!rows().length || event.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                move(event.key === "ArrowDown" ? 1 : -1);
              } else if (event.key === "Enter") {
                event.preventDefault();
                openSelected();
              }
            }}
          />
          <Show when={query()} fallback={<>
            <kbd class="session-search-key session-search-esc">esc</kbd>
            <Button variant="ghost" icon="x" class="session-search-shut" aria-label="Close" tabIndex={-1} onClick={props.onClose}>
              {null}
            </Button>
          </>}>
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
        <Show when={typed() && !error() && !rows().length}>
          <div class="session-search-state" role="status">
            <Show
              when={loading()}
              fallback={durable()
                ? `No chat or message matches “${typed()}”. Try fewer or different words.`
                : `No chat mentions “${typed()}”. Try fewer or different words.`}
            >
              {searchStatus()}
            </Show>
          </div>
        </Show>
        <Show when={!rows().length}>
          <For each={failed()}>{(name) => <div class="session-search-state">Could not search {name}.</div>}</For>
        </Show>
        <Show when={rows().length}>
          <div
            ref={listRef}
            class="session-search-results"
            aria-busy={stale()}
            id={listId}
            role="listbox"
            aria-label={!durable() ? "Matching chats" : typed() ? "Results" : "Recent"}
          >
            <Show when={typed()} fallback={<For each={recent()}>{renderResult}</For>}>
              <Show when={goTo().length}>
                <div role="group" aria-labelledby={`${listId}-go`}>
                  <div class="session-search-group-head">
                    <h2 class="session-search-group-title" id={`${listId}-go`}>Go to</h2>
                  </div>
                  <For each={goToShown()}>{renderResult}</For>
                  <Show when={held()}>
                    <button
                      class="session-search-result session-search-more"
                      id={optionId(MORE)}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={selected() === MORE}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={showMore}
                    >
                      <span>Show {held()} more</span>
                    </button>
                  </Show>
                </div>
              </Show>
            </Show>
            <Show when={items().length}>
              <div class="session-search-hits" classList={{ "session-search-stale": stale() }} role="presentation">
                <Show when={olderStart()}>
                  <Show when={durable()} fallback={<For each={items().slice(0, olderStart())}>{renderOption}</For>}>
                    <div role="group" aria-labelledby={`${listId}-messages`}>
                      <div class="session-search-group-head">
                        <h2 class="session-search-group-title" id={`${listId}-messages`}>Messages</h2>
                      </div>
                      <For each={items().slice(0, olderStart())}>{renderOption}</For>
                    </div>
                  </Show>
                </Show>
                <Show when={olderStart() < items().length}>
                  <div role="group" aria-labelledby={`${listId}-older`}>
                    <div class="session-search-group-head">
                      <h2 class="session-search-group-title" id={`${listId}-older`}>Older chats</h2>
                      <span>Before Natural conversations · open read-only</span>
                    </div>
                    <For each={items().slice(olderStart())}>{renderOption}</For>
                  </div>
                </Show>
              </div>
            </Show>
          </div>
        </Show>
        <Show when={error()}>
          <div class="session-search-state session-search-error" role="alert">
            <Icon name="circle-alert" size={16} aria-hidden="true" />
            <span>Couldn’t search your chats.</span>
            <Button variant="ghost" size="sm" onClick={() => setRetry((count) => count + 1)}>Try again</Button>
          </div>
        </Show>
        <Show when={rows().length}>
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
      .session-search-hits { transition: opacity 120ms ease; }
      /* The delay hides the change when the answer comes quickly. */
      .session-search-stale { opacity: .55; transition-delay: 120ms; }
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
      /* The palette: one row for each kind of result, and message rows with the same face column. */
      .session-search-palette .ui-modal { -webkit-font-smoothing: antialiased; }
      .session-search-palette .session-search-field { padding-left: 20px; }
      .session-search-palette .session-search-field > svg { margin: 0 5px; }
      .session-search-palette .session-search-results { max-height: min(60vh, 486px); scrollbar-color: var(--line-control) transparent; }
      .session-search-palette .session-search-group-head { padding: 14px 14px 4px; }
      .session-search-palette .session-search-results > [role="group"]:first-child > .session-search-group-head { padding-top: 8px; }
      .session-search-palette .session-search-result { grid-template-columns: 28px minmax(0, 1fr); padding: 10px 14px; }
      .session-search-palette .session-search-avatar { width: 28px; height: 28px; background: transparent; font: 500 16px/1 var(--font); }
      .session-search-palette .session-search-footer { min-height: 40px; padding-block: 0; padding-inline: 20px; }
      .session-search-palette .session-search-state { padding-inline: 20px; }
      .session-search-palette .session-search-go {
        grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; min-height: 44px; padding-block: 0; text-decoration: none;
      }
      .session-search-face { display: grid; place-items: center; width: 28px; height: 28px; }
      .session-search-sign { display: grid; place-items: center; color: var(--ink-muted); font: 500 16px/1 var(--font); }
      .session-search-portrait { display: block; width: 20px; height: 20px; border-radius: 50%; overflow: hidden; }
      .session-search-large .session-search-portrait { width: 28px; height: 28px; }
      .session-search-portrait img, .session-search-portrait canvas { display: block; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
      .session-search-go-line { display: flex; align-items: baseline; gap: 7px; min-width: 0; white-space: nowrap; }
      .session-search-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 14px; line-height: 20px; }
      .session-search-large .session-search-name { font-weight: 600; }
      .session-search-unread .session-search-name { font-weight: 650; }
      .session-search-what {
        flex: 0 100 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;
        color: var(--ink-muted); font-size: 13px; line-height: 20px;
      }
      .session-search-end {
        display: flex; align-items: center; gap: 10px; color: var(--ink-faint); font-size: 12px; line-height: 16px;
        font-variant-numeric: tabular-nums; white-space: nowrap;
      }
      .session-search-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
      .session-search-palette .session-search-more {
        align-items: center; min-height: 36px; padding-block: 0; color: var(--ink-muted); font-size: 13px; line-height: 20px;
      }
      .session-search-more span { grid-column: 2; }
      .session-search-palette [aria-selected="true"] :is(.session-search-end, .session-search-muted, .session-search-time) { color: var(--ink-muted); }
      .session-search-palette [aria-selected="true"] mark { background: color-mix(in oklch, var(--warning) 24%, transparent); }
      .session-search .session-search-field > .ui-button.session-search-shut { display: none; }
      @media (max-width: 480px) {
        .session-search .ui-modal-overlay { padding: 0; align-items: stretch; }
        .session-search .ui-modal { width: 100%; max-height: none; border-radius: 0; }
        .session-search-results { flex: 1; max-height: none; }
        .session-search-esc, .session-search-hint { display: none; }
        .session-search .session-search-field > .ui-button,
        .session-search .session-search-field > .ui-button.session-search-shut { display: inline-flex; width: 44px; height: 44px; }
        .session-search-palette .session-search-field { padding-left: 16px; }
        .session-search-palette .session-search-results { flex: 1; max-height: none; }
        .session-search-palette .session-search-result,
        .session-search-palette .session-search-group-head { padding-inline: 10px; }
        .session-search-palette .session-search-go { min-height: 52px; }
        .session-search-palette .session-search-go .session-search-name { font-size: 16px; }
        .session-search-palette .session-search-more { min-height: 44px; }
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
