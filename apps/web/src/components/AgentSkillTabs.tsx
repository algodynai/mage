import { For, createResource, type JSX } from "solid-js";
import { fetchAgents } from "../api/agents";
import type { SkillRow } from "../api/skills";
import { AgentAvatarFill } from "./AgentAvatarFill";

// One tab per agent that owns workspace skills. The caller keeps the selected tab and renders each row as an <li>.
export function AgentSkillTabs(props: { flat?: boolean; workspaceOrder?: boolean; disabled?: boolean; rows: SkillRow[]; selected: string | undefined; onSelect: (agentId: string) => void; renderRow: (row: SkillRow) => JSX.Element }) {
  const [agents] = createResource(() => fetchAgents().catch(() => []));
  const avatarOf = (agentId: string) => agents.latest?.find((agent) => agent.id === agentId)?.avatar;
  const agentTabs = () => {
    const tabs = new Map<string, { id: string; name: string; count: number }>();
    for (const row of props.rows) {
      const id = row.agentId ?? "";
      const tab = tabs.get(id) ?? { id, name: row.agentName ?? id, count: 0 };
      tab.count += 1; tabs.set(id, tab);
    }
    const ordered = [...tabs.values()];
    return props.workspaceOrder ? ordered : ordered.sort((a, b) => a.name.localeCompare(b.name));
  };
  const activeAgent = () => agentTabs().find((tab) => tab.id === props.selected)?.id ?? agentTabs()[0]?.id;
  const moveTab = (event: KeyboardEvent) => {
    const tabs = agentTabs(); const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (props.disabled || !step || !tabs.length) return;
    event.preventDefault();
    const nextIndex = (tabs.findIndex((tab) => tab.id === activeAgent()) + step + tabs.length) % tabs.length;
    props.onSelect(tabs[nextIndex].id);
    (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus();
  };
  return <>
    <div class="skills-tabs" role="tablist" aria-label="Agents" onKeyDown={moveTab}><For each={agentTabs()}>{(tab) => <button type="button" role="tab" class="skills-tab" disabled={props.disabled} aria-selected={activeAgent() === tab.id} tabindex={activeAgent() === tab.id ? 0 : -1} onClick={() => props.onSelect(tab.id)}>
      <span class="skills-tab-avatar" aria-hidden="true"><AgentAvatarFill avatar={avatarOf(tab.id)} agentId={tab.id} /></span>
      {tab.name}<span class="skills-tab-count">{tab.count}</span></button>}</For></div>
    <div role="tabpanel" aria-label={agentTabs().find((tab) => tab.id === activeAgent())?.name}><ul class={props.flat ? "list-rows" : "skills-list"}><For each={props.rows.filter((row) => (row.agentId ?? "") === activeAgent())}>{props.renderRow}</For></ul></div>
    <style>{`
      .skills-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0; }
      .skills-tab { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; height: 30px; padding: 0 10px 0 4px; border: 0; border-radius: var(--r-full); box-shadow: inset 0 0 0 1px var(--line-control); background: transparent; color: var(--ink-muted); font: 500 13px/18px var(--font); cursor: pointer; white-space: nowrap; }
      .skills-tab:hover:not(:disabled) { background: var(--hover); color: var(--ink); }
      .skills-tab:disabled { opacity: .55; cursor: default; }
      .skills-tab:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
      .skills-tab[aria-selected=true] { background: var(--ink); color: var(--surface); box-shadow: none; }
      .skills-tab[aria-selected=true] .skills-tab-count { color: color-mix(in oklch, var(--surface) 70%, transparent); }
      .skills-tab-avatar { display: inline-grid; place-items: center; width: 22px; height: 22px; overflow: hidden; border-radius: 999px; background: var(--raised); color: var(--ink-muted); font-size: 12px; font-weight: 700; }
      .skills-tab-avatar img { width: 100%; height: 100%; object-fit: cover; }
      .skills-tab-count { color: var(--ink-faint); font-weight: 400; font-variant-numeric: tabular-nums; }
      .skills-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line-control); border-radius: 12px; background: var(--surface); }
      .skills-list > li { padding: 14px 16px; border-bottom: 1px solid var(--line); }
      .skills-list > li:last-child { border-bottom: 0; }
    `}</style>
  </>;
}
