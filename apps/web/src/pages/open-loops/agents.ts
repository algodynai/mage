import { createSignal } from "solid-js";
import { fetchAgents } from "../../api/agents";
import { fetchMainAgentPreference } from "../../api/main-agent";
import type { OpenLoop } from "../../api/open-loops";

type Agent = OpenLoop["agent"];

/**
 * The agents that a message from this page can go to: those with continuous sessions, without the agents of
 * linked gateways. The gateway lists only the agents that the user can use.
 */
export function createAgents() {
  const [list, setList] = createSignal<Agent[]>([]);
  const [main, setMain] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);
  let reading = false;
  const load = async () => {
    if (reading) return;
    reading = true;
    setFailed(false);
    try {
      const [agents, preference] = await Promise.all([fetchAgents(), fetchMainAgentPreference().catch(() => undefined)]);
      setMain(preference?.accessible ? preference.mainAgentId ?? undefined : undefined);
      setList(agents.filter((agent) => agent.durable && !agent.gateway)
        .map(({ id, name, avatar }) => ({ id, name, ...(avatar && { avatar }) })));
    } catch {
      setFailed(true);
    } finally {
      reading = false;
    }
  };
  void load();
  return {
    list,
    failed,
    load,
    /** The main agent of the user, else the first one. */
    first: () => list().find((agent) => agent.id === main()) ?? list()[0],
    /** The picker of an item also holds its own agent, which can be borrowed. */
    with: (own: Agent) => list().some((agent) => agent.id === own.id) ? list() : [own, ...list()],
  };
}
