import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { AgentContextDetails } from "@mage/shared/types";
import { fetchContextDetails } from "../../api/durable";
import { configuredPlatformName } from "../../lib/capabilities";
import "./styles/durable-side-panel.css";
import "./ContextTab.css";

const short = (tokens: number) => !tokens ? "0" : tokens >= 1e6 ? `${+(tokens / 1e6).toFixed(1)}M` : `${(tokens / 1e3).toFixed(1).replace(/\.0$/, "")}K`;
const percent = (part: number, whole: number) => Math.max(0, Math.min(100, Math.round(part / whole * 100)));
const count = (value: number) => value.toLocaleString("en-US");
const dollars = (value: number) => value === 0 ? "$0" : value < 0.0001 ? "<$0.0001"
  : `$${value < 0.01 ? Number(value.toPrecision(1)) : value.toFixed(2)}`;
const plural = (value: number, unit: "request" | "reply") =>
  `${value} ${value === 1 ? unit : unit === "reply" ? "replies" : "requests"}`;
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

function since(at: number) {
  const now = new Date();
  if (now.getTime() - at < 60_000) return "just now";
  const date = new Date(at).toDateString();
  if (date === now.toDateString()) return `today at ${clock.format(at)}`;
  now.setDate(now.getDate() - 1);
  if (date === now.toDateString()) return `yesterday at ${clock.format(at)}`;
  return `${day.format(at)} at ${clock.format(at)}`;
}

type Row = { label: string; value: string; color?: string; hollow?: boolean; part?: string };
function Rows(props: { rows: Row[]; class?: string }) {
  return <ul class={`context-rows ${props.class ?? ""}`} role="list">
    <For each={props.rows}>{(row) => <li data-part={row.part}>
      <Show when={row.color || row.hollow}>
        <span class="context-swatch" classList={{ "context-hollow": row.hollow }} style={{ "--c": row.color && `var(${row.color})` }} aria-hidden="true" />
      </Show>
      <span>{row.label}</span><span>{row.value}</span>
    </li>}</For>
  </ul>;
}

const parts = [
  ["instructions", "Instructions", "--ctx-setup-1"], ["tools", "Tools", "--ctx-setup-2"], ["summary", "Memory summary", "--ctx-setup-3"],
  ["user", "Your messages", "--ctx-talk-1"], ["assistant", "replies", "--ctx-talk-2"], ["toolResults", "Tool results", "--ctx-talk-3"],
] as const;

function ContextSection(props: { agentName: string; data: AgentContextDetails }) {
  const context = () => props.data.context;
  const used = () => context().usedTokens;
  const limit = () => context().limitTokens;
  // The gauge of the Memory tab turns to the warning color at the same point.
  const full = () => !!limit() && used() / limit()! >= 0.7;
  const usedText = () => `${context().estimated ? "~" : ""}${short(used())}`;
  const modelWindow = () => props.data.model.contextWindow;
  const label = (key: string, name: string) => key === "assistant" ? `${props.agentName}'s ${name}` : name;
  const group = (title: string, from: number) => {
    const keys = parts.slice(from, from + 3);
    const size = (key: (typeof parts)[number][0]) => context().parts![key];
    return <div class="context-group">
      <h4><span>{title}</span><span>~{short(keys.reduce((sum, [key]) => sum + size(key), 0))}</span></h4>
      <Rows rows={keys.map(([key, name, color]) => ({ label: label(key, name), value: `~${short(size(key))}`, color, part: key }))} />
    </div>;
  };
  return <section class="context-section" classList={{ "context-full": full() }}>
    <div class="context-head context-head--main">
      <h3>Context</h3><strong>{limit() ? `${percent(used(), limit()!)}% full` : usedText()}</strong>
    </div>
    <div class="context-bar context-bar--main" role="img"
      aria-label={`${short(used())}${limit() ? ` of ${short(limit()!)}` : ""} tokens used`}>
      <Show when={context().parts} fallback={<i class="context-plain" style={{ width: `${percent(used(), limit() ?? used())}%` }} />}>
        {(sizes) => <For each={parts}>{([key, , color]) => <Show when={sizes()[key]}>
          <i data-part={key} style={{ "--c": `var(${color})`, width: `${sizes()[key] / (limit() ?? used()) * 100}%` }} />
        </Show>}</For>}
      </Show>
      <Show when={limit()}><i class="context-free" /></Show>
    </div>
    <div class="context-scale">
      <span><b>{usedText()}</b>{limit() ? ` of ${short(limit()!)}` : ""} tokens</span>
      <Show when={limit()}>{(cap) => <span>{short(Math.max(0, cap() - used()))} free</span>}</Show>
    </div>
    <Show when={limit()}>{(cap) => <p>{full()
      ? `Memory refreshes soon, at ${short(cap())}. ${props.agentName} keeps its notes and recent messages, and the chat goes on.`
      : `At ${short(cap())}, ${props.agentName} refreshes its memory and the chat goes on.`}</p>}</Show>
    <Show when={context().parts}><div class="context-groups">{group("Setup", 0)}{group("Conversation", 3)}</div></Show>
    <Show when={modelWindow()}>{(size) => <div class="context-window">
      <span>Model window <code>{props.data.model.id}</code></span><span>{short(size())} · {percent(used(), size())}% used</span>
    </div>}</Show>
    <Show when={context().parts || context().estimated}><p class="context-note">{
      !context().parts ? "~ This size is an estimate until the next reply."
        : context().estimated ? "~ All sizes are estimates until the next request."
        : "~ Estimated from text length, scaled to the real total."
    }</p></Show>
  </section>;
}

const kinds = [
  { label: "From the cache", color: "--ctx-read" }, { label: "Written to the cache", color: "--ctx-write" },
  { label: "Not cached", hollow: true }, { label: "Output", color: "--ctx-output" },
];
type Tokens = NonNullable<AgentContextDetails["cache"]["lastRequest"]>;
const total = (tokens: Tokens) => tokens.read + tokens.write + tokens.input;

/** The 6 px bar of the parts of a total, in the order of `kinds`. The rows below it give the same numbers. */
function Split(props: { values: number[] }) {
  const sum = () => props.values.reduce((all, value) => all + value, 0);
  return <div class="context-bar" aria-hidden="true">
    <For each={props.values}>{(value, index) => <Show when={value}>
      <i data-part={kinds[index()]!.label} classList={{ "context-hollow": kinds[index()]!.hollow }}
        style={{ "--c": kinds[index()]!.color && `var(${kinds[index()]!.color})`, width: `${value / sum() * 100}%` }} />
    </Show>}</For>
  </div>;
}

function CacheSection(props: { agentName: string; data: AgentContextDetails }) {
  const last = () => {
    const tokens = props.data.cache.lastRequest;
    return tokens && total(tokens) ? tokens : undefined;
  };
  const allRow = () => {
    const tokens = props.data.cache.all;
    const { unit, count } = props.data.counted;
    return unit === "request" && tokens && total(tokens) && count > 1
      ? [{ label: `All ${plural(count, unit)}`, value: `${percent(tokens.read, total(tokens))}%` }] : [];
  };
  return <section class="context-section">
    <div class="context-head">
      <h3>Cache hit rate <span>· last request</span></h3>
      <strong>{last() ? `${percent(last()!.read, total(last()!))}%` : "Unknown"}</strong>
    </div>
    <Show when={last()}>{(tokens) => {
      const values = () => [tokens().read, tokens().write, tokens().input];
      return <>
        <Split values={values()} />
        <Rows rows={values().map((value, index) => ({ ...kinds[index]!, part: kinds[index]!.label, value: count(value) }))} />
      </>;
    }}</Show>
    <Show when={!last() && props.data.runtime}>{(runtime) =>
      <p>{props.agentName} runs on {runtime().name}, which did not report its cache use.</p>}</Show>
    <Show when={allRow().length}><Rows class="context-totals" rows={allRow()} /></Show>
    <Show when={last() || allRow().length}>
      <p class="context-note">One reply can take many requests, and each one sends the whole context again. The part read from the cache costs much less.</p>
    </Show>
  </section>;
}

type KnownCost = Extract<NonNullable<AgentContextDetails["cost"]>, { total: number }>;
function CostSection(props: { agentName: string; data: AgentContextDetails; cost: KnownCost }) {
  const values = () => [props.cost.cacheRead, props.cost.cacheWrite, props.cost.input, props.cost.output];
  return <section class="context-section">
    <div class="context-head">
      <h3>Cost <span>· all {plural(props.data.counted.count, "request")}</span></h3><strong>{dollars(props.cost.total)}</strong>
    </div>
    <Split values={values()} />
    <Rows rows={values().map((value, index) => ({ ...kinds[index]!, part: kinds[index]!.label, value: dollars(value),
      ...(index === 2 && { label: "Not cached input" }) }))} />
    <Rows class="context-totals" rows={[
      { label: `Last reply · ${plural(props.cost.lastReply.requests, "request")}`, value: dollars(props.cost.lastReply.total) },
      ...(props.cost.lastRequest === null ? [] : [{ label: "Last request only", value: dollars(props.cost.lastRequest) }]),
    ]} />
    <p class="context-note">Calculated from API list prices. If {props.agentName} runs on a subscription login, this is not a bill.</p>
  </section>;
}

function periodLine(data: AgentContextDetails, thread: boolean) {
  const { unit, count } = data.counted;
  const counted = count ? plural(count, unit) : `no ${unit === "reply" ? "replies" : "requests"} yet`;
  if (data.refreshedAt === null) return `Since the start of this ${thread ? "thread" : "chat"} · ${counted}`;
  return `${thread ? "This thread, since" : "Since"} memory refreshed ${since(data.refreshedAt)} · ${counted}`;
}

function unknownCost(agentName: string, data: AgentContextDetails, reason: Extract<AgentContextDetails["cost"], { unknown: string }>["unknown"]) {
  if (reason === "no_price") return `${configuredPlatformName()} knows no list price for ${data.model.id}.`;
  const runtime = `${agentName} runs on ${data.runtime?.name ?? "a CLI"}`;
  return reason === "not_reported" ? `${runtime}, which did not report a cost for these requests.`
    : `${runtime}, which reports a cost only for the last request of each reply.`;
}

function Money(props: { agentName: string; data: AgentContextDetails }) {
  const known = () => props.data.cost && "total" in props.data.cost ? props.data.cost : undefined;
  const unknown = () => props.data.cost && "unknown" in props.data.cost ? props.data.cost.unknown : undefined;
  return <Show when={props.data.cost} fallback={<section class="context-section">
    <div class="context-head"><h3>Cache and cost</h3></div>
    <p>{props.data.refreshedAt === null ? `These start with ${props.agentName}'s first request.`
      : `These start again with ${props.agentName}'s next request.`}</p>
  </section>}>
    <CacheSection agentName={props.agentName} data={props.data} />
    <Show when={known()}>{(cost) => <CostSection agentName={props.agentName} data={props.data} cost={cost()} />}</Show>
    <Show when={unknown()}>{(reason) => <section class="context-section">
      <div class="context-head"><h3>Cost</h3><strong>Unknown</strong></div>
      <p>{unknownCost(props.agentName, props.data, reason())}</p>
    </section>}</Show>
  </Show>;
}

/** Pointing at a row dims the other parts of the bar of its section. */
function dimOtherParts(event: PointerEvent & { currentTarget: HTMLElement }) {
  const row = (event.target as Element).closest<HTMLElement>("li[data-part]");
  for (const part of event.currentTarget.querySelectorAll<HTMLElement>(".context-bar i[data-part]")) {
    part.style.opacity = row && part.closest(".context-section") === row.closest(".context-section")
      && part.dataset.part !== row.dataset.part ? "0.25" : "";
  }
}

export function ContextTab(props: {
  agentId: string;
  agentName: string;
  thread?: string;
  title: string;
  draft?: boolean;
  /** Changes after each finished reply of the open chat. */
  revision: number;
  onForbidden(): void;
}) {
  const chat = () => JSON.stringify([props.agentId, props.thread ?? null]);
  // Each answer keeps its chat, so that the numbers of one chat never show under the title of another.
  const [answer, setAnswer] = createSignal<{ chat: string; data?: AgentContextDetails; failed?: boolean }>();
  const shown = () => answer()?.chat === chat() ? answer() : undefined;
  let latest = 0;
  function read() {
    const run = ++latest;
    const key = chat();
    setAnswer((last) => last?.chat === key ? { chat: key, data: last.data } : undefined);
    if (props.draft) return;
    fetchContextDetails(props.agentId, props.thread).then(
      (data) => { if (run === latest) setAnswer({ chat: key, data }); },
      (error) => {
        if (run !== latest) return;
        setAnswer((last) => ({ chat: key, data: last?.chat === key ? last.data : undefined, failed: true }));
        if (error.status === 403) props.onForbidden();
      });
  }
  createEffect(on(() => [chat(), props.draft, props.revision], read));
  onCleanup(() => { latest++; });
  const title = () => <strong title={props.title}>{props.title}</strong>;
  return <section class="context-panel" onPointerOver={dimOtherParts}
    onPointerLeave={(event) => event.currentTarget.querySelectorAll<HTMLElement>(".context-bar i").forEach((part) => { part.style.opacity = ""; })}
    classList={{ "context-skeleton": !props.draft && !shown()?.data && !shown()?.failed }}>
    <Show when={!props.draft} fallback={<header class="context-scope">{title()}<p>The numbers show after your first message.</p></header>}>
      <Show when={shown()?.failed}>
        <div class="memory-error" role="status">Context could not be loaded. <button type="button" onClick={read}>Try again</button></div>
      </Show>
      <Show when={shown()?.data} fallback={<Show when={!shown()?.failed}><Skeleton /></Show>}>{(details) => <>
        <header class="context-scope">{title()}<p>{periodLine(details(), !!props.thread)}</p></header>
        <ContextSection agentName={props.agentName} data={details()} />
        <Money agentName={props.agentName} data={details()} />
      </>}</Show>
    </Show>
  </section>;
}

/** The shape of the tab, as grey blocks. */
function Skeleton() {
  return <div role="status" aria-label="Loading context">
    <i style={{ width: "34%", height: "16px" }} /><i style={{ width: "66%", height: "12px", margin: "8px 0 26px" }} />
    <i style={{ width: "22%", height: "22px", "margin-left": "auto" }} /><i style={{ height: "14px", margin: "10px 0" }} />
    <i style={{ width: "58%", height: "12px", "margin-bottom": "22px" }} />
    <For each={[72, 60, 66, 54]}>{(width) => <i style={{ width: `${width}%`, height: "12px", margin: "12px 0" }} />}</For>
  </div>;
}
