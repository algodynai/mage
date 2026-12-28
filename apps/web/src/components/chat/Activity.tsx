import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, Switch, Match, type JSX } from "solid-js";
import type { AskedConversation } from "./AgentHandoff";
import { activityCallState, toolResultSummary, formatStepDuration, formatElapsedTimer, stepLabel, summarizeActivity, thoughtLabel, activityLiveLabel, type ActivityStep } from "@mage/shared/activity-summary";
import { normalizeToolName, toolTarget } from "@mage/shared/tool-labels";
import type { AgentRun } from "@mage/shared/types";
import { createLiveClock } from "../../lib/live-clock";
import { toolLabelTemplates } from "../../lib/tool-labels";
import { AgentAvatarFill } from "../AgentAvatarFill";
import { Icon } from "../ui/Icon";
import { ThreadWorking } from "./ThreadWorking";

export type { ActivityStep } from "@mage/shared/activity-summary";
type ToolStep = Extract<ActivityStep, { type: "tool" }>;
type ThoughtStep = Extract<ActivityStep, { type: "thinking" }>;

/** The agent runs of one conversation, by the tool call that started them and by run ID. */
export type AgentRunMaps = {
  byCall: () => ReadonlyMap<string, AgentRun>;
  byId: () => ReadonlyMap<string, AgentRun>;
  /** Opens a run. Without it, rows and boxes are not buttons. */
  open?: (run: AgentRun, trigger: HTMLElement) => void;
  openId?: () => string | undefined;
  /** True while a card asks the user about a request to this agent. */
  awaitsOk?: (agent: string, message: string) => boolean;
  /** The conversations behind the "Asked" rows. */
  askedConversations?: () => AskedConversation[];
};
type AnswerCall = { id?: string; name: string; arguments?: unknown; result?: { text?: string } };

type ActivityProps = {
  steps: readonly ActivityStep[];
  mode: "simple" | "full";
  running?: boolean;
  stopped?: boolean;
  failedWithoutReply?: boolean;
  pendingLabel?: string;
  liveGlyph?: () => JSX.Element;
  defaultOpen?: boolean;
  openKey?: string;
  disclosures?: Map<string, boolean>;
  agentRuns?: AgentRunMaps;
  /** The agents for whose handed-off work this settled answer waits. */
  waitingFor?: readonly string[];
  /** The run of these steps, or a run below it, waits for the answer of the user. */
  needsOk?: boolean;
  /** This is the line that says so: the last one of the run. */
  saysNeedsOk?: boolean;
  /** Writes times as an agent run does: "8:20" for the work, "4s" and not "4.0s" for a step. */
  runTimes?: boolean;
  /** All tool calls of the answer, when the answer has more than one activity line. */
  answerCalls?: readonly AnswerCall[];
};

function duration(steps: readonly ActivityStep[], format = formatStepDuration) {
  const starts = steps.flatMap((step) => step.startedAt === undefined ? [] : [step.startedAt]);
  const ends = steps.flatMap((step) => step.endedAt === undefined ? [] : [step.endedAt]);
  if (!starts.length || !ends.length) return undefined;
  const elapsed = Math.max(...ends) - Math.min(...starts);
  return elapsed >= 0 ? format(elapsed) : undefined;
}

function runStepDuration(ms: number) {
  return formatStepDuration(ms).replace(".0s", "s");
}

function quantity(count: number, singular: string, plural = singular + "s") {
  return `${count} ${count === 1 ? singular : plural}`;
}

function remember(
  disclosures: Map<string, boolean>,
  key: string,
  element: HTMLDetailsElement,
  opened: () => void,
  defaultOpen: boolean,
) {
  element.open = disclosures.get(key) ?? defaultOpen;
  if (defaultOpen && !disclosures.has(key)) disclosures.set(key, element.open);
  if (element.open) opened();
  element.addEventListener("toggle", () => {
    if (!element.isConnected) return;
    disclosures.set(key, element.open);
    if (element.open) opened();
  });
  // A feed frame can replace the component before the browser delivers toggle.
  element.addEventListener("click", (event) => {
    if (!event.defaultPrevented && (event.target as Element).closest("summary")?.parentElement === element) {
      disclosures.set(key, !element.open);
      if (!element.open) opened();
    }
  });
}

function StepTime(props: { step: ActivityStep; now?: number; format?: (ms: number) => string }) {
  const elapsed = () => duration([{ ...props.step, endedAt: props.step.endedAt ?? props.now }], props.format);
  return <Show when={elapsed()}>{(time) => <time>{time()}</time>}</Show>;
}

function Marker(props: {
  state: ReturnType<typeof activityCallState> | "thought";
  nova: () => JSX.Element;
  summary?: boolean;
}) {
  return <Switch>
    <Match when={props.state === "running"}>{props.nova()}</Match>
    <Match when={props.state === "thought"}><span class="yp-activity__ring" aria-hidden="true" /></Match>
    <Match when={props.state === "failed"}><span class="yp-activity__bad">
      <Icon name="exclamation-mark" size={11} role="img" aria-label="Error" />
    </span></Match>
    <Match when={props.state === "stopped"}><span class="yp-activity__stop" role="img" aria-label="Stopped" /></Match>
    {/* No wrapper here: in an inline span the icon sits on the text baseline, below the label's centre. */}
    <Match when={props.state === "done" && props.summary}><Icon name="check" size={16} role="img" aria-label="Completed" /></Match>
    <Match when={props.state === "done"}><span class="yp-activity__ok">
      <Icon name="check" size={12} role="img" aria-label="Completed" />
    </span></Match>
  </Switch>;
}

function ToolWell(props: { step: ToolStep; failed: boolean }) {
  return <div class="yp-activity__io">
    <Show when={normalizeToolName(props.step.name) === "bash" && toolTarget(props.step.arguments, props.step.name)}
      fallback={<>
        <Show when={props.step.arguments !== undefined}>
          <div><div class="yp-activity__k">Input</div><pre>{JSON.stringify(props.step.arguments, null, 2)}</pre></div>
        </Show>
        <Show when={props.step.result}>
          <div><div class="yp-activity__k">Output</div><pre classList={{ "is-err": props.failed }}>{props.step.result?.text || "(no output)"}</pre></div>
        </Show>
      </>}>
      {(command) => <div><div class="yp-activity__k">Shell</div><pre>${" "}{command()}</pre>
        <Show when={props.step.result}><pre classList={{ "is-err": props.failed }}>{props.step.result?.text || "(no output)"}</pre></Show>
      </div>}
    </Show>
    <Show when={props.step.result?.diff}>{(diff) => <div>
      <div class="yp-activity__k">Diff</div><pre>{diff()}</pre>
    </div>}</Show>
  </div>;
}

const clockFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function askArgs(call: AnswerCall) {
  if (call.name !== "ask_agent") return;
  const args = (call.arguments ?? {}) as Record<string, unknown>;
  const text = (key: string) => typeof args[key] === "string" ? args[key] as string : undefined;
  return { action: text("action"), agent: text("agent"), runId: text("runId"), message: text("message") };
}

/** The run that the result of a request is about. A refused request names none. */
function resultRunId(text = ""): unknown {
  try {
    return JSON.parse(text)?.runId;
  } catch {
    return;
  }
}

/** The gateway sends a refusal as JSON with an `error` field. Other errors are plain text. */
function refusalReason(text: string): string {
  try {
    const error: unknown = JSON.parse(text)?.error;
    return typeof error === "string" ? error : text;
  } catch {
    return text;
  }
}

const askStates = {
  working: "Working", waiting: "Waiting", done: "Done", failed: "Failed", stopped: "Stopped",
} as const;
const askIcons = { waiting: "hourglass", done: "circle-check", failed: "circle-x", stopped: "circle-stop" } as const;

type Ask = {
  key: string;
  name: string;
  run?: AgentRun;
  task?: string;
  status: keyof typeof askStates;
  startedAt?: number;
  endedAt?: number;
};

/** One question to another agent: who was asked, and the state of the answer. */
function AskStep(props: { ask: Ask; now: number; runs?: AgentRunMaps }) {
  const elapsed = (end?: number) => props.ask.startedAt === undefined || end === undefined ? undefined : end - props.ask.startedAt;
  const offline = () => props.ask.run?.offlineSince !== undefined;
  const needsOk = () => !!props.ask.run?.needsOk && (props.ask.status === "working" || props.ask.status === "waiting");
  const shownStatus = () => needsOk() ? "waiting" as const : props.ask.status;
  const statusText = () => {
    const { status, run } = props.ask;
    if (offline()) return `${run!.gateway} is offline`;
    if (needsOk()) return "Needs your OK";
    if (status === "working") {
      const time = elapsed(props.now);
      return time === undefined ? "" : formatElapsedTimer(time);
    }
    if (status === "waiting") {
      const names = run?.waitingFor?.map((waited) => waited.name).join(", ");
      return names ? `Waiting for ${names}` : "Waiting";
    }
    if (status === "done") {
      const time = elapsed(props.ask.endedAt);
      if (time === undefined) return "Done";
      return `Done in ${formatElapsedTimer(time)}`;
    }
    return askStates[status];
  };
  const box = () => <>
      <span class="yp-askbox__avatar" aria-hidden="true">
        <AgentAvatarFill agentId={props.ask.run?.agentId ?? props.ask.key} avatar={props.ask.run?.avatar} />
      </span>
      <span class="yp-askbox__task" title={props.ask.task}>{props.ask.task}</span>
      <span class="yp-askbox__status" data-status={offline() ? "offline" : shownStatus()} data-needs-ok={needsOk() ? "" : undefined}>
        <span class="yp-askbox__glyph" role="img" aria-label={offline() ? "Offline" : askStates[shownStatus()]}>
          <Show when={offline() ? "wifi-off" as const : shownStatus() !== "working" && askIcons[shownStatus() as keyof typeof askIcons]}
            fallback={<ThreadWorking decorative />}>
            {(icon) => <Icon name={icon()} size={14} aria-hidden="true" />}
          </Show>
        </span>
        <span>{statusText()}</span>
      </span>
  </>;
  return <div class="yp-ask">
    <div class="yp-ask__head">
      <span class="yp-ask__title">Asking {props.ask.name}</span>
      <Show when={props.ask.startedAt}>{(at) =>
        <time datetime={new Date(at()).toISOString()}>{clockFormatter.format(at())}</time>
      }</Show>
    </div>
    <Show when={props.runs?.open && props.ask.run} fallback={<div class="yp-askbox">{box()}</div>}>
      {(run) => <button type="button" class="yp-askbox yp-askbox--open" data-run-id={run().id}
        aria-current={props.runs?.openId?.() === run().id ? "true" : undefined}
        onClick={(event) => props.runs?.open?.(run(), event.currentTarget)}>
        {box()}
        <Icon name="chevron-right" size={13} aria-hidden="true" />
      </button>}
    </Show>
  </div>;
}

type Addition = { agentId: string; name: string; avatar?: string; message?: string; startedAt?: number; unconfirmed: boolean };

/** A message that the agent added to a request that another agent still works on. */
function AddedStep(props: { addition: Addition }) {
  return <div class="yp-ask">
    <div class="yp-ask__head">
      <span class="yp-ask__title">{props.addition.unconfirmed ? "Asked to add" : "Added"} to {props.addition.name}'s request</span>
      <Show when={props.addition.startedAt}>{(at) =>
        <time datetime={new Date(at()).toISOString()}>{clockFormatter.format(at())}</time>
      }</Show>
    </div>
    <div class="yp-askbox">
      <span class="yp-askbox__avatar" aria-hidden="true">
        <AgentAvatarFill agentId={props.addition.agentId} avatar={props.addition.avatar} />
      </span>
      <span class="yp-askbox__task" title={props.addition.message}>{props.addition.message}</span>
    </div>
  </div>;
}

/** What the result of an addition says. */
function additionResult(text = ""): { agent?: string; unconfirmed: boolean } {
  try {
    const result: { agent?: unknown; addition?: unknown } | null = JSON.parse(text);
    return { agent: typeof result?.agent === "string" ? result.agent : undefined, // Also while the addition waits for the OK of the user: the result of the call does not change after the answer.
      unconfirmed: result?.addition === "not_confirmed" || result?.addition === "waiting_for_ok" };
  } catch {
    return { unconfirmed: false };
  }
}

/** Holds the place of an activity line until its steps load. */
export function ActivityPlaceholder(props: { stopped?: boolean }) {
  return <div class="yp-activity" data-settled="">
    <div class="yp-activity__line">
      <span class="yp-activity__glyph"><Marker summary state={props.stopped ? "stopped" : "done"} nova={() => null} /></span>
      <span class="yp-activity__label"><span>{props.stopped ? "Stopped" : "Worked"}</span></span>
    </div>
  </div>;
}

export function Activity(props: ActivityProps) {
  const disclosures = props.disclosures ?? new Map<string, boolean>();
  const bind = (key: string, element: HTMLDetailsElement, opened: () => void) =>
    remember(disclosures, `${props.openKey ?? ""}/${key}`, element, opened, key === "group" && !!props.defaultOpen);
  const [historyViewed, setHistoryViewed] = createSignal(false);
  const state = (call: ToolStep) => activityCallState(call, props.stopped);
  const stepTime = () => props.runTimes ? runStepDuration : undefined;
  const askOf = (step: ActivityStep): Ask | undefined => {
    const args = step.type === "tool" ? askArgs(step) : undefined;
    if (step.type !== "tool" || !args) return;
    const known = args.runId ? props.agentRuns?.byId().get(args.runId) : undefined;
    const starts = args.action === "start" || args.action === "resume";
    const run = starts ? props.agentRuns?.byCall().get(step.id ?? "") : args.action === "status" ? known : undefined;
    const outcome = state(step);
    // A refused question has no run. It stays an ordinary failed row.
    if (!run && (!starts || outcome === "failed")) return;
    const asked = run ?? known;
    const key = asked?.agentId ?? args.agent ?? args.runId ?? "agent";
    return {
      key,
      name: asked?.name ?? args.agent ?? "agent",
      run,
      task: run?.task ?? args.message,
      status: run?.status ?? (outcome === "running" ? "working" : outcome),
      startedAt: run?.startedAt ?? step.startedAt,
      endedAt: run ? run.endedAt : step.endedAt,
    };
  };
  const additionOf = (step: ActivityStep): Addition | undefined => {
    const args = step.type === "tool" ? askArgs(step) : undefined;
    if (step.type !== "tool" || args?.action !== "steer" || state(step) !== "done") return;
    const run = args.runId ? props.agentRuns?.byId().get(args.runId) : undefined;
    const result = additionResult(step.result?.text);
    const agentId = run?.agentId ?? result.agent ?? "agent";
    return { agentId, name: run?.name ?? agentId, avatar: run?.avatar, message: args.message, startedAt: step.startedAt,
      unconfirmed: result.unconfirmed };
  };
  /** Why a question was refused. The line under the row shows it, also when the row is closed. */
  const refusal = (step: ActivityStep) => {
    const args = step.type === "tool" ? askArgs(step) : undefined;
    if (step.type !== "tool" || (args?.action !== "start" && args?.action !== "resume" && args?.action !== "steer")) return;
    if (state(step) !== "failed" || askOf(step) || !step.result?.text) return;
    return refusalReason(step.result.text);
  };
  const Refusal = (refused: { step: ActivityStep }) =>
    <Show when={refusal(refused.step)}>{(reason) => <p class="yp-activity__refusal">{reason()}</p>}</Show>;
  /** A status check repeats a question that the answer already shows. */
  const repeatsAsk = (step: ActivityStep) => {
    const args = step.type === "tool" ? askArgs(step) : undefined;
    if (step.type !== "tool" || args?.action !== "status" || !args.runId) return false;
    const run = props.agentRuns?.byId().get(args.runId);
    if (!run) return false;
    const calls: readonly AnswerCall[] = props.answerCalls ??
      props.steps.filter((other): other is ToolStep => other.type === "tool");
    const earlier = calls.slice(0, calls.findIndex((call) => call.id === step.id));
    return calls.some((call) => call.id === run.toolCallId) || earlier.some((call) => {
      const other = askArgs(call);
      return other?.action === "status" && other.runId === args.runId;
    });
  };
  /** A card waits for this request to an agent of this computer. */
  const asksForOk = (args: NonNullable<ReturnType<typeof askArgs>>) => {
    // A resume names only the earlier run. In a run, an agent of this computer has no gateway suffix.
    const earlier = args.runId ? props.agentRuns?.byId().get(args.runId)?.agentId : undefined;
    const local = args.agent ? args.agent.includes("@") : !!earlier && !earlier.includes("@");
    return local && !!props.agentRuns?.awaitsOk?.(args.agent ?? earlier!, args.message ?? "");
  };
  /** A request that the card below waits for has no run yet. The card and its "OK" line stand for it. */
  const startOnCard = (step: ActivityStep) => {
    const args = step.type === "tool" ? askArgs(step) : undefined;
    // The call can return before the answer: an async question, or a long wait.
    if (step.type !== "tool" || !args || state(step) === "failed" || props.agentRuns?.byCall().has(step.id ?? "")) return false;
    // In a run that needs the OK of the user, the request without an answer is not a step yet.
    if (props.needsOk) return args.action === "start" || args.action === "resume";
    return asksForOk(args);
  };
  /**
   * The run is a request without an answer: the result of its call names it.
   * Text can split the request and its status check into two lines, so this reads the whole answer.
   */
  const waitsForOk = (runId: string) => (props.answerCalls ?? props.steps.filter((step): step is ToolStep => step.type === "tool")).some((call) => {
    const args = askArgs(call);
    return (args?.action === "start" || args?.action === "resume") && !props.agentRuns?.byCall().has(call.id ?? "") &&
      (!!props.needsOk || asksForOk(args)) && resultRunId(call.result?.text) === runId;
  });
  /** A status check of a request without an answer has no run either. */
  const onCard = (step: ActivityStep) => {
    const args = step.type === "tool" ? askArgs(step) : undefined;
    if (step.type !== "tool" || args?.action !== "status") return startOnCard(step);
    return !!args.runId && state(step) !== "failed" && waitsForOk(args.runId);
  };
  const shown = createMemo(() => props.steps.filter((step) => !onCard(step)));
  const visible = createMemo(() => shown().filter((step) => !repeatsAsk(step)));
  /** False also when the only running call is on the card: the user is the one who works then. */
  // Read on use, not in a memo: a memo also runs while a plain transcript replaces its steps.
  const running = () => !!props.running && !props.saysNeedsOk && (!props.agentRuns?.awaitsOk || !props.steps.some(onCard) ||
    shown().some((step) => step.type === "tool" && state(step) === "running"));
  const askedAgents = (steps: readonly ActivityStep[]) => new Map(steps.flatMap((step) => {
    const ask = askOf(step);
    return ask ? [[ask.key, ask.name] as const] : [];
  }));
  /** The agent names, while every running call only waits for an asked agent. */
  const waitingOnAgents = createMemo(() => {
    if (!running()) return;
    const live = shown().filter((step): step is ToolStep => step.type === "tool" && state(step) === "running");
    if (!live.length || !live.every(askOf)) return;
    const unfinished = shown().filter((step) => {
      const status = askOf(step)?.status;
      return status === "working" || status === "waiting";
    });
    const names = [...askedAgents(unfinished).values()];
    return names.length ? names : undefined;
  });
  /** A stopped question ends with a tool error. It is not a failed call. */
  const counted = (step: ToolStep) => askOf(step)?.status === "stopped" ? { ...step, stopped: true as const } : step;
  const model = createMemo(() => summarizeActivity(visible().map((step) => step.type === "tool" ? counted(step) : undefined), props.stopped));
  const nova = () => props.liveGlyph?.() ?? <ThreadWorking decorative />;
  const statement = (step: ToolStep) => {
    const previous = props.steps[props.steps.indexOf(step) - 1];
    return stepLabel(step, previous?.type === "thinking" ? previous.content : undefined, toolLabelTemplates());
  };
  const liveCall = () => shown().findLast((step): step is ToolStep => step.type === "tool" && state(step) === "running");
  const liveThought = () => props.steps.findLast((step): step is ThoughtStep => step.type === "thinking" && !!step.active);
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!props.running || liveThought()?.startedAt === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 100);
    onCleanup(() => clearInterval(timer));
  });
  const askWorking = createMemo(() => historyViewed() && visible().some((step) => askOf(step)?.status === "working"));
  const askNow = createLiveClock(askWorking);
  /** The line waits: for the OK of the user, or for runs that the answer handed off. */
  const held = () => !!props.saysNeedsOk || !!props.waitingFor?.length;
  const label = createMemo(() => {
    const handedOff = !props.running && props.waitingFor?.length ? props.waitingFor : undefined;
    if (props.saysNeedsOk || handedOff) {
      const { calls, steps } = model();
      const asked = askedAgents(visible()).size;
      const counted = props.mode === "simple" ? steps : calls;
      return [props.saysNeedsOk ? "Needs your OK" : `Waiting for ${handedOff!.join(" and ")}`, counted > 0 && quantity(counted, props.mode === "simple" ? "step" : "tool call"),
        asked > 0 && `${quantity(asked, "agent")} asked`].filter(Boolean).join(" · ");
    }
    const waiting = waitingOnAgents();
    if (waiting) {
      const names = waiting.length === 2 ? waiting.join(" and ") : waiting.join(", ");
      return `Waiting for ${names} · ${quantity(askedAgents(shown()).size, "agent")} asked`;
    }
    if (running()) return activityLiveLabel(shown(), props.pendingLabel, {
      stopped: props.stopped, templates: toolLabelTemplates(),
    });
    const elapsed = duration(props.steps, props.runTimes ? formatElapsedTimer : undefined);
    const { calls, retries, failed, steps } = model();
    const usedTools = props.steps.some((step) => step.type === "tool");
    if (!props.stopped && !usedTools && props.steps.length) return elapsed ? `Thought for ${elapsed}` : "Worked";
    const verb = props.stopped ? (elapsed ? `Stopped after ${elapsed}` : "Stopped") : (elapsed ? `Worked for ${elapsed}` : "Worked");
    const count = props.mode === "simple" ? quantity(steps, "step") : quantity(calls, "tool call");
    const asked = askedAgents(visible()).size;
    const counted = props.mode === "simple" ? steps : calls;
    return [verb, (counted > 0 || !usedTools) && count, asked > 0 && `${quantity(asked, "agent")} asked`, props.mode === "full" && retries && quantity(retries, "retry", "retries"),
      failed && `${failed} failed`].filter(Boolean).join(" · ");
  });
  const [outgoing, setOutgoing] = createSignal<string>();
  // Only a label that changes slides in. The first one is history, or replaces the same line of an earlier frame.
  const [firstLabel, setFirstLabel] = createSignal(true);
  createEffect(on(label, () => setFirstLabel(false), { defer: true }));
  createEffect(on(label, (_current, previous) => {
    if (!previous || !window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches) return;
    setOutgoing(previous);
    const timer = setTimeout(() => setOutgoing(undefined), 120);
    onCleanup(() => clearTimeout(timer));
  }));
  const stepKey = (step: ActivityStep, index: number) => step.type === "tool"
    ? `tool-${step.id ?? index}`
    : `thinking-${step.startedAt === undefined ? index : `at-${step.startedAt}`}`;
  const keys = createMemo(() => new Map(visible().map((step) => [stepKey(step, props.steps.indexOf(step)), step])));
  const keyOf = (step: ActivityStep) => stepKey(step, props.steps.indexOf(step));
  const roots = createMemo(() => {
    const hidden = new Set([...model().attempts.values(), ...model().children.values()].flat());
    return [...keys()].flatMap(([key, step]) => step.type === "thinking" || !hidden.has(step) ? [key] : []);
  });
  const repeated = createMemo(() => new Set(model().rows.flatMap((row) => row.slice(1))));

  function Tool(propsRow: { id: string; kind?: "nested" | "retry"; ancestors?: readonly string[] }) {
    const [wellViewed, setWellViewed] = createSignal(false);
    const step = () => keys().get(propsRow.id) as ToolStep;
    const target = () => toolTarget(step().arguments, step().name);
    const outcome = () => state(step());
    const summary = () => toolResultSummary(step().name,
      outcome() === "failed" ? { ...step().result, isError: true } : step().result);
    const agentLabel = () => !propsRow.kind && !repeated().has(step()) ? step().label : undefined;
    const canOpen = () => propsRow.kind === "nested" ? !!step().result?.text
      : step().arguments !== undefined || !!step().result;
    const Row = () => <>
      <Show when={propsRow.kind}><span class="yp-activity__glyph"><Marker state={outcome()} nova={nova} /></span></Show>
      <code class="yp-activity__name">{propsRow.kind === "retry" ? "retry " : ""}{step().name}</code>
      <Show when={agentLabel()} fallback={<Show when={target()}>{(arg) => <code class="yp-activity__arg" title={arg()}>{arg()}</code>}</Show>}>
        {(text) => <span class="yp-activity__say" title={text()}>{text()}</span>}
      </Show>
      <span class="yp-activity__meta">
        <Switch>
          <Match when={outcome() === "failed"}><span><span class="yp-activity__fail">Failed</span>
            {summary().text && !refusal(step()) ? " · " + summary().text : ""}</span></Match>
          <Match when={outcome() === "stopped"}><span>Stopped</span></Match>
          <Match when={outcome() === "running"}><span>{step().progress}</span></Match>
          <Match when={summary().text}><span>{summary().text}</span></Match>
        </Switch>
        <StepTime step={step()} format={stepTime()} />
      </span>
      <Show when={canOpen()}><Icon name="chevron-right" class="yp-activity__chev" size={13} aria-hidden="true" /></Show>
    </>;
    const branch = () => [...(propsRow.ancestors ?? []), propsRow.id];
    const children = () => (model().children.get(step()) ?? []).map(keyOf).filter((key) => !branch().includes(key));
    const attempts = () => (model().attempts.get(step()) ?? []).map(keyOf);
    return <>
      <Show when={canOpen()} fallback={<div class="yp-activity__row"><Row /></div>}>
        <details class="yp-activity__tool" ref={(el) => bind(propsRow.id, el, () => setWellViewed(true))}>
          <summary class="yp-activity__row"><Row /></summary>
          <Show when={wellViewed()}><ToolWell step={step()} failed={outcome() === "failed"} /></Show>
        </details>
      </Show>
      <Refusal step={step()} />
      <Show when={children().length || attempts().length}>
        <div class="yp-activity__kids">
          <For each={children()}>{(id) => <div class="yp-activity__kid"><Tool id={id} kind="nested" ancestors={branch()} /></div>}</For>
          <For each={attempts()}>{(id) => <div class="yp-activity__kid yp-activity__retry"><Tool id={id} kind="retry" ancestors={branch()} /></div>}</For>
        </div>
      </Show>
    </>;
  }

  // A line that holds only repeated status checks has nothing to show.
  const empty = () => !running() && !props.saysNeedsOk && props.steps.length > 0 && !visible().length;

  return <Show when={!empty()}><details class="yp-activity" data-state={running() ? (waitingOnAgents() ? "wait" : "run") : held() ? "wait" : undefined} data-settled={firstLabel() ? "" : undefined} ref={(el) => bind("group", el, () => setHistoryViewed(true))}>
    <summary class="yp-activity__line">
      <span class="yp-activity__glyph">
        <Show when={running()} fallback={<Show when={!held()} fallback={<Icon name="hourglass" size={14} role="img" aria-label="Waiting" />}>
          <Marker summary nova={nova} state={props.stopped ? "stopped" : props.failedWithoutReply ? "failed" : "done"} />
        </Show>}>
          <Show when={!waitingOnAgents()} fallback={<Icon name="hourglass" size={14} role="img" aria-label="Waiting" />}>
            <Show when={props.liveGlyph || liveCall() || props.pendingLabel} fallback={<span class="yp-activity__pulse" aria-hidden="true" />}>{nova()}</Show>
          </Show>
        </Show>
      </span>
      <span class="yp-activity__label" aria-live="polite">
        <Show when={outgoing()}>{(previous) =>
          <span class="is-out" data-label={previous()} aria-hidden="true" />
        }</Show>
        <For each={[label()]}>{(current) =>
          <span classList={{ "yp-thinking__text": running() && !waitingOnAgents() }}>{current}</span>
        }</For>
      </span>
      <Icon name="chevron-right" class="yp-activity__chev" size={13} aria-hidden="true" />
    </summary>
    <Show when={historyViewed()}><div class="yp-activity__history" data-mode={props.mode}>
      <Show when={props.mode === "full"} fallback={
        <For each={model().rows.map((row) => keyOf(row[0]))}>{(id, index) => {
          const row = () => model().rows[index()];
          const settled = () => row().map((call) => model().attempts.get(call)?.at(-1) ?? call);
          const outcome = () => {
            const states = settled().map(state);
            return states.includes("running") ? "running" : states.includes("failed") ? "failed"
              : states.includes("stopped") ? "stopped" : "done";
          };
          const ask = () => askOf(keys().get(id)!);
          const added = () => additionOf(keys().get(id)!);
          return <div class="yp-activity__step">
            <span class="yp-activity__node"><Marker state={ask() ? "done" : outcome()} nova={nova} /></span>
            <Show when={!ask()} fallback={<AskStep ask={ask()!} now={askNow()} runs={props.agentRuns} />}>
            <Show when={!added()} fallback={<AddedStep addition={added()!} />}>
            <div>
            <div class="yp-activity__row yp-activity__plain">
              <span class="yp-activity__say">{statement(keys().get(id) as ToolStep)}</span>
              <span class="yp-activity__meta">
                <Show when={outcome() === "failed"}><span class="yp-activity__fail">Failed</span></Show>
                <Show when={outcome() === "stopped"}><span>Stopped</span></Show>
                <Show when={duration([...row(), ...settled()], stepTime())}>{(time) => <time>{time()}</time>}</Show>
              </span>
            </div>
            <Refusal step={keys().get(id)!} />
            </div>
            </Show>
            </Show>
          </div>;
        }}</For>
      }>
        <For each={roots()}>{(key, index) => {
          const [thoughtViewed, setThoughtViewed] = createSignal(false);
          const current = () => keys().get(key)!;
          const thought = () => current().type === "thinking" ? current() as ThoughtStep : undefined;
          const ask = () => askOf(current());
          const added = () => additionOf(current());
          return <div class="yp-activity__step" data-linked={index() < roots().length - 1 ? "" : undefined}>
            <span class="yp-activity__seg" aria-hidden="true" />
            <span class="yp-activity__node"><Marker state={thought() ? "thought" : ask() ? "done" : state(current() as ToolStep)} nova={nova} /></span>
            <div class="yp-activity__body">
              <Show when={thought()} fallback={
                <Show when={ask()} fallback={<Show when={added()} fallback={<Tool id={key} />}><AddedStep addition={added()!} /></Show>}>
                  <AskStep ask={ask()!} now={askNow()} runs={props.agentRuns} />
                </Show>
              }>{(step) =>
                <details class="yp-activity__tool" ref={(el) => bind(key, el, () => setThoughtViewed(true))}>
                  <summary class="yp-activity__row">
                    <span class="yp-activity__think">{thoughtLabel(step().content, { live: props.running && step().active }) ??
                      (props.running && step().active ? "Thinking…" : "Thought")}</span>
                    <span class="yp-activity__meta"><StepTime step={step()} now={props.running && step().active ? now() : undefined} format={stepTime()} /></span>
                    <Icon name="chevron-right" class="yp-activity__chev" size={13} aria-hidden="true" />
                  </summary>
                  <Show when={thoughtViewed()}>
                    <div class="yp-activity__io"><div><div class="yp-activity__k">Thought</div><p>{step().content}</p></div></div>
                  </Show>
                </details>
              }</Show>
            </div>
          </div>;
        }}</For>
      </Show>
    </div></Show>
  </details></Show>;
}
