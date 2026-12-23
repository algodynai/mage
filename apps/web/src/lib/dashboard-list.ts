import { useLocation } from "@solidjs/router";
import { batch, createComputed, createSignal, getOwner, onCleanup, runWithOwner, type Accessor } from "solid-js";
import { fetchAgents } from "../api/agents";
import { dropCached, loadCached, peekCached, putCached } from "../api/cache";
import { deleteDashboard, fetchDashboards, setDashboardPinned, type DashboardRow } from "../api/dashboards";
import { fetchGatewayList, forgetGatewayList, gatewayKey, type GatewayList, type GatewayName } from "../api/gateway";
import type { Agent } from "../api/types";
import { isRefusal, type CachedQuery } from "./cached-read";
import { dashboardGatewayValue, type DashboardScope } from "./dashboard-scope";

type GatewayNames = GatewayList | { state: "loading" | "failed" };
type DashboardResponse = Awaited<ReturnType<typeof fetchDashboards>>;
type GatewayDashboards = { state: "loading" | "ready" | "failed"; data?: DashboardResponse; retrying?: boolean };
export type LocatedDashboard = { gateway: GatewayName; dashboard: DashboardRow };
type ScopeData = {
  entries: Accessor<ReadonlyMap<GatewayName, GatewayDashboards>>;
  pins: Accessor<ReadonlyMap<string, boolean>>;
  confirmPin: (row: LocatedDashboard, pinned: boolean) => void;
  forget: (row: LocatedDashboard) => void;
};
const rowKey = ({ gateway, dashboard }: LocatedDashboard) => gatewayKey(gateway, dashboard.id);

/** The last good response of a gateway. The page and the sidebar show it while a visit reloads or a gateway is down. */
export const dashboardsQuery = (gateway: GatewayName): CachedQuery<DashboardResponse> =>
  ({ key: gatewayKey(gateway, "dashboards"), read: () => fetchDashboards(gateway) });
const lastGood = {
  get: (gateway: GatewayName) => peekCached<DashboardResponse>(dashboardsQuery(gateway).key),
  set: (gateway: GatewayName, data: DashboardResponse) => putCached(dashboardsQuery(gateway).key, data),
};

export function dashboardGatewayLabel(gateway: GatewayName) {
  return gateway ?? "This computer";
}

function createDashboardList() {
  const [names, setNames] = createSignal<GatewayNames>({ state: "loading" });
  const [knownNames, setKnownNames] = createSignal<readonly string[]>();
  const [agents, setAgents] = createSignal<Agent[]>([]);
  const [lists, setLists] = createSignal(new Map<GatewayName, ScopeData>());
  const [pendingPins, setPendingPins] = createSignal(new Set<string>());
  let namesVersion = 0;

  function readGatewayNames(refresh = false) {
    if (!refresh && namesVersion > 0) return;
    if (refresh) forgetGatewayList();
    const version = ++namesVersion;
    setNames({ state: "loading" });
    // The configured names are shared for the router, including after a page unmounts.
    void Promise.resolve()
      .then(() => fetchGatewayList(AbortSignal.timeout(15_000)))
      .catch(() => ({ state: "failed" as const }))
      .then((result) => {
        if (version !== namesVersion) return;
        batch(() => {
          if (result.state !== "failed") setKnownNames(result.state === "ready" ? result.names : []);
          setNames(result);
        });
      });
  }

  function gateways(scope: DashboardScope, linkedNames?: readonly string[]): GatewayName[] {
    const current = names();
    const linked = linkedNames ?? (current.state === "ready" ? current.names : []);
    if (scope.kind === "local") return [undefined];
    if (scope.kind === "all") return [undefined, ...linked];
    return linked.includes(scope.name) ? [scope.name] : [];
  }

  function read(scope: DashboardScope) {
    const data = lists().get(dashboardGatewayValue(scope));
    const entries = data?.entries();
    const pins = data?.pins();
    // The known names hold while the list is read again and after a failed read, so linked rows stay in place.
    const state = names().state;
    const visibleGateways = new Set(gateways(scope, state === "loading" || state === "failed" ? knownNames() : undefined));
    const hosts = [...visibleGateways].map((gateway) => ({ gateway, ...entries?.get(gateway) }));
    const rows = { owned: [] as LocatedDashboard[], shared: [] as LocatedDashboard[] };
    const pinned: LocatedDashboard[] = [];
    const known = { owned: 0, shared: 0, pinned: [] as LocatedDashboard[] };
    const discovered = knownNames();
    const sidebarGateways = gateways(scope, discovered ?? []);
    let knownEveryHost = sidebarGateways.length > 0 && (scope.kind === "local" || discovered !== undefined);
    for (const gateway of sidebarGateways) {
      const visible = visibleGateways.has(gateway);
      const data = (visible ? entries?.get(gateway)?.data : undefined) ?? lastGood.get(gateway);
      if (!data) knownEveryHost = false;
      for (const view of ["owned", "shared"] as const) {
        const dashboards = view === "owned"
          ? [...data?.owned ?? [], ...data?.unclaimed ?? []]
          : data?.shared ?? [];
        for (const dashboard of dashboards) {
          const pin = pins?.get(gatewayKey(gateway, dashboard.id));
          const row = { gateway, dashboard: pin === undefined ? dashboard : { ...dashboard, pinned: pin } };
          if (visible) {
            rows[view].push(row);
            if (row.dashboard.pinned) pinned.push(row);
          }
          known[view]++;
          if (row.dashboard.pinned) known.pinned.push(row);
        }
      }
    }
    const waitingForNames = scope.kind !== "local" && names().state === "loading";
    return {
      hosts,
      ...rows,
      pinned,
      /** Last-known sidebar numbers. Counts are undefined while any gateway has never loaded. */
      sidebar: {
        owned: knownEveryHost ? known.owned : undefined,
        shared: knownEveryHost ? known.shared : undefined,
        pinned: known.pinned,
      },
      complete: !waitingForNames && (scope.kind === "local" || names().state !== "failed") && hosts.length > 0 && hosts.every((host) => host.state === "ready"),
      loading: waitingForNames || hosts.some((host) => !host.state || host.state === "loading"),
    };
  }

  function load(scope: DashboardScope) {
    const owner = getOwner();
    const [entries, setEntries] = createSignal(new Map<GatewayName, GatewayDashboards>());
    const [pins, setPins] = createSignal(new Map<string, boolean>());
    const [pinError, setPinError] = createSignal<string>();
    const requests = new Map<GatewayName, object>();
    const deleted = new Set<string>();
    const confirmedPins = new Map<string, boolean>();
    let active = true;
    onCleanup(() => {
      active = false;
      setPins(new Map(confirmedPins));
    });
    setLists((previous) => new Map(previous).set(dashboardGatewayValue(scope), { entries, pins, confirmPin, forget }));
    const setEntry = (gateway: GatewayName, entry: GatewayDashboards) =>
      setEntries((previous) => new Map(previous).set(gateway, entry));

    function confirmPin(row: LocatedDashboard, pinned: boolean) {
      const good = lastGood.get(row.gateway);
      if (good) {
        const mark = (dashboard: DashboardRow) => dashboard.id === row.dashboard.id ? { ...dashboard, pinned } : dashboard;
        lastGood.set(row.gateway, { ...good, owned: good.owned.map(mark), shared: good.shared.map(mark) });
      }
      if (!entries().has(row.gateway)) return;
      const key = rowKey(row);
      confirmedPins.set(key, pinned);
      setPins((current) => new Map(current).set(key, pinned));
    }

    function withoutDeleted(data: DashboardResponse, gateway: GatewayName): DashboardResponse {
      if (!deleted.size) return data;
      const keep = (dashboard: DashboardRow) => !deleted.has(gatewayKey(gateway, dashboard.id));
      return {
        ...data,
        owned: data.owned.filter(keep),
        shared: data.shared.filter(keep),
        ...(data.unclaimed ? { unclaimed: data.unclaimed.filter(keep) } : {}),
      };
    }

    function forget(row: LocatedDashboard) {
      deleted.add(rowKey(row));
      const good = lastGood.get(row.gateway);
      if (good) lastGood.set(row.gateway, withoutDeleted(good, row.gateway));
      const entry = entries().get(row.gateway);
      if (entry?.data) setEntry(row.gateway, { ...entry, data: withoutDeleted(entry.data, row.gateway) });
    }

    async function refresh(gateway: GatewayName) {
      if (!active) return;
      const request = {};
      requests.set(gateway, request);
      const previous = entries().get(gateway);
      const data = previous?.data && withoutDeleted(previous.data, gateway);
      setEntry(gateway, { state: "loading", data, retrying: previous?.state === "failed" });
      try {
        const { key, read } = dashboardsQuery(gateway);
        // The first read of a visit can use the preload of its link. A later one follows a write, so it must be new.
        const result = await (previous ? read() : loadCached(key, read));
        if (active && requests.get(gateway) === request) {
          const fresh = withoutDeleted(result, gateway);
          lastGood.set(gateway, fresh);
          setEntry(gateway, { state: "ready", data: fresh });
        }
      } catch (cause) {
        const refused = isRefusal(cause);
        if (refused) dropCached(dashboardsQuery(gateway).key);
        if (active && requests.get(gateway) === request) setEntry(gateway, { state: "failed", data: refused ? undefined : data });
      }
    }

    createComputed(() => {
      const hosts = gateways(scope);
      // A names update can add requests, while the visit owns their cancellation.
      runWithOwner(owner, () => {
        for (const gateway of hosts) {
          if (!entries().has(gateway)) void refresh(gateway);
        }
      });
    });
    async function togglePin(row: LocatedDashboard) {
      const key = rowKey(row);
      if (!active || pendingPins().has(key)) return;
      const previous = pins().get(key);
      const next = !(previous ?? row.dashboard.pinned);
      setPinError(undefined);
      setPendingPins((pending) => new Set(pending).add(key));
      setPins((current) => new Map(current).set(key, next));
      try {
        const result = await setDashboardPinned(row.dashboard.id, next, row.gateway);
        // The dashboard view may have loaded a new scope while the write was pending.
        batch(() => {
          for (const list of lists().values()) list.confirmPin(row, result.pinned);
        });
      } catch (cause) {
        if (active) {
          const restored = new Map(pins());
          if (previous === undefined) restored.delete(key);
          else restored.set(key, previous);
          setPins(restored);
          setPinError(cause instanceof Error ? cause.message : "Unable to update pin. Try again.");
        }
      } finally {
        const pending = new Set(pendingPins());
        pending.delete(key);
        setPendingPins(pending);
      }
    }

    async function remove(row: LocatedDashboard) {
      if (!active) return false;
      try {
        await deleteDashboard(row.dashboard.id, row.gateway);
      } catch (error) {
        if (active) throw error;
        return false;
      }
      if (!active) return false;
      // The sidebar can read other cached scopes without fetching dashboards.
      batch(() => {
        for (const list of lists().values()) list.forget(row);
      });
      await refresh(row.gateway);
      return active;
    }

    return { refresh, togglePin, pinError, remove };
  }

  function loadAgents() {
    let active = true;
    onCleanup(() => { active = false; });
    void fetchAgents().then((result) => { if (active) setAgents(result); }, () => {});
  }

  return {
    read,
    load,
    names,
    knownNames: () => knownNames() ?? [],
    readGatewayNames,
    loadAgents,
    avatar: (agentId: string) => agents().find((agent) => agent.id === agentId)?.avatar,
    rowKey,
    pinPending: (row: LocatedDashboard) => pendingPins().has(rowKey(row)),
  };
}

const lists = new WeakMap<object, ReturnType<typeof createDashboardList>>();

/** The Dashboards page starts requests. The shell reads the latest results for this router. */
export function useDashboardList() {
  const location = useLocation();
  let list = lists.get(location);
  if (!list) {
    list = createDashboardList();
    lists.set(location, list);
  }
  return list;
}
