import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { rawAgentId, type GatewayName } from "../../api/gateway";
import { fetchForks, fetchTeams, type AgentFork, type Team } from "../../api/teams";
import { useRequester } from "../../lib/requester";

/**
 * Who may assign an agent to teams, on the agent's own gateway, and what is assigned now.
 * It asks the gateway only for multi-user staff and follows the Edit agent page's rules:
 * chips show once teams and forks loaded, unless the agent is private and none of its teams is yours.
 */
export function createTeamAccess(agentId: string, gateway: GatewayName) {
  const requester = useRequester(() => gateway);
  const [loaded, setLoaded] = createSignal<{ teams: Team[]; forks: AgentFork[] }>();
  let version = 0;
  let disposed = false;
  onCleanup(() => { disposed = true; });

  async function load() {
    const current = ++version;
    try {
      const [teams, forks] = await Promise.all([fetchTeams(gateway), fetchForks(gateway)]);
      if (!disposed && current === version) setLoaded({ teams, forks });
    } catch {
      // A failed first read shows no chips. A failed read after a save keeps what the page already knew.
    }
  }
  const eligible = () => { const current = requester(); return current.ready && current.multiUser && current.isStaff; };
  createEffect(() => { if (eligible()) void load(); else version++; });

  const superadmin = () => requester().isSuperadmin;
  const fork = createMemo(() => loaded()?.forks.find((entry) => entry.forkAgentId === rawAgentId(agentId, gateway)));
  const canManageFork = () => superadmin() || !!fork()?.assignment.teamIds.some((id) => loaded()?.teams.some((team) => team.id === id && team.canManage));
  const shown = () => eligible() && !!loaded() && (!fork() || fork()!.public || canManageFork());

  return {
    superadmin,
    /** The teams the requester may assign, in the gateway's order. Empty while the chips are hidden. */
    teams: createMemo(() => shown() ? loaded()!.teams.filter((team) => team.canManage) : []),
    /** The teams the agent is in on the gateway. Undefined until they are read. */
    assigned: createMemo(() => loaded() ? fork()?.assignment.teamIds ?? [] : undefined),
    reload: load,
  };
}
