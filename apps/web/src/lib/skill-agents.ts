import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { rawAgentId, type GatewayName } from "../api/gateway";
import { fetchSkillAgents, setSkillAgent, type SkillAgent } from "../api/skills";

export type SkillAgentRow = SkillAgent & { key: string };

/**
 * The Agents block of one skill visit. It reads the agents of the skill’s gateway once per visit and again on focus.
 * A read answer that arrives while a toggle runs is ignored, so an old list never overwrites an optimistic switch.
 */
export function createSkillAgents(options: { enabled: () => boolean; skillId: () => string | undefined; gateway: GatewayName }) {
  const [rows, setRows] = createSignal<SkillAgentRow[]>();
  const [pending, setPending] = createSignal<ReadonlySet<string>>(new Set());
  const [readError, setReadError] = createSignal<string>();
  const [toggleError, setToggleError] = createSignal<string>();
  let toggling = 0;
  let disposed = false;
  let reads = 0;
  onCleanup(() => { disposed = true; });

  const read = async () => {
    if (!options.enabled()) return;
    const id = options.skillId();
    if (!id) return;
    const mine = ++reads;
    try {
      const answer = await fetchSkillAgents(id, options.gateway);
      if (disposed || mine !== reads || toggling > 0) return;
      setRows((answer.agents ?? []).map((agent) => ({ ...agent, key: rawAgentId(agent.agentId, options.gateway) })));
      setReadError(undefined);
    } catch (cause) {
      if (disposed || mine !== reads || toggling > 0) return;
      setReadError(cause instanceof Error ? cause.message : "Unable to load agents.");
    }
  };

  // One visit has one skill and one gateway. A new detail answer with the same ID must not read again.
  createEffect(on(() => (options.enabled() ? options.skillId() : undefined), (id, previous) => {
    if (!id || id === previous) return;
    setRows(undefined);
    setReadError(undefined);
    setToggleError(undefined);
    void read();
  }));

  const toggle = async (row: SkillAgentRow) => {
    if (!row.canToggle || pending().has(row.key)) return;
    const id = options.skillId();
    if (!id) return;
    const next = !row.enabled;
    toggling++;
    // A read that started before this toggle answers with the old state; drop it when it lands.
    reads++;
    setToggleError(undefined);
    setPending((current) => new Set(current).add(row.key));
    setRows((list) => list?.map((item) => (item.key === row.key ? { ...item, enabled: next } : item)));
    try {
      const answer = await setSkillAgent(id, row.key, next, options.gateway);
      if (disposed) return;
      // The relay suffixes the agent ID and avatar of a PUT answer. Keep the row identity and take only the state.
      setRows((list) => list?.map((item) => (item.key === row.key ? { ...item, enabled: answer.enabled, canToggle: answer.canToggle } : item)));
    } catch (cause) {
      if (disposed) return;
      setRows((list) => list?.map((item) => (item.key === row.key ? { ...item, enabled: row.enabled } : item)));
      setToggleError(cause instanceof Error ? cause.message : "Unable to update the agent.");
    } finally {
      toggling--;
      // A read that started while this toggle ran may have read the old state too; drop it as well.
      reads++;
      if (!disposed) {
        setPending((current) => {
          const nextSet = new Set(current);
          nextSet.delete(row.key);
          return nextSet;
        });
      }
    }
  };

  const retry = () => {
    setReadError(undefined);
    return read();
  };

  return {
    rows,
    pending,
    readError,
    toggleError,
    toggle,
    retry,
    focus: () => { void read(); },
    enabledNames: () => (rows() ?? []).filter((row) => row.enabled).map((row) => row.agentName),
  };
}
