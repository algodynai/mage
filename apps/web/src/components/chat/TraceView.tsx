import { createMemo, Index, onCleanup, Show } from "solid-js";
import { registerNova } from "../../lib/nova";
import { Activity, type AgentRunMaps } from "./Activity";
import { AssistantText } from "./ChatBlocks";
import { feedActivityRows, lastActivityFailed, markActive, type AnswerPart } from "./FeedTranscript";
import "./RunNova.css";

/** Which steps are open, by activity line. */
export type TraceDisclosures = Map<number, Map<string, boolean>>;
const waitingGroup = -1;

export function RunNova() {
  let host!: HTMLSpanElement;
  return <span ref={host} class="room-run-nova" aria-hidden="true">
    <canvas ref={(element) => onCleanup(registerNova(element, host))} />
  </span>;
}

/** The rounds of one agent run as activity lines and texts. */
export function TraceView(props: {
  parts: AnswerPart[];
  working: boolean;
  stopped?: boolean;
  /** The run ended without a reply. */
  failed?: boolean;
  timestamp: number;
  pendingLabel?: string;
  disclosures: TraceDisclosures;
  mode: "simple" | "full";
  narrationClass: string;
  openAtFirst?: boolean;
  openWhileWorking?: boolean;
  agentRuns?: AgentRunMaps;
  waitingFor?: readonly string[];
  /** The run, or a run below it, waits for the answer of the user. */
  needsOk?: boolean;
  runTimes?: boolean;
}) {
  function disclosureFor(group: number) {
    const saved = props.disclosures.get(group);
    if (saved) return saved;
    const created = new Map<string, boolean>();
    props.disclosures.set(group, created);
    return created;
  }
  const rows = createMemo(() => {
    const mapped = feedActivityRows(props.parts, { timestamp: props.timestamp, pendingLabel: props.pendingLabel, showApps: false });
    const groups = mapped.filter((row) => row.type === "activity");
    const waiting = props.working && !groups.some((group) => group.items.length);
    if ((waiting || props.waitingFor?.length || props.needsOk) && !groups.length) mapped.push({ type: "activity", items: [] });
    if (!waiting && groups.length) {
      // The waiting disclosure belongs to the live group, even after CLI narration arrives.
      const initial = props.disclosures.get(waitingGroup);
      if (initial) {
        props.disclosures.set(groups.length - 1, initial);
        props.disclosures.delete(waitingGroup);
      }
    }
    return { mapped, waiting };
  });
  const lastGroup = () => rows().mapped.findLastIndex((row) => row.type === "activity");
  const calls = () => props.agentRuns && props.parts.flatMap((part) => part.type === "tool" ? [part.call] : []);

  return <Index each={rows().mapped}>{(row, index) => {
    const group = () => { const current = row(); return current.type === "activity" ? current : undefined; };
    const narration = () => { const current = row(); return current.type === "text" ? current.text : undefined; };
    const running = () => props.working && index === lastGroup();
    const groupPosition = () => rows().mapped.slice(0, index).filter((entry) => entry.type === "activity").length;
    return <>
      <Show when={group()}>{(activity) =>
        <Show when={disclosureFor(rows().waiting ? waitingGroup : groupPosition())} keyed>{(disclosure) =>
          <Activity steps={markActive(activity().items, running())} running={running()}
            stopped={props.stopped && index === lastGroup()}
            failedWithoutReply={props.failed && index === lastGroup() && lastActivityFailed(props.parts)}
            liveGlyph={RunNova} defaultOpen={props.openAtFirst || (props.openWhileWorking && running())} mode={props.mode}
            pendingLabel={running() ? props.pendingLabel : undefined} disclosures={disclosure}
            agentRuns={props.agentRuns} answerCalls={calls()} runTimes={props.runTimes}
            waitingFor={index === lastGroup() ? props.waitingFor : undefined}
            needsOk={props.needsOk} saysNeedsOk={index === lastGroup() && props.needsOk} />
        }</Show>
      }</Show>
      <Show when={narration()}>{(text) => <AssistantText class={props.narrationClass} text={text()} />}</Show>
    </>;
  }}</Index>;
}
