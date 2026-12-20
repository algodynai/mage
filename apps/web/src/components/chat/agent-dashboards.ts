import { batch, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { fetchAgentDashboards, type AgentDashboard } from "../../api/agents";
import { claimDashboard } from "../../api/dashboards";
import type { GatewayName } from "../../api/gateway";
import { usePrivateItemsVisibility, visibleDashboards } from "../../lib/private-items";
import { isSingleUser, type Requester } from "../../lib/requester";
import { dashboardSections, groupDashboards } from "./dashboardList";

export type AgentDashboards = ReturnType<typeof createAgentDashboards>;

/**
 * The dashboards of one agent on one gateway, for the Artifacts panel and the dashboard tab header.
 * It fetches the first time `shown()` is true, and drops everything (list, search, dialogs, late answers)
 * when the agent or its gateway changes.
 */
export function createAgentDashboards(options: {
  agent: Accessor<{ id: string; gateway?: GatewayName } | undefined>;
  requester: Accessor<Requester>;
  shown: Accessor<boolean>;
}) {
  const { showPrivateItems } = usePrivateItemsVisibility();
  const identity = createMemo(() => {
    const agent = options.agent();
    return agent && { id: agent.id, gateway: agent.gateway };
  }, undefined, { equals: (a, b) => a?.id === b?.id && a?.gateway === b?.gateway });
  const [rows, setRows] = createSignal<AgentDashboard[]>();
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [accessTarget, setAccessTarget] = createSignal<AgentDashboard>();
  const [claimTarget, setClaimTarget] = createSignal<AgentDashboard>();
  const [claimError, setClaimError] = createSignal<string>();
  let generation = 0;
  let started = false;
  let request: AbortController | undefined;

  async function load() {
    const current = identity();
    if (!current) return;
    started = true;
    const mine = generation;
    request?.abort();
    const controller = request = new AbortController();
    batch(() => { setLoading(true); setFailed(false); });
    try {
      const result = await fetchAgentDashboards(current.id, current.gateway, controller.signal);
      if (generation !== mine || controller.signal.aborted) return;
      batch(() => { setRows(Array.isArray(result) ? result : []); setLoading(false); });
    } catch {
      if (generation !== mine || controller.signal.aborted) return;
      batch(() => { setFailed(true); setLoading(false); });
    }
  }

  createEffect(on(identity, () => {
    generation++;
    started = false;
    request?.abort();
    batch(() => {
      setRows(undefined); setLoading(false); setFailed(false);
      setQuery(""); setAccessTarget(undefined); setClaimTarget(undefined); setClaimError(undefined);
    });
  }, { defer: true }));
  createEffect(() => { if (options.shown() && identity() && !started) void load(); });
  onCleanup(() => request?.abort());

  const isSuperadmin = () => options.requester().isSuperadmin;
  const singleUser = () => isSingleUser(options.requester());
  const visible = createMemo(() => visibleDashboards(
    rows() ?? [], isSuperadmin() ? options.requester().user?.id : undefined, showPrivateItems(),
  ));
  const sections = createMemo(() => dashboardSections(visible()));
  const needle = () => query().trim().toLowerCase();
  const groups = createMemo(() => {
    const text = needle();
    const top = text ? sections().top.filter((dashboard) => dashboard.title.toLowerCase().includes(text)) : sections().top;
    return groupDashboards(top, new Date());
  });

  async function confirmClaim() {
    const target = claimTarget();
    const current = identity();
    if (!target || !current) return;
    const mine = generation;
    const live = () => generation === mine;
    try {
      await claimDashboard(target.id, current.gateway);
      if (!live()) return;
      await load();
      if (live()) setClaimTarget(undefined);
    } catch (cause) {
      if (live()) setClaimError(cause instanceof Error ? cause.message : "Unable to claim dashboard.");
    }
  }

  return {
    agentId: () => identity()?.id,
    gateway: () => identity()?.gateway,
    isSuperadmin, singleUser,
    /** The first load shows skeleton rows. A refetch keeps the rows it has. */
    loading: () => loading() && rows() === undefined,
    error: failed,
    /** After the first fetch, reads the list again. */
    refresh: () => { if (started) return load(); },
    retry: load,
    query, setQuery,
    /** Visible top dashboards, the number the search placeholder shows. */
    total: () => sections().top.length,
    empty: () => rows() !== undefined && visible().length === 0,
    groups,
    detail: () => sections().sub,
    rowFor: (id: string, gateway: GatewayName) =>
      identity()?.gateway === gateway ? visible().find((row) => row.id === id) : undefined,
    claim: {
      target: claimTarget, error: claimError,
      open: (row: AgentDashboard) => batch(() => { setClaimError(undefined); setClaimTarget(row); }),
      cancel: () => setClaimTarget(undefined),
      confirm: confirmClaim,
    },
    access: {
      target: accessTarget,
      open: setAccessTarget,
      close: () => setAccessTarget(undefined),
      saved: async () => { await load(); },
    },
  };
}
