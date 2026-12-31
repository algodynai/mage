import { createEffect, createMemo, createSignal, on } from "solid-js";
import { fetchOpenLoops, type OpenLoop } from "../../api/open-loops";

/**
 * The memory loops of one agent that its private memory does not have: those of rooms and team runs. They come
 * from the gateway that owns the agent. It reads them when the panel opens, and each time the panel stops to load.
 */
export function createSharedLoops(agent: () => { id: string; gateway?: string } | undefined, loading: () => boolean) {
  const [read, setRead] = createSignal<{ agentId: string; loops: OpenLoop[] }>();
  const [failed, setFailed] = createSignal<string>();
  let latest = 0;
  const reload = async () => {
    const current = agent();
    if (!current) return;
    const number = ++latest;
    // A failed read, or a list that cannot be read, keeps the last loops, and the panel says so.
    const loops = await fetchOpenLoops(current.gateway).then(({ items }) => items.filter((item) =>
      item.agent.id === current.id && item.type === "loop"
        && (item.place.opens === "room" || item.place.opens === "runs"))).catch(() => undefined);
    if (number !== latest) return;
    setFailed(loops ? undefined : current.id);
    if (loops) setRead({ agentId: current.id, loops });
  };
  const key = createMemo(() => JSON.stringify([agent()?.id, agent()?.gateway]));
  createEffect(on([key, loading], ([, busy]) => { if (!busy) void reload(); }));
  return {
    failed: () => failed() !== undefined && failed() === agent()?.id,
    reload: () => void reload(),
    loops: () => { const shown = read(); return shown && shown.agentId === agent()?.id ? shown.loops : []; },
  };
}
