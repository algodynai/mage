import { createSignal, runWithOwner } from "solid-js";
import { fetchGatewayList, forgetGatewayList, type GatewayName } from "../../api/gateway";
import { fetchOpenLoops, type OpenLoopList } from "../../api/open-loops";

/** A linked gateway, as its last read left it. */
type Link = {
  /** It answered or failed at least once. */
  settled?: boolean;
  answers?: boolean;
  down?: "silent" | "old";
  /** **Try again** runs. */
  retrying?: boolean;
  /** How often **Try again** failed. */
  failures?: number;
};

/** A linked gateway whose items are missing from the list. */
export type Away = {
  gateway: string; old: boolean; retrying: boolean; failures: number;
  /** Its agents that were in one of its lists. */
  agents: string[];
};

/**
 * Reads the list of this gateway and of each linked gateway. Each gateway has its own read: one at a time, with
 * one more when a change comes during it, so a slow gateway delays only its own items.
 */
export function createGatewayReads(on: {
  listed: (gateway: GatewayName, list: OpenLoopList, read: number) => void;
  /** This gateway failed. */
  failed: () => void;
  /** A linked gateway gave no list: its items leave. */
  silent: (gateway: string) => void;
  /** The link is gone. */
  removed: (gateway: string) => void;
  /** The linked gateways of the drafts: an earlier visit of the page can have left them. */
  drafted: () => string[];
  /** A linked gateway answered for the first time, or after a failure. */
  answered: (gateway: string) => void;
  done: () => void;
}) {
  // Undefined until the first read of the names ended.
  const [links, setLinks] = createSignal<ReadonlyMap<string, Link>>();
  const busy = new Set<GatewayName>();
  const again = new Set<GatewayName>();
  const counts = new Map<GatewayName, number>();
  const agents = new Map<string, Map<string, string>>();
  /** Who waits for a list of a read with the number `from` or a later one. */
  const waiters = new Set<{ gateway: GatewayName; from: number; done: (listed: boolean) => void }>();
  let stopped = false;

  const update = (gateway: string, change: Link) => setLinks((current) => {
    const link = current?.get(gateway);
    return link ? new Map(current).set(gateway, { ...link, ...change }) : current;
  });
  const gone = (gateway: GatewayName) => stopped || (gateway !== undefined && !links()?.has(gateway));

  const read = async (gateway: GatewayName) => {
    if (busy.has(gateway)) return void again.add(gateway);
    busy.add(gateway);
    const number = (counts.get(gateway) ?? 0) + 1;
    counts.set(gateway, number);
    // A read that ran already when **Try again** was pressed is not the read of the button.
    const retry = gateway !== undefined && !!links()?.get(gateway)?.retrying;
    let listed = false;
    try {
      const list = await fetchOpenLoops(gateway);
      if (gone(gateway)) return;
      if (gateway !== undefined) {
        const answers = links()!.get(gateway)!.answers;
        const seen = agents.get(gateway) ?? new Map<string, string>();
        // An agent of this computer in a linked room has no suffix.
        for (const { agent } of list.items) if (agent.id.endsWith("@" + gateway)) seen.set(agent.id, agent.name);
        agents.set(gateway, seen);
        on.listed(gateway, list, number);
        update(gateway, { settled: true, answers: true, down: undefined, retrying: false });
        if (!answers) on.answered(gateway);
      } else on.listed(gateway, list, number);
      listed = true;
    } catch (error) {
      if (gone(gateway)) return;
      if (gateway === undefined) return on.failed();
      const { status, code } = error as { status?: number; code?: string };
      // The relay itself says that the link is gone. The next read of the names tells.
      const unlinked = code === "unknown_gateway" || code === "relay_unavailable";
      if (unlinked) forgetGatewayList();
      const link = links()!.get(gateway)!;
      on.silent(gateway);
      update(gateway, {
        settled: true, answers: false,
        down: unlinked ? undefined : status === 404 ? "old" : "silent",
        ...(retry && { retrying: false, failures: (link.failures ?? 0) + 1 }),
      });
    } finally {
      busy.delete(gateway);
      for (const waiter of [...waiters]) {
        if (waiter.gateway !== gateway || (number < waiter.from && !gone(gateway))) continue;
        waiters.delete(waiter);
        waiter.done(listed);
      }
      on.done();
      if (again.delete(gateway) && !gone(gateway)) void read(gateway);
    }
  };

  /** A failed read of the names is no answer: the known ones stay. */
  const readLinks = async () => {
    // The read is shared, so the end of this page must not fail it.
    const found = await runWithOwner(null, () => fetchGatewayList(AbortSignal.timeout(10_000)))!.then(
      (list) => list.state === "ready" ? list.names : [], () => undefined);
    if (stopped) return;
    const known = [...links()?.keys() ?? []];
    const names = found ?? known;
    setLinks((current) => new Map(names.map((name) => [name, current?.get(name) ?? {}])));
    // A failed read says nothing about the links of the drafts.
    const before = new Set([...known, ...found ? on.drafted() : []]);
    for (const name of [...before].filter((name) => !names.includes(name))) {
      agents.delete(name);
      again.delete(name);
      on.removed(name);
    }
    for (const name of names) void read(name);
  };

  return {
    refresh: () => {
      void read(undefined);
      void readLinks();
    },
    /** Reads one list again. True when a read that starts from now on gave the list. */
    next: (gateway: GatewayName) => new Promise<boolean>((done) => {
      waiters.add({ gateway, from: (counts.get(gateway) ?? 0) + 1, done });
      void read(gateway);
    }),
    retry: (gateway: string) => {
      if (links()?.get(gateway)?.retrying) return;
      update(gateway, { retrying: true });
      void read(gateway);
    },
    linked: (gateway: string) => !!links()?.has(gateway),
    /** The number of the last read of a gateway that started. */
    count: (gateway: GatewayName) => counts.get(gateway) ?? 0,
    settled: () => !!links() && [...links()!.values()].every((link) => link.settled),
    away: (): Away[] => [...links() ?? []].flatMap(([gateway, link]) => link.down ? [{
      gateway, old: link.down === "old", retrying: !!link.retrying, failures: link.failures ?? 0,
      agents: [...agents.get(gateway)?.values() ?? []],
    }] : []),
    stop: () => { stopped = true; },
  };
}
