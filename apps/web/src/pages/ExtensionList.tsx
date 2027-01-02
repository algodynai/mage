/*
 * The page of a list item: all items of one type of an extension, of all gateways. Mage draws it from the items
 * that the sidebar has, so it shows nothing more than they give.
 */
import { A } from "@solidjs/router";
import { createEffect, createMemo, For, on, Show } from "solid-js";
import { fetchAgents } from "../api/agents";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { ThreadWorking } from "../components/chat/ThreadWorking";
import { ItemTitle } from "../components/ItemTitle";
import { PageToolbar } from "../components/PageToolbar";
import { useNewProject } from "../components/projects/new-project";
import { Button } from "../components/ui/Button";
import { Icon, iconName, type IconName } from "../components/ui/Icon";
import { agentsKey } from "../lib/agent-list";
import { createCachedRead } from "../lib/cached-read";
import { extensionItemHref, extensionMissedRead, listedItems, type ExtensionItem } from "../lib/extension-items";
import "./ExtensionList.css";

type Row = { item: ExtensionItem; extension: string; gateway?: string };

/** `away` has the gateways of this list that did not answer. The local one is undefined. */
export function ExtensionList(props: { extension: string; type: string; title: string; icon: IconName; away: (string | undefined)[] }) {
  const agents = createCachedRead(() => ({ key: agentsKey, read: fetchAgents }));
  const agentOf = (id: string) => agents.data()?.find((agent) => agent.id === id);
  // The agents of a linked gateway are not in the list while it is away. One more read when a lead is missing.
  const missing = createMemo(() => listedItems(props.extension, props.type)
    .flatMap(({ item }) => item.thread && agents.data() && !agentOf(item.thread.agentId) ? [item.thread.agentId] : []).join());
  createEffect(on(missing, (ids) => { if (ids) void agents.refetch(); }));

  const rows = createMemo((): Row[] => listedItems(props.extension, props.type)
    .map(({ extension, item }) => ({ item, extension: extension.id, gateway: extension.gateway }))
    .sort((a, b) => (b.item.activityAt ?? 0) - (a.item.activityAt ?? 0)));
  /** The gateways that gave a row to this page. An older one has no list of its own, and its rows leave when it misses. */
  const gave = createMemo((previous: (string | undefined)[]) => [...new Set([
    ...rows().map(({ gateway }) => gateway),
    ...previous.filter((gateway) => extensionMissedRead({ gateway, id: props.extension })),
  ])], []);
  const away = () => [...props.away, ...gave().filter((gateway) => extensionMissedRead({ gateway, id: props.extension }))];
  const waiting = () => rows().filter(({ item }) => item.question);
  const others = () => rows().filter(({ item }) => !item.question);
  const many = () => props.title.toLowerCase();
  const newProject = useNewProject();
  // The page is generic, and only Projects has a form.
  const offersProject = () => props.extension === "projects" && newProject.offered();

  /** The last message without the name of the lead. "You: " stays. */
  const said = (item: ExtensionItem) => {
    const name = item.thread && (item.thread.role ?? agentOf(item.thread.agentId)?.name);
    return name && item.lastMessage?.startsWith(name + ": ") ? item.lastMessage.slice(name.length + 2) : item.lastMessage;
  };

  const progress = (item: ExtensionItem) => {
    const { tasks, workers, working } = item;
    const done = tasks && (tasks.total ? `${tasks.done} of ${tasks.total} tasks done` : "No tasks yet");
    if (workers) return <><p><ThreadWorking decorative />{workers === 1 ? "1 worker" : `${workers} workers`}</p><Show when={done}><p>{done}</p></Show></>;
    const state = working ? "Working" : workers === 0 ? "No workers running" : undefined;
    return <><Show when={done}><p>{done}</p></Show><Show when={state}><p>{state}</p></Show></>;
  };

  /** The first label and the number of the others. The tooltip and the name have all of them. */
  const pill = (pills: NonNullable<ExtensionItem["pills"]>) => {
    const all = () => pills.map(({ text }) => text).join(", ");
    return (
      <span class="item-list-pill" role="img" aria-label={all()} title={all()}>
        <Icon name={iconName(pills[0]!.icon)} size={14} aria-hidden="true" />
        <span class="item-list-pill-text">{pills[0]!.text}</span>
        <Show when={pills.length > 1}><span class="item-list-pill-more">+{pills.length - 1}</span></Show>
      </span>
    );
  };

  const row = (key: string) => {
    const found = () => rows().find(({ item }) => item.key === key)!;
    const item = () => found().item;
    const lead = () => item().thread && agentOf(item().thread!.agentId);
    return (
      <li>
        <A class="item-list-row" href={extensionItemHref(found().extension, item(), found().gateway)}>
          <div class="item-list-main">
            <div class="item-list-name">
              <Show when={item().question}><span class="item-list-dot" aria-hidden="true" /></Show>
              <h3>{item().title}</h3>
              <Show when={found().gateway}><span class="item-gateway">{"@" + found().gateway}</span></Show>
            </div>
            <Show when={item().question} fallback={<Show when={said(item())}><p class="item-list-said">{said(item())}</p></Show>}>
              <p class="item-list-question">{item().question}</p>
            </Show>
          </div>
          <span class="item-list-lead">
            <Show when={lead()}>{(agent) => <>
              <span class="item-list-face" aria-hidden="true">
                <AgentAvatarFill agentId={agent().id} avatar={agent().avatar} class="avatar-img" emojiClass="avatar-emoji" />
              </span>
              <span class="item-list-lead-name">{agent().name}</span>
            </>}</Show>
          </span>
          <div class="item-list-progress">{progress(item())}</div>
          <Show when={item().pills?.length ? item().pills : undefined} keyed>{pill}</Show>
        </A>
      </li>
    );
  };

  // Keys, not rows: a new read then keeps each row element, and the focus on it.
  const section = (name: string, list: () => Row[]) => (
    <section>
      <h2>{name}<span class="item-list-count">{list().length}</span></h2>
      <ul><For each={list().map(({ item }) => item.key)}>{row}</For></ul>
    </section>
  );

  return <>
    <PageToolbar>
      <div class="item-toolbar">
        <ItemTitle icon={props.icon} title={props.title} />
        <Show when={waiting().length}>
          <span class="item-lead item-list-waiting">{waiting().length} {waiting().length === 1 ? "needs" : "need"} you</span>
        </Show>
        <Show when={offersProject()}>
          <Button variant="primary" size="md" icon="plus" class="item-list-new item-list-new-header" onClick={() => newProject.open()}>New project</Button>
        </Show>
      </div>
    </PageToolbar>
    <div class="item-list-page">
      <div class="item-list-body">
        <Show when={!rows().length}>
          <p class="item-list-empty" role="status">
            {away().length ? `${away()[0] ?? props.title} did not answer.` : `No ${many()} yet`}
          </p>
          <Show when={offersProject() && !away().length}>
            <Button size="md" icon="plus" class="item-list-new item-list-new-empty" onClick={() => newProject.open()}>New project</Button>
          </Show>
        </Show>
        <Show when={waiting().length} fallback={<Show when={rows().length}>{section(`All ${many()}`, others)}</Show>}>
          {section("Needs you", waiting)}
          <Show when={others().length}>{section(`Other ${many()}`, others)}</Show>
        </Show>
      </div>
    </div>
    {newProject.form()}
  </>;
}
