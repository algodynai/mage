import { createMemo, createSignal } from "solid-js";
import { fetchAgents } from "../../api/agents";
import { fetchMainAgentPreference } from "../../api/main-agent";
import type { OpenLoop } from "../../api/open-loops";
import type { Recipient } from "./reply";

/**
 * The agents that a message from this page can go to: those with continuous sessions. The gateway lists only the
 * agents that the user can use. An agent of a linked gateway is listed only after that gateway gave its Open loops
 * list: an older one ignores the first message of a new thread and answers with success.
 */
export function createAgents() {
  const [all, setAll] = createSignal<Recipient[]>([]);
  const [heard, setHeard] = createSignal<ReadonlySet<string>>(new Set());
  const [main, setMain] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);
  const list = createMemo(() => all().filter(({ gateway }) => !gateway || heard().has(gateway)));
  const lacks = (gateway: string) => !all().some((agent) => agent.gateway === gateway);
  let reading = false;
  // The gateways that answered while a read ran: that read can be too early for their agents.
  const late = new Set<string>();
  const load = async () => {
    if (reading) return;
    reading = true;
    setFailed(false);
    try {
      const [agents, preference] = await Promise.all([fetchAgents(), fetchMainAgentPreference().catch(() => undefined)]);
      setMain(preference?.accessible ? preference.mainAgentId ?? undefined : undefined);
      setAll(agents.filter((agent) => agent.durable)
        .map(({ id, name, avatar, gateway }) => ({ id, name, ...(avatar && { avatar }), ...(gateway && { gateway }) })));
    } catch {
      setFailed(true);
      late.clear();
    } finally {
      reading = false;
      const again = [...late].some(lacks);
      late.clear();
      if (again) void load();
    }
  };
  void load();
  return {
    list,
    failed,
    load,
    /** A linked gateway gave its list, for the first time or after a failure. */
    answered: (gateway: string) => {
      setHeard((current) => new Set(current).add(gateway));
      if (reading) late.add(gateway);
      // An offline gateway leaves its agents out of the agent list.
      else if (lacks(gateway)) void load();
    },
    /** The link ended: its agents leave the picker. A chosen one stays chosen, so that no text changes its way. */
    unlinked: (gateway: string) => setHeard((current) => new Set([...current].filter((name) => name !== gateway))),
    /** The main agent of the user, else the first one. */
    first: () => list().find((agent) => agent.id === main()) ?? list()[0],
    /** The picker of an item also holds its own agent, which can be borrowed. */
    with: (own: OpenLoop["agent"], gateway?: string): Recipient[] => list().some((agent) => agent.id === own.id)
      ? list() : [{ ...own, ...(gateway && own.id.endsWith("@" + gateway) && { gateway }) }, ...list()],
  };
}
