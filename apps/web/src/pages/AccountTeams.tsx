import { A } from "@solidjs/router";
import { For, Show, createMemo, createResource, createSignal } from "solid-js";
import { fetchAgents } from "../api/agents";
import type { MyTeam, TeamMemberProfile } from "../api/teams";
import type { Agent } from "../api/types";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { ListGroupLabel, ListRow, ListRows, SettingsPage } from "../components/settings";
import { UserAvatar } from "../components/UserAvatar";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { TeamTile } from "../components/ui/TeamTile";
import { type AccountTeamGateway, useAccountTeams } from "../lib/account-teams";
import { useRequester } from "../lib/requester";
import { TeamDetail } from "./Teams";
import "./AccountTeams.css";

export function AccountTeams() {
  const state = useAccountTeams();
  const catalogScope = createMemo(() => {
    const names = state.gateways().filter((gateway) => gateway.teams()?.some((team) => team.agentIds.length)).map((gateway) => gateway.name);
    return names.length ? JSON.stringify(names) : false;
  });
  const [agents] = createResource(catalogScope, () => fetchAgents().catch(() => []));
  const agentsById = createMemo(() => {
    const catalog = agents.state === "ready" || agents.state === "refreshing" ? agents.latest : [];
    return new Map(catalog.map((agent) => [agent.id, agent]));
  });

  return (
    <SettingsPage account title="Your teams" lead="Teams decide which agents you can chat with. Ask an admin to add you to a team or take you off one.">
      <Show when={state.linkListFailed()}>
        <Notice onAction={state.retryLinks}>Could not list linked gateways.</Notice>
      </Show>
      <For each={state.gateways()}>
        {(gateway) => <GatewayTeams gateway={gateway} agents={agentsById()} />}
      </For>
      <Show when={state.gateways().length === 0 && !state.linkListFailed()}>
        <Show when={state.loadingGateways()} fallback={<p class="settings-note">No multi-user gateways to show.</p>}>
          <p class="settings-note" role="status">Checking gateways…</p>
        </Show>
      </Show>
    </SettingsPage>
  );
}

function GatewayTeams(props: { gateway: AccountTeamGateway; agents: Map<string, Agent> }) {
  const gateway = props.gateway;
  const localRequester = gateway.name === undefined ? useRequester(() => undefined) : undefined;
  const isSuperadmin = () => localRequester?.().isSuperadmin === true;
  const [editing, edit] = createSignal<MyTeam>();
  return (
    <section class="settings-group" aria-label={gateway.label}>
      <ListGroupLabel icon="server"
        right={<Show when={isSuperadmin()}><A href="/settings/admin/teams">Manage in Administration</A></Show>}>
        {gateway.label}
      </ListGroupLabel>
      <Show when={gateway.loading() && !gateway.teams()}><Skeleton rows={2} /></Show>
      <Show when={gateway.failed()}>
        <Notice onAction={gateway.retry}>Couldn’t load your teams from {gateway.name ?? "this gateway"}.</Notice>
      </Show>
      <Show when={gateway.teams()}>{(teams) => (
        <Show when={teams().length > 0} fallback={
          <EmptyState icon="users" title={gateway.name === undefined ? "You’re not in a team" : `You’re not in a team on ${gateway.name}`}>
            You can chat only with agents shared with everyone. Ask an admin to add you to a team.
          </EmptyState>
        }>
          <ListRows>
            <For each={teams().toSorted((a, b) => Number(a.allUsers) - Number(b.allUsers))}>
              {(team) => <TeamRow team={team} callerId={gateway.user()?.id} agents={props.agents}
                onEdit={gateway.name === undefined && team.canManage && !isSuperadmin() ? () => edit(team) : undefined} />}
            </For>
          </ListRows>
        </Show>
      )}</Show>
      <Show when={editing()} keyed>
        {(team) => <TeamDetail team={team} isAdmin membersOnly onClose={() => edit(undefined)} onMembersChanged={gateway.retry} />}
      </Show>
    </section>
  );
}

const memberName = (member: TeamMemberProfile) => member.name || member.email || member.id;

function TeamRow(props: { team: MyTeam; callerId?: string; agents: Map<string, Agent>; onEdit?: () => void }) {
  const teamAgents = () => props.team.agentIds.flatMap((id) => props.agents.get(id) ?? []);
  const members = () => props.team.members ?? [];
  const peopleNames = () => members().map((member) => member.id === props.callerId ? "You" : memberName(member)).join(", ");
  return (
    <ListRow
      tile={<TeamTile color={props.team.color} icon={props.team.icon} />}
      name={props.team.name}
      description={props.team.description}
      under={<>
        <Show when={props.team.allUsers || members().length > 0}>
          <span>
            <b>People</b>
            <Show when={!props.team.allUsers} fallback={`All ${props.team.memberCount} users`}>
              <span class="team-faces">
                <For each={members()}>{(member) => <UserAvatar name={memberName(member).trim().slice(0, 1)} image={member.image} class="team-face" />}</For>
              </span>
              {peopleNames()}
            </Show>
          </span>
        </Show>
        <Show when={teamAgents().length > 0}>
          <span>
            <b>Agents</b>
            <span class="team-faces">
              <For each={teamAgents()}>{(agent) => <span class="team-face" aria-hidden="true"><AgentAvatarFill avatar={agent.avatar} agentId={agent.id} draggable={false} /></span>}</For>
            </span>
            {teamAgents().map((agent) => agent.name).join(", ")}
          </span>
        </Show>
      </>}
      actions={props.onEdit ? <Button size="sm" onClick={() => props.onEdit?.()}>Edit members</Button> : undefined}
    />
  );
}
