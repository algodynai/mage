/*
 * The page of one group of the sidebar. Like the list, it works on items only: a source owns what is
 * special to its kind. It does not need the sidebar on the page.
 */
import { A } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { orderedGroups } from "../../lib/arrangement";
import { capabilities } from "../../lib/capabilities";
import { buildTitle } from "../../lib/document-title";
import { registerNova } from "../../lib/nova";
import { putAtTopOfGroup, sidebarArrangement } from "../../lib/sidebar-arrangement";
import type { SidebarHost, SidebarItem, SidebarSourceFactory } from "../sidebar/items";
import { PageToolbar } from "../PageToolbar";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { AddMenu, type Candidate } from "./AddMenu";
import { Icon } from "../ui/Icon";
import "../DurableAgentList.css";
import "./GroupPage.css";

export function GroupPage(props: { groupId: string; sources: SidebarSourceFactory[] }) {
  let root!: HTMLDivElement;
  const store = sidebarArrangement();
  const [layout, setLayout] = createSignal(store.current().arrangement);
  const [answered, setAnswered] = createSignal(store.answered());
  const [failed, setFailed] = createSignal(false);
  const [announcement, setAnnouncement] = createSignal("");

  onCleanup(store.subscribe(({ arrangement, message }) => {
    setLayout(arrangement);
    setAnnouncement(message);
    setAnswered(store.answered());
  }));
  async function read() {
    setFailed(false);
    try {
      await store.read();
    } catch {
      setFailed(true);
    }
  }
  const onFocus = () => void read();
  window.addEventListener("focus", onFocus);
  onCleanup(() => window.removeEventListener("focus", onFocus));
  void read();

  // A page takes nothing away from its items, so the host does nothing for a removal.
  const host: SidebarHost = {
    root: () => root, saving: () => false, lock: () => {}, leave: (_key, _accept, gone) => gone(),
    forget: (key) => store.remove(key), focus: () => {}, announce: setAnnouncement,
    dismissMenu: () => {}, refresh: () => void read(),
  };
  const sources = props.sources.map((source) => source(host));
  const itemOf = (key: string): SidebarItem | undefined => {
    for (const source of sources) {
      const item = source.item(key);
      if (item) return item;
    }
  };
  const group = createMemo(() => layout().groups.find((other) => other.id === props.groupId));
  const available = createMemo(() => new Set(sources.flatMap((source) => source.keys())));
  const members = createMemo(() => group()?.items.filter((key) => available().has(key)) ?? []);
  const loaded = () => sources.every((source) => source.loaded?.() ?? true);

  /** The items of the sidebar that are not in this group: the top level first, then those of the other groups. */
  const candidates = createMemo((): Candidate[] => {
    const { items, groups } = layout();
    const grouped = new Set(groups.flatMap((other) => other.items));
    const placed = new Set(items);
    const top = [...[...available()].filter((key) => !placed.has(key)), ...items].filter((key) => !grouped.has(key));
    const rest = orderedGroups(layout()).filter((other) => other.id !== props.groupId)
      .flatMap((other) => other.items.map((key) => ({ key, group: other.name })));
    return [...top.map((key) => ({ key, group: undefined })), ...rest]
      .filter(({ key }) => available().has(key))
      .map(({ key, group }) => ({ item: itemOf(key)!, group }));
  });
  const entries = createMemo(() => sources.flatMap((source) => source.entries?.(props.groupId) ?? [])
    .sort((a, b) => a.order - b.order));

  createEffect(() => {
    const name = group()?.name;
    if (name) document.title = buildTitle([name], capabilities.branding?.name);
  });

  const skeleton = () => (
    <div class="group-skeleton" role="status" aria-label="Loading group">
      <For each={[0, 1, 2]}>{() => <div><i /><span><i /><i /></span></div>}</For>
    </div>
  );

  return (
    <div ref={root} class="group-page durable-agent-list">
      <span class="durable-agent-sr-only" role="status" aria-live="polite">{announcement()}</span>
      <Show when={answered() && group()}>{(found) =>
        <PageToolbar>
          <div class="group-toolbar">
            <h1>{found().name}</h1>
            <span class="group-kind">Group</span>
            <AddMenu entries={entries()} candidates={candidates()}
              move={(item) => void putAtTopOfGroup(item.key, props.groupId, item.name)} />
          </div>
        </PageToolbar>
      }</Show>
      <Show when={answered()} fallback={
        <Show when={failed()} fallback={skeleton()}>
          <div class="group-load-error" role="alert">
            <p>This group could not be loaded.</p>
            <Button size="sm" icon="rotate-cw" onClick={() => void read()}>Try again</Button>
          </div>
        </Show>
      }>
        <Show when={group()} fallback={
          <EmptyState variant="page" icon="map-pin-off" title="This group is gone"
            actions={[{ label: "Go to Chats", href: "/" }]}>
            It was ungrouped, or the link is from another person.
          </EmptyState>
        }>
          <div class="group-content">
            <For each={sources}>{(source) => <>{source.notice?.(props.groupId)}</>}</For>
            <div class="group-rows">
              <For each={members()}>{(key) => <Row item={itemOf(key)!} root={() => root} />}</For>
            </div>
            <Show when={members().length === 0}>
              <Show when={loaded()} fallback={skeleton()}>
                <p class="group-empty">Nothing here yet. Add an agent or a room, or drag one onto the group.</p>
              </Show>
            </Show>
          </div>
        </Show>
      </Show>
      <For each={sources}>{(source) => <>{source.overlay?.()}</>}</For>
    </div>
  );
}

function Face(props: { item: SidebarItem; root: () => HTMLElement }) {
  const face = () => props.item.big?.face ?? props.item.face;
  const avatar = () => { const value = face(); return typeof value === "object" && "avatar" in value ? value : undefined; };
  const icon = () => { const value = face(); return typeof value === "object" && "icon" in value ? value.icon : undefined; };
  return (
    <span class="group-face">
      <Show when={avatar()} fallback={
        <span class="group-face-tile">
          <Show when={icon()} fallback="#">{(name) => <Icon name={name()} size={16} aria-hidden="true" />}</Show>
        </span>
      }>{(value) => <span class="session-avatar">{value().avatar()}</span>}</Show>
      <Show when={!props.item.working && props.item.big}>{(big) =>
        <span class="durable-thread-badge" aria-hidden="true"><Icon name={big().badge} aria-hidden="true" /></span>
      }</Show>
      <Show when={props.item.working}>
        <span class="durable-agent-energy" aria-hidden="true">
          <canvas ref={(canvas) => onCleanup(registerNova(canvas, props.root()))} />
        </span>
      </Show>
    </span>
  );
}

function Row(props: { item: SidebarItem; root: () => HTMLElement }) {
  const item = () => props.item;
  return (
    <A class="group-row" href={item().href} draggable={false}
      title={item().gateway ? `Runs on ${item().gateway} (linked gateway)` : undefined}
      onPointerEnter={() => item().onIntent?.(false)}
      onPointerLeave={() => item().onIntentEnd?.()}
      onPointerDown={() => item().onIntent?.(true)}
      onFocus={() => item().onIntent?.(true)}
      onClick={(event) => item().onClick?.(event)}>
      <Face item={item()} root={props.root} />
      <span class="group-row-copy">
        <span class="group-row-line">
          <span class="group-row-name">{item().name}</span>
          <Show when={item().gateway}>{(host) => <span class="durable-agent-sr-only">, on {host()}</span>}</Show>
          <Show when={item().about}>{(about) => <small>{about()}</small>}</Show>
        </span>
        <Show when={item().preview}>{(preview) => <span class="group-row-preview">{preview()}</span>}</Show>
      </span>
      <span class="group-row-meta">
        <Show when={item().unread}><span class="durable-agent-dot" role="img" aria-label={item().needsYou ? "Needs you" : "Unread"} /></Show>
        <Show when={item().working} fallback={
          <Show when={item().time}>{(time) => <time dateTime={new Date(time().at).toISOString()}>{time().label}</time>}</Show>
        }>Working</Show>
      </span>
    </A>
  );
}
