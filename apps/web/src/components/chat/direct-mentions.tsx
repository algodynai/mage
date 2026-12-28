import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
import { listedMentions } from "@mage/shared/room-mentions";
import type { AskableAgentsResponse } from "@mage/shared/types";
import { fetchAskableAgents } from "../../api/agent-runs";
import { rawAgentId } from "../../api/gateway";
import { createMentionPicker } from "../rooms/mention-picker";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import type { MentionAgent } from "./mention-tags";

type AskableAgent = AskableAgentsResponse["agents"][number];
const joinNames = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";

/** Mentions of other agents in a direct chat: the agent list, the picker, the button and the hint. */
export function createDirectMentions(props: {
  /** Undefined when this chat takes no mentions. */
  agentId: () => string | undefined;
  gateway: () => string | undefined;
  agentName: () => string;
  /** Changes when the user switches chat or thread. */
  chat: () => string;
  text: () => string;
  setText: (text: string) => void;
  textarea: () => HTMLTextAreaElement | undefined;
  locked: () => boolean;
  onPlaced: () => void;
}) {
  const [read, setRead] = createSignal<{ agentId: string; agents: AskableAgent[] }>();
  const [reading, setReading] = createSignal(false);
  let request: AbortController | undefined;
  function load() {
    const agentId = props.agentId();
    request?.abort();
    if (!agentId) return;
    const current = request = new AbortController();
    setReading(true);
    const done = (agents: AskableAgent[]) => {
      if (current.signal.aborted) return;
      setRead({ agentId, agents });
      setReading(false);
    };
    void fetchAskableAgents(agentId, AbortSignal.any([current.signal, AbortSignal.timeout(10_000)])).then(
      (response) => done(Array.isArray(response?.agents) ? response.agents : []),
      () => done([]),
    );
  }
  onCleanup(() => request?.abort());

  const agents = createMemo(() => {
    const current = read();
    if (!current || current.agentId !== props.agentId()) return [];
    return current.agents.map((agent) => ({
      ...agent, wireId: agent.id, token: rawAgentId(agent.id, props.gateway()),
    }));
  });
  // While a read runs there is no choice and no button. The hint and the pills keep the last list.
  const choices = () => reading() ? [] : agents();
  const picker = createMentionPicker({
    agents: choices, text: props.text, setText: props.setText, textarea: props.textarea, locked: props.locked, onPlaced: props.onPlaced,
  });
  const chat = createMemo(props.chat);
  createEffect(on([props.agentId, chat], () => { picker.close(); load(); }));
  // A memo: each typed letter must not read the list again.
  const typing = createMemo(picker.typing);
  createEffect(on(typing, (open) => { if (open) load(); }, { defer: true }));

  const available = () => choices().length > 0;
  const tagged = createMemo<MentionAgent[]>(() => agents().map(({ token, name, wireId }) => ({ token, name, id: wireId })));
  const hint = createMemo(() => {
    const byToken = new Map(agents().map((agent) => [agent.token, agent.name]));
    const mentioned = [...new Set(listedMentions(props.text(), [...byToken.keys()]).map(({ id }) => id))];
    return mentioned.length ? `${props.agentName()} will bring in ${joinNames(mentioned.map((id) => byToken.get(id)!))}.` : "";
  });

  return {
    picker, available, agents: tagged, hint,
    Menu: () => <picker.Menu header={`${props.agentName()} will bring in`} label={`Agents ${props.agentName()} can bring in`}
      empty={(query) => `No agent named “${query}” that ${props.agentName()} can bring in`} />,
    Button: () => <Show when={available()}>
      <Button variant="ghost" class="pill-btn attach-btn" aria-label="Mention an agent" disabled={props.locked()}
        onPointerDown={(event: PointerEvent) => event.preventDefault()} onClick={picker.openAtCaret}>
        <Icon name="at-sign" aria-hidden="true" />
      </Button>
    </Show>,
    Hint: () => <span class="composer-busy-hint composer-mention-hint" aria-live="polite" title={hint()}>{hint()}</span>,
  };
}
