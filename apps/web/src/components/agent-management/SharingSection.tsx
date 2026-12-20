import { For, Show } from "solid-js";
import type { Team } from "../../api/teams";
import { Icon } from "../ui/Icon";
import { Switch } from "../ui/Switch";
import { TeamTile } from "../ui/TeamTile";

const everyoneLabel = "Everyone in the company can chat with this agent";

/** The Sharing block of the Settings panel: team chips and the Everyone switch. Shown when either has something to show. */
export function SharingSection(props: {
  agentName: string;
  /** The teams the requester may assign. Empty hides the lead, the chips and the hint. */
  teams: Team[];
  superadmin: boolean;
  selected: string[];
  onToggle: (teamId: string) => void;
  /** Undefined hides the switch. */
  everyone: { value: boolean; onChange: (next: boolean) => void } | undefined;
  disabled: boolean;
}) {
  return <Show when={props.teams.length > 0 || props.everyone}>
    <section class="agent-sharing" aria-labelledby="agent-sharing-title">
      <h3 id="agent-sharing-title">Sharing</h3>
      <Show when={props.teams.length > 0}>
        <p class="agent-sharing-lead">Members of its teams can chat with {props.agentName}.{props.superadmin ? "" : " You can change only the teams you belong to."}</p>
        <div class="agent-sharing-label" id="agent-sharing-teams">Teams</div>
        <div class="agent-team-chips" role="group" aria-labelledby="agent-sharing-teams">
          <For each={props.teams}>{(team) => <button type="button" class="agent-team-chip" aria-pressed={props.selected.includes(team.id)}
            disabled={props.disabled} onClick={() => props.onToggle(team.id)}>
            <TeamTile color={team.color} icon={team.icon} size={24} shape="round" />
            {team.name}
            <Show when={props.selected.includes(team.id)}><Icon name="check" aria-hidden="true" /></Show>
          </button>}</For>
        </div>
      </Show>
      <Show when={props.everyone}>{(everyone) => <div class="agent-sharing-switch">
        <Switch label={everyoneLabel} checked={everyone().value} disabled={props.disabled} onChange={everyone().onChange} />
        <span>
          <b>{everyoneLabel}</b>
          <Show when={props.teams.length > 0}><span class="agent-sharing-hint">When off, only members of its teams can.</span></Show>
        </span>
      </div>}</Show>
    </section>
  </Show>;
}
