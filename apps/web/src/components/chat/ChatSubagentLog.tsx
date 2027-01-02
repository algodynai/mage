import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { BackButton } from "../ui/PanelHost";
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import type { SubagentRun } from "@mage/shared/types";
import type { SubagentLogEvent } from "../../api/types";
import { fetchChatSubagentLogs } from "../../api/subagents";
import { SubagentLogEntries } from "../SubagentLogEntries";
import type { ChatSubagents } from "./chat-subagents";

export function ChatSubagentLog(props: { chat: ChatSubagents; run: SubagentRun; workers?: boolean;
  /** The view that the log replaced, when the header offers a way back to it. */
  back?: { label: string; run: () => void } }) {
  const [events, setEvents] = createSignal<SubagentLogEvent[]>();
  const [failed, setFailed] = createSignal(false);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let cursor = 0;
  let fetching = false;
  let queued = false;
  async function refresh() {
    if (lifetime.signal.aborted) return;
    if (fetching) {
      queued = true;
      return;
    }
    fetching = true;
    try {
      const result = await fetchChatSubagentLogs(props.chat.agentId, props.run.id, cursor,
        AbortSignal.any([lifetime.signal, AbortSignal.timeout(4500)]));
      if (lifetime.signal.aborted) return;
      cursor = result.cursor;
      setEvents((current) => result.events.length ? [...(current ?? []), ...result.events] : current ?? []);
      setFailed(false);
    } catch {
      if (!lifetime.signal.aborted) setFailed(true);
    } finally {
      fetching = false;
      if (queued) {
        queued = false;
        void refresh();
      }
    }
  }
  let body!: HTMLDivElement;
  const [following, setFollowing] = createSignal(true);
  const toEnd = () => { body.scrollTop = body.scrollHeight; };
  // Runs after the new entries are on the page. Only new entries move the view, not a change of `following`.
  createEffect(on(events, () => { if (following()) toEnd(); }, { defer: true }));
  createEffect(() => {
    props.chat.logRevision();
    void refresh();
  });
  return <div class="panel-surface">
    <header class="panel-surface-header subagent-log-head">
      <Show when={props.back}>
        {(way) => <BackButton label={way().label} ariaLabel={`Back to ${way().label}`} onClick={way().run} />}
      </Show>
      <h2 aria-label={`${props.run.label} · Log`}>
        {props.run.label}{" "}<span class="subagent-log-title-suffix">· Log</span>
      </h2>
      <button type="button" class="chat-toolbar-button" aria-label="Close log" onClick={() => props.chat.openLog(undefined)}>
        <Icon name="x" aria-hidden="true" />
      </button>
    </header>
    <div ref={body} class="panel-surface-body subagent-log-entries"
      onScroll={() => setFollowing(body.scrollHeight - body.scrollTop - body.clientHeight <= 64)}>
      <Show when={failed()}><div class="feed-subagent-error" role="alert">Couldn’t load the {props.workers ? "worker" : "subagent"} log.</div></Show>
      <Show when={events()?.length} fallback={<Show when={!failed()}>
        <p role="status">{events() ? "No log entries yet." : "Loading log…"}</p>
      </Show>}>
        <SubagentLogEntries events={events() ?? []} />
      </Show>
    </div>
    <Show when={!following()}>
      {/* The chat button, at the bottom edge of the log. It does not scroll with the entries. */}
      <div class="subagent-log-jump">
        <Button class="ui-button feed-jump" onClick={() => { setFollowing(true); toEnd(); }}>Jump to latest</Button>
      </div>
    </Show>
  </div>;
}
