import { A, useNavigate, useParams, useSearchParams } from "@solidjs/router";
import { useViewerImage } from "../../lib/requester";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, on } from "solid-js";
import type { AgentConversationDetail, AgentConversationRow, AgentRunDetail } from "@mage/shared/types";
import { fetchAgentConversationFirst, fetchAgentConversationRun, fetchAgentRun, stopAgentConversation, stopAgentConversationRun } from "../../api/agent-runs";
import { rawAgentId } from "../../api/gateway";
import { roomHref } from "../../api/rooms";
import { AgentAvatarFill } from "../../components/AgentAvatarFill";
import { RemoteAgentMark } from "../../components/RemoteAgentMark";
import { impersonationStatus } from "../../components/ImpersonationBanner";
import { PageToolbar } from "../../components/PageToolbar";
import { AgentConversationRun } from "../../components/chat/AgentConversationRun";
import { AskApprovalCard } from "../../components/chat/AskApprovalCard";
import { SourceAvatar, SourceLink, sourceKindLabel } from "../../components/chat/background-run";
import { ChatSidePanel } from "../../components/chat/ChatSidePanel";
import chatViewStyles from "../../components/chat/ChatView.css?inline";
import type { AgentRunStack, OpenAgentRun } from "../../components/chat/agent-run-stack";
import { AgentRunStatus, agentRunNeedsOk } from "../../components/chat/agent-run-status";
import { agentRunClock, agentRunMoment } from "../../components/chat/agent-run-time";
import { RoomPersonAvatar } from "../../components/rooms/RoomAgentAvatar";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { Icon } from "../../components/ui/Icon";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { detailLevel } from "../../lib/detail-level";
import { describeSchedule } from "../../lib/schedule-format";
import { createConversationApprovals } from "./conversation-approvals";
import { roomOriginText } from "./conversation-facts";
import { conversationSummary, conversationWorking, defaultRunId, firstName, outlineRows } from "./conversation-outline";
import { createConversationState } from "./conversation-state";
import { storeConversationView, storedConversationView, type ConversationView } from "./conversation-view";
import { ConversationTimeline } from "./ConversationTimeline";
import "../../components/chat/AgentConversations.css";
import "../AgentConversations.css";
import "../../components/chat/run-sheet.css";
import "./ConversationPage.css";

const PHONE_WIDTH = 760;
const PANEL_WIDTH = 420;
const SURFACES = { web: "web", slack: "Slack", mattermost: "Mattermost", discord: "Discord" } as const;

/** One conversation: the request, the runs nested under the run that asked for them, and the selected run. */
export function ConversationPage() {
  const params = useParams<{ id: string }>();
  return <>
    <PageToolbar>{null}</PageToolbar>
    <Show when={params.id} keyed>{(id) => <Conversation id={id} />}</Show>
  </>;
}

function Breadcrumb(props: { title?: string }) {
  return <nav class="conversation-breadcrumb" aria-label="Breadcrumb">
    <A href="/agent-conversations">Agent Conversations</A>
    <Show when={props.title}>
      <Icon name="chevron-right" size={12} aria-hidden="true" />
      <span>{props.title}</span>
    </Show>
  </nav>;
}

function Conversation(props: { id: string }) {
  // The phone presentation goes by the width that the column has now.
  const [narrow, setNarrow] = createSignal(false);
  const [view, setView] = createSignal(storedConversationView());
  const [params] = useSearchParams<{ gateway?: string }>();
  const state = createConversationState(props.id, () => view() === "timeline" && !narrow(),
    typeof params.gateway === "string" && params.gateway ? params.gateway : undefined);
  const choose = (next: ConversationView) => {
    setView(next);
    storeConversationView(next);
  };
  let root!: HTMLDivElement;
  // The detail is a sheet when a side panel would leave a narrow column. It counts the page, which a panel
  // does not change, so that opening one never changes the choice.
  const [phone, setPhone] = createSignal(false);
  onMount(() => {
    // No side panel is open yet, so the page is as wide as its column.
    setNarrow(root.clientWidth > 0 && root.clientWidth <= PHONE_WIDTH);
    const measure = () => setPhone(root.clientWidth > 0 && root.clientWidth - PANEL_WIDTH <= PHONE_WIDTH);
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener("resize", measure);
    measure();
    onCleanup(() => { observer.disconnect(); window.removeEventListener("resize", measure); });
  });
  return <div ref={root} class="conversation-page agent-conversations-page" data-phone={narrow() ? "" : undefined}>
    <style>{chatViewStyles}</style>
    <Show when={!state.absent()} fallback={
      <div class="conversation-column">
        <EmptyState variant="page" icon="bot-message-square" title="This conversation isn’t available"
          actions={[{ label: "Agent Conversations", href: "/agent-conversations" }]}>
          It doesn’t exist, or you can’t see it.
        </EmptyState>
      </div>
    }>
      <Show when={state.data()} fallback={
        <div class="conversation-column"><div class="conversation-content">
          <Breadcrumb />
          <Show when={state.failed()} fallback={<p class="agent-conversations-page-note" role="status">Loading…</p>}>
            <p class="agent-conversations-page-note" role="alert">
              Couldn’t load this conversation{state.unanswered() ? ` from ${state.unanswered()}` : ""}. <Button size="sm" onClick={() => void state.refresh()}>Retry</Button>
            </p>
          </Show>
        </div></div>
      }>
        <Loaded state={state} data={state.data()!} phone={phone()} onNarrow={setNarrow}
          view={narrow() ? "outline" : view()} narrow={narrow()} onView={choose} />
      </Show>
    </Show>
  </div>;
}

function Loaded(props: { state: ReturnType<typeof createConversationState>; data: AgentConversationDetail; phone: boolean;
  onNarrow: (narrow: boolean) => void; narrow: boolean; view: ConversationView; onView: (view: ConversationView) => void }) {
  const data = () => props.data;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams<{ run?: string }>();
  let column!: HTMLDivElement;
  onMount(() => {
    const measure = () => props.onNarrow(column.clientWidth > 0 && column.clientWidth <= PHONE_WIDTH);
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    window.addEventListener("resize", measure);
    measure();
    onCleanup(() => { observer.disconnect(); window.removeEventListener("resize", measure); });
  });

  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!props.state.live()) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });

  const rows = createMemo(() => new Map(outlineRows(data()).map((item) => [item.row.id, item.row])));
  const childIds = createMemo(() => {
    const below = new Map<string, string[]>();
    const parents: string[] = ["first"];
    for (const { row, depth } of outlineRows(data()).slice(1)) {
      const parent = parents[depth - 1]!;
      below.set(parent, [...(below.get(parent) ?? []), row.id]);
      parents[depth] = row.id;
    }
    return below;
  });

  /** Now on the clock of the gateway. It never goes back. */
  const gatewayNow = createMemo((previous: number) => {
    const timeline = data().timeline;
    return timeline ? Math.max(previous, timeline.now + Math.max(0, now() - props.state.readAt())) : previous;
  }, 0);

  const openId = () => typeof params.run === "string" && params.run ? params.run : undefined;
  // Decided once for this page load, and again when the whole conversation replaces a part.
  let chosen = !!openId();
  const initial = defaultRunId(data());
  const [highlight, setHighlight] = createSignal<string | undefined>(openId() ?? initial);
  onMount(() => queueMicrotask(() => {
    if (!props.phone && !openId()) setParams({ run: initial }, { replace: true, scroll: false });
  }));
  createEffect(on(() => props.state.home(), (home) => {
    if (!home || chosen) return;
    const id = defaultRunId(data());
    setHighlight(id);
    if (!props.phone) setParams({ run: id }, { replace: true, scroll: false });
  }, { defer: true }));
  const selected = () => openId() ?? (props.phone ? highlight() : undefined);

  const rowElement = (id: string) => [...column.querySelectorAll<HTMLElement>("[data-row]")].find((row) => row.dataset.row === id);
  /** A tap on the phone layout added the history entry that holds the sheet. */
  let pushed = false;
  const select = (id: string) => {
    chosen = true;
    if (id === openId()) return;
    const push = props.phone && !openId();
    if (push) pushed = true;
    setHighlight(id);
    setParams({ run: id }, { replace: !push, scroll: false });
  };
  const close = () => {
    chosen = true;
    if (props.phone && pushed) history.back();
    else setParams({ run: undefined }, { replace: true, scroll: false });
  };
  /** The navigation around the page stays in the tab order, so the sheet turns Tab around at its ends. */
  const keepTab = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (event.key !== "Tab") return;
    // A closed disclosure keeps its content mounted, and Tab skips that content.
    const skipped = (item: HTMLElement) => {
      const from = item.matches("summary") ? item.parentElement!.parentElement! : item;
      return !!from.closest("details:not([open])");
    };
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
      .filter((item) => !skipped(item));
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey ? at > 0 : at < items.length - 1) return;
    event.preventDefault();
    items.at(event.shiftKey ? -1 : 0)?.focus();
  };
  createEffect((previous: string | undefined) => {
    const id = openId();
    if (id) setHighlight(id);
    else if (previous) {
      pushed = false;
      queueMicrotask(() => rowElement(previous)?.focus({ preventScroll: true }));
    }
    return id;
  }, openId());

  // Each run keeps its open steps and its scroll position while the page is open.
  // A run that joins or leaves the outline gets a new entry, so no row or steps of the old one stay.
  const entries = new Map<string, OpenAgentRun & { listed: boolean }>();
  const entry = createMemo(() => {
    const id = openId();
    if (!id) return;
    let found = entries.get(id);
    const run = rows().get(id);
    if (!found || found.listed !== !!run) {
      found = { listed: !!run, disclosures: found?.disclosures ?? new Map(), scrollTop: found?.scrollTop ?? 0,
        run: run ?? found?.run ?? { id, agentId: data().origin.agentId, name: "", conversationId: data().id } };
      entries.set(id, found);
    }
    return found;
  });
  const stack: AgentRunStack & { revision: () => number; refresh: () => Promise<void> } = {
    top: entry,
    parent: () => undefined,
    show: (run) => run ? select(run.id) : close(),
    push: (run) => select(run.id),
    back: close,
    revision: props.state.revision,
    refresh: props.state.refresh,
  };

  const needsOk = createMemo(() => [data().first, ...data().runs].some(agentRunNeedsOk) && !data().origin.gateway);
  const approvals = createConversationApprovals(() => needsOk()
    ? { agentId: data().origin.agentId, conversation: data().origin.conversation } : undefined);
  const changeAccess = () => {
    const conversation = data().origin.conversation;
    const thread = conversation.startsWith("thread:") ? `thread=${encodeURIComponent(conversation.slice(7))}&` : "";
    navigate(`/chat/${encodeURIComponent(data().origin.agentId)}?${thread}panel=device`);
  };

  const [confirming, setConfirming] = createSignal(false);
  const [stopFailed, setStopFailed] = createSignal(false);
  const canStop = () => props.state.live() && !data().origin.gateway && !impersonationStatus()?.active
    && (!room() || !!data().canStop);
  const stop = async () => {
    setStopFailed(false);
    try {
      await stopAgentConversation(data().id, props.state.home());
    } catch {
      return void setStopFailed(true);
    }
    setConfirming(false);
    await props.state.refresh();
  };
  const stopText = () => {
    const working = conversationWorking(data());
    const rest = `All runs stop now, and ${data().origin.name} gets no report.`;
    return working ? `${working} ${working === 1 ? "agent is" : "agents are"} working. ${rest}` : rest;
  };

  /** A room conversation: `user` is the member who started it, who is not always the viewer. */
  const room = () => data().origin.room;
  const userName = () => data().user?.name;
  const viewerImage = useViewerImage();
  const roomLink = () => {
    const gateway = props.state.home() ?? data().origin.gateway;
    return roomHref({ id: rawAgentId(room()!.id, gateway), gateway });
  };
  const started = () => agentRunMoment(data().startedAt).replace(/^Yesterday/, "yesterday");
  const place = () => [data().origin.name, data().origin.place].filter(Boolean).join(" · ");
  const surface = () => data().origin.surface && !data().origin.gateway ? SURFACES[data().origin.surface!] : undefined;
  /** A job or webhook started the conversation, so no person is named. */
  const source = () => data().origin.source;
  const sourceText = () => {
    const value = source()!;
    return value.kind === "job" ? describeSchedule(value.schedule) : value.name;
  };
  const asker = () => source() ? sourceKindLabel(source()!) : firstName(userName());
  const accessOwner = () => {
    const value = source();
    if (value) return value.team ? "the team" : `the ${value.kind === "job" ? "job" : "webhook"} owner`;
    return userName() ? firstName(userName()) : "you";
  };

  function Node(node: { id: string; depth: number }) {
    return <Show when={rows().get(node.id)}>{(row) => <li style={{ "--level": Math.min(node.depth, 4) + 1 }}>
      <Row row={row()} />
      <Show when={childIds().get(node.id)?.length}>
        <ul role="list" classList={{ "conversation-flat": node.depth >= 4 }}>
          <For each={childIds().get(node.id)}>{(id) => <Node id={id} depth={node.depth + 1} />}</For>
        </ul>
      </Show>
    </li>}</Show>;
  }

  function Row(item: { row: AgentConversationRow }) {
    const row = () => item.row;
    const first = () => row().id === "first";
    const note = () => row().status === "failed" ? row().error : row().status === "stopped"
      ? row().stoppedBy ? `Stopped by ${row().stoppedBy === userName() ? firstName(userName()) : row().stoppedBy}` : undefined
      : row().replyPreview;
    return <button type="button" class="conversation-row" data-row={row().id} data-working={row().status === "working" ? "" : undefined}
      aria-current={selected() === row().id ? "true" : undefined} onClick={() => select(row().id)}>
      <span class="agent-conversations-page-avatar conversation-avatar" aria-hidden="true">
        <AgentAvatarFill agentId={row().agentId} avatar={row().avatar} />
      </span>
      <span class="conversation-who">
        <b>{row().name}</b>
        <RemoteAgentMark gateway={row().gateway} />
        <Show when={row().role}><em>{row().role}</em></Show>
        <Show when={!first() && row().hop >= data().hopLimit}><i class="conversation-last-hop">Last hop</i></Show>
      </span>
      <AgentRunStatus run={row()} now={now()} />
      <span class="conversation-task"><em>{first() ? asker() : row().callerName} asked:</em> {row().task}</span>
      <Show when={note()}>
        <span class="conversation-reply" classList={{ "conversation-failed": row().status === "failed" }}>
          <Icon name="corner-down-right" size={13} aria-hidden="true" /><span>{note()}</span>
        </span>
      </Show>
    </button>;
  }

  const readFirst = (signal: AbortSignal) => fetchAgentConversationFirst(data().id, signal, props.state.home());
  const readNothing = async () => null;
  // The page names no hidden agent above or below a run.
  // The caller of a linked run can be hidden, so such a run is read and stopped through its conversation.
  // With a linked home gateway, a run of an agent of this computer stays on this computer: only it has the steps.
  // A room of a linked gateway is not in the conversation routes of this computer, so the home gateway reads and stops all its runs.
  /** A detail of this computer knows the agents and the user of the linked gateway by other names than the header. */
  const withHeaderNames = <T extends AgentRunDetail>(found: T): T => {
    const home = props.state.home();
    const all = [data().first, ...data().runs];
    return { ...found, user: data().user ?? found.user, callerName: rows().get(found.id)?.callerName ?? found.callerName,
      path: found.path?.map((step) => {
        const known = all.find((row) => row.agentId === step.agentId) ?? all.find((row) => row.agentId === `${step.agentId}@${home}`);
        return known ? { ...step, agentId: known.agentId, name: known.name, avatar: known.avatar } : step;
      }) };
  };
  const runGateway = (run: OpenAgentRun["run"]) => run.gateway || room() ? props.state.home() : undefined;
  const readRun = (run: OpenAgentRun["run"]) => async (signal: AbortSignal) => {
    const home = props.state.home();
    if (!run.gateway && !home) return fetchAgentRun(run.agentId, run.id, signal, "visible");
    const gateway = runGateway(run);
    const found = await fetchAgentConversationRun(data().id, run.id, signal, gateway);
    return found && home && !gateway ? withHeaderNames(found) : found;
  };
  const stopRun = (run: OpenAgentRun["run"]) => async () => {
    await stopAgentConversationRun(data().id, run.id, runGateway(run));
  };

  const cards = (runId: string) => approvals.of(runId, data().id, rows());
  const detail = () => <Show when={entry()} keyed>{(current) => {
    const known = () => rows().has(current.run.id);
    return <AgentConversationRun state={stack} entry={current} mode={detailLevel()} canStop={!impersonationStatus()?.active}
      noBack takeFocus={props.phone} onClose={close}
      // A room run is read and stopped through its room.
      read={!known() ? readNothing : current.run.id === "first" ? readFirst
        : room() && !props.state.home() ? undefined : readRun(current.run)}
      stop={current.run.gateway || props.state.home() ? stopRun(current.run) : undefined}
      offlineSince={current.run.gateway && current.run.gateway === props.state.home() ? props.state.failedSince() : undefined}
      card={<For each={cards(current.run.id).map((item) => item.request.approvalId)}>{(approvalId) =>
        <Show when={cards(current.run.id).find((item) => item.request.approvalId === approvalId)}>{(item) =>
          <AskApprovalCard ask={item().request.ask!} approvalId={approvalId} answered={item().answered}
            connectionLost={approvals.connectionLost()} onAnswer={(approve) => approvals.answer(approvalId, approve)}
            onChangeAccess={changeAccess} />
        }</Show>
      }</For>} />;
  }}</Show>;

  return <>
    <div ref={column} class="conversation-column" inert={props.phone && !!openId() ? true : undefined}>
      <div class="conversation-content">
        <Breadcrumb title={data().title} />
        <header class="conversation-head">
          <h1>{data().title}</h1>
          <p class="conversation-meta">
            <Show when={source()} fallback={<Show when={!room()} fallback={<>
              <RoomPersonAvatar name={userName()!} image={data().origin.user?.image} size={18} />
              <A href={roomLink()}>{roomOriginText(data().origin)}</A>
            </>}>
              <RoomPersonAvatar name={userName() ?? "You"} image={viewerImage(userName())} size={18} />
              <span>{userName() ?? "You"}{surface() ? ` via ${surface()}` : ""}</span>
              <Show when={!data().origin.gateway}><span aria-hidden="true">·</span><span>{place()}</span></Show>
            </Show>}>{(value) => <>
              <SourceAvatar source={value()} />
              <SourceLink agentId={data().origin.agentId} source={value()} text={sourceText()} />
            </>}</Show>
            <span aria-hidden="true">·</span><span>started {started()}</span>
          </p>
          <p class="conversation-access">
            <Show when={room()} fallback={<>
              <Icon name="lock" size={13} aria-hidden="true" />
              <span>Agents in this conversation only see agents {accessOwner()} can use.</span>
            </>}>
              <Icon name="users" size={13} aria-hidden="true" />
              <span>Everyone in this room can see this run.</span>
            </Show>
          </p>
          <Show when={canStop()}>
            <Button size="sm" icon="square" class="conversation-stop" onClick={() => { setStopFailed(false); setConfirming(true); }}>
              Stop conversation
            </Button>
          </Show>
        </header>
        <Show when={props.state.unanswered()}>{(gateway) =>
          <p class="agent-conversations-page-note" role="alert">
            Couldn’t load this conversation from {gateway()}. <Button size="sm" onClick={() => void props.state.refresh()}>Retry</Button>
          </p>
        }</Show>
        <div class="conversation-bar">
        <p class="conversation-summary">
          <For each={conversationSummary(data(), now())}>{(fact, index) => <>
            <Show when={index()}><span aria-hidden="true"> · </span></Show>
            <span classList={{ "conversation-summary-working": fact.working }}>{fact.text}</span>
          </>}</For>
        </p>
        <Show when={!props.narrow}>
          <SegmentedControl label="Conversation view" value={props.view} onChange={props.onView}
            options={[{ value: "outline", label: "Outline" }, { value: "timeline", label: "Timeline" }]} />
        </Show>
        </div>
        <Show when={props.view === "outline"} fallback={
          <ConversationTimeline conversation={data()} rows={rows()} childIds={childIds()} now={gatewayNow()} selected={selected()}
            onSelect={select} failed={props.state.failed()} onRetry={() => void props.state.refresh()} />
        }>
        <div class="conversation-request">
          <Show when={source()} fallback={<RoomPersonAvatar name={userName() ?? "You"} image={data().origin.user?.image ?? viewerImage(userName())} size={32} />}>
            {(value) => <SourceAvatar source={value()} />}
          </Show>
          <span class="conversation-who">
            <b>{source() ? asker() : userName() ?? "You"}</b>
            <em>{[...(source() ? [sourceText()] : room() ? [`# ${room()!.name}`, room()!.thread] : [surface(), ...(data().origin.gateway ? [] : [place()])]), agentRunClock(data().startedAt)].filter(Boolean).join(" · ")}</em>
          </span>
          <p>{data().request || data().title}</p>
        </div>
        <ul class="conversation-outline" role="list" aria-label="Runs">
          <Node id="first" depth={0} />
        </ul>
        </Show>
      </div>
    </div>
    <Show when={openId()}>
      <Show when={props.phone} fallback={<ChatSidePanel defaultWidth={420} label="Agent run">{detail()}</ChatSidePanel>}>
        <div class="conversation-scrim" onClick={close} />
        <aside class="run-sheet" aria-label="Agent run" onKeyDown={keepTab}>{detail()}</aside>
      </Show>
    </Show>
    <Show when={confirming()}>
      <ConfirmDialog sheet danger title="Stop this conversation?" description={stopText()} cancelLabel="Keep running"
        confirmLabel="Stop conversation" error={stopFailed() ? "Couldn’t stop this conversation. Try again." : undefined}
        onCancel={() => setConfirming(false)} onConfirm={stop} />
    </Show>
  </>;
}
