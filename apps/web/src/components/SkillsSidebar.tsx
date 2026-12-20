import { useGatewayModes } from "../lib/account-teams";
import { useLocation, useNavigate } from "@solidjs/router";
import { For, Show, createMemo } from "solid-js";
import { skillsCategory, skillsCategoryPath, type SkillsCategory } from "../api/skills";
import { namedGateway } from "../lib/gateway-choice";
import { decodeRouteParam, stripBase } from "../lib/path";
import { findSkillAgent, groupAgentSkills, useSkillsSidebarState } from "../lib/skills-sidebar";
import { useSectionGateways } from "../lib/section-gateway";
import { SidebarChild, SidebarGatewayPicker, SidebarGroup, SidebarHeader, SidebarItem, SidebarNav, SidebarPickerSlot } from "./SidebarLayout";
import type { SectionSidebarProps } from "./SectionSidebars";
import { SkillAgentAvatar } from "./SkillAgentAvatar";

export function SkillsSidebar(props: SectionSidebarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const state = useSkillsSidebarState();
  const { anyMultiUser } = useGatewayModes();
  const gateways = useSectionGateways();
  const activeLocation = () => props.pendingLocation?.() ?? location;
  const query = createMemo(() => new URLSearchParams(activeLocation().search));
  const gateway = () => props.isCurrentSection ? namedGateway(query().getAll("gateway")) : gateways.chosen("skills");
  const detailId = () => /^\/skills\/([^/]+)/.exec(stripBase(activeLocation().pathname))?.[1];
  const detail = () => {
    const id = detailId();
    return props.isCurrentSection && id ? state.detail(gateway(), decodeRouteParam(id)) : undefined;
  };
  const current = createMemo<SkillsCategory | undefined>(() => {
    if (!props.isCurrentSection) return;
    if (!detailId()) return skillsCategory(query());
    const skill = detail();
    if (skill?.kind === "agent" && skill.agentId) return { view: "agents", agent: skill.agentId };
    if (skill?.kind === "user") return { view: skill.canManage ? "yours" : "shared" };
  });
  const list = () => state.list(gateway());
  const agentGroups = createMemo(() => groupAgentSkills(list()?.agent ?? []).filter((agent) => agent.id));
  const activeAgent = createMemo(() => {
    const category = current();
    if (category?.view === "agents") return findSkillAgent(agentGroups(), category.agent, gateway())?.id ?? category.agent;
  });
  const agents = createMemo(() => {
    const groups: { id: string; name: string; count?: number }[] = agentGroups().map(({ id, name, rows }) =>
      ({ id, name, count: rows.length }));
    const skill = detail();
    if (skill?.kind === "agent" && skill.agentId && !groups.some((agent) => agent.id === activeAgent())) {
      groups.push({ id: skill.agentId, name: skill.agentName ?? skill.agentId, count: undefined });
      groups.sort((a, b) => a.name.localeCompare(b.name));
    }
    return new Map(groups.map((agent) => [agent.id, agent]));
  });
  const chooseGateway = (name?: string) => {
    if (!props.isCurrentSection) {
      gateways.remember("skills", name);
      return;
    }
    const category = detailId() ? { view: "yours" as const } : skillsCategory(query());
    navigate(skillsCategoryPath({ view: category.view }, name));
  };
  const addMenu = () => {
    const visit = state.visit();
    return props.isCurrentSection && !props.collapsed() && !detailId() && visit?.gateway === gateway() ? visit?.add : undefined;
  };
  return <SidebarNav label="Skills">
    <SidebarHeader title="Skills" action={{
      label: "Add skill", icon: "plus", disabled: addMenu()?.disabled() ?? true, busy: addMenu()?.busy(),
      expanded: addMenu()?.expanded("sidebar") ?? false, onClick: (event) => addMenu()?.toggle(event, "sidebar"),
    }} />
    <SidebarPickerSlot>
      <SidebarGatewayPicker names={state.gatewayNames()} value={gateway()} onChange={chooseGateway} />
    </SidebarPickerSlot>
    <SidebarGroup>
      <SidebarItem icon="user" href={skillsCategoryPath({ view: "yours" }, gateway())} current={current()?.view === "yours"} count={list()?.mine.length}>Your skills</SidebarItem>
      <Show when={anyMultiUser()}>
        <SidebarItem icon="users" href={skillsCategoryPath({ view: "shared" }, gateway())} current={current()?.view === "shared"} count={list()?.sharedWithMe.length}>Shared with me</SidebarItem>
      </Show>
      <SidebarItem icon="bot" href={skillsCategoryPath({ view: "agents" }, gateway())} current={current()?.view === "agents" && !activeAgent()} count={list()?.agent.length}>All agents</SidebarItem>
    </SidebarGroup>
    <Show when={agents().size}><SidebarGroup label="Agents">
      <For each={Array.from(agents().keys())}>{(id) => <SidebarChild
        indented={false}
        href={skillsCategoryPath({ view: "agents", agent: id }, gateway())}
        current={activeAgent() === id}
        avatar={<SkillAgentAvatar id={id} gateway={gateway()} />}
        count={agents().get(id)?.count}>{agents().get(id)?.name}</SidebarChild>}</For>
    </SidebarGroup></Show>
  </SidebarNav>;
}
