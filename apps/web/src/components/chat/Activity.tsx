import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, Switch, Match, type JSX } from "solid-js";
import { activityCallState, toolResultSummary, formatStepDuration, stepLabel, summarizeActivity, thoughtLabel, activityLiveLabel, type ActivityStep } from "@mage/shared/activity-summary";
import { normalizeToolName, toolTarget } from "@mage/shared/tool-labels";
import { toolLabelTemplates } from "../../lib/tool-labels";
import { Icon } from "../ui/Icon";
import { ThreadWorking } from "./ThreadWorking";

export type { ActivityStep } from "@mage/shared/activity-summary";
type ToolStep = Extract<ActivityStep, { type: "tool" }>;
type ThoughtStep = Extract<ActivityStep, { type: "thinking" }>;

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
};

function duration(steps: readonly ActivityStep[]) {
  const starts = steps.flatMap((step) => step.startedAt === undefined ? [] : [step.startedAt]);
  const ends = steps.flatMap((step) => step.endedAt === undefined ? [] : [step.endedAt]);
  if (!starts.length || !ends.length) return undefined;
  const elapsed = Math.max(...ends) - Math.min(...starts);
  return elapsed >= 0 ? formatStepDuration(elapsed) : undefined;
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

function StepTime(props: { step: ActivityStep; now?: number }) {
  const elapsed = () => duration([{ ...props.step, endedAt: props.step.endedAt ?? props.now }]);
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
  const model = createMemo(() => summarizeActivity(props.steps.map((step) => step.type === "tool" ? step : undefined), props.stopped));
  const nova = () => props.liveGlyph?.() ?? <ThreadWorking decorative />;
  const statement = (step: ToolStep) => {
    const previous = props.steps[props.steps.indexOf(step) - 1];
    return stepLabel(step, previous?.type === "thinking" ? previous.content : undefined, toolLabelTemplates());
  };
  const state = (call: ToolStep) => activityCallState(call, props.stopped);
  const liveCall = () => props.steps.findLast((step): step is ToolStep => step.type === "tool" && state(step) === "running");
  const liveThought = () => props.steps.findLast((step): step is ThoughtStep => step.type === "thinking" && !!step.active);
  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!props.running || liveThought()?.startedAt === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 100);
    onCleanup(() => clearInterval(timer));
  });
  const label = createMemo(() => {
    if (props.running) return activityLiveLabel(props.steps, props.pendingLabel, {
      stopped: props.stopped, templates: toolLabelTemplates(),
    });
    const elapsed = duration(props.steps);
    const { calls, retries, failed, steps } = model();
    if (!props.stopped && !calls && props.steps.length) return elapsed ? `Thought for ${elapsed}` : "Worked";
    const verb = props.stopped ? (elapsed ? `Stopped after ${elapsed}` : "Stopped") : (elapsed ? `Worked for ${elapsed}` : "Worked");
    const count = props.mode === "simple" ? quantity(steps, "step") : quantity(calls, "tool call");
    return [verb, count, props.mode === "full" && retries && quantity(retries, "retry", "retries"),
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
  const keys = createMemo(() => new Map(props.steps.map((step, index) => [stepKey(step, index), step])));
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
            {summary().text ? " · " + summary().text : ""}</span></Match>
          <Match when={outcome() === "stopped"}><span>Stopped</span></Match>
          <Match when={outcome() === "running"}><span>{step().progress}</span></Match>
          <Match when={summary().text}><span>{summary().text}</span></Match>
        </Switch>
        <StepTime step={step()} />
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
      <Show when={children().length || attempts().length}>
        <div class="yp-activity__kids">
          <For each={children()}>{(id) => <div class="yp-activity__kid"><Tool id={id} kind="nested" ancestors={branch()} /></div>}</For>
          <For each={attempts()}>{(id) => <div class="yp-activity__kid yp-activity__retry"><Tool id={id} kind="retry" ancestors={branch()} /></div>}</For>
        </div>
      </Show>
    </>;
  }

  return <details class="yp-activity" data-state={props.running ? "run" : undefined} data-settled={firstLabel() ? "" : undefined} ref={(el) => bind("group", el, () => setHistoryViewed(true))}>
    <summary class="yp-activity__line">
      <span class="yp-activity__glyph">
        <Show when={props.running} fallback={<Marker summary nova={nova}
          state={props.stopped ? "stopped" : props.failedWithoutReply ? "failed" : "done"} />}>
          <Show when={props.liveGlyph || liveCall() || props.pendingLabel} fallback={<span class="yp-activity__pulse" aria-hidden="true" />}>{nova()}</Show>
        </Show>
      </span>
      <span class="yp-activity__label" aria-live="polite">
        <Show when={outgoing()}>{(previous) =>
          <span class="is-out" data-label={previous()} aria-hidden="true" />
        }</Show>
        <For each={[label()]}>{(current) =>
          <span classList={{ "yp-thinking__text": props.running }}>{current}</span>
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
          return <div class="yp-activity__step">
            <span class="yp-activity__node"><Marker state={outcome()} nova={nova} /></span>
            <div class="yp-activity__row yp-activity__plain">
              <span class="yp-activity__say">{statement(keys().get(id) as ToolStep)}</span>
              <span class="yp-activity__meta">
                <Show when={outcome() === "failed"}><span class="yp-activity__fail">Failed</span></Show>
                <Show when={outcome() === "stopped"}><span>Stopped</span></Show>
                <Show when={duration([...row(), ...settled()])}>{(time) => <time>{time()}</time>}</Show>
              </span>
            </div>
          </div>;
        }}</For>
      }>
        <For each={roots()}>{(key, index) => {
          const [thoughtViewed, setThoughtViewed] = createSignal(false);
          const current = () => keys().get(key)!;
          const thought = () => current().type === "thinking" ? current() as ThoughtStep : undefined;
          return <div class="yp-activity__step" data-linked={index() < roots().length - 1 ? "" : undefined}>
            <span class="yp-activity__seg" aria-hidden="true" />
            <span class="yp-activity__node"><Marker state={thought() ? "thought" : state(current() as ToolStep)} nova={nova} /></span>
            <div class="yp-activity__body">
              <Show when={thought()} fallback={<Tool id={key} />}>{(step) =>
                <details class="yp-activity__tool" ref={(el) => bind(key, el, () => setThoughtViewed(true))}>
                  <summary class="yp-activity__row">
                    <span class="yp-activity__think">{thoughtLabel(step().content, { live: props.running && step().active }) ??
                      (props.running && step().active ? "Thinking…" : "Thought")}</span>
                    <span class="yp-activity__meta"><StepTime step={step()} now={props.running && step().active ? now() : undefined} /></span>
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
  </details>;
}
