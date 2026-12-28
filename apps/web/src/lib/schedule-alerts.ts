import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import type { ScheduleAlert } from "@mage/shared/types";
import { fetchScheduleAlerts } from "../api/schedule-alerts";
import { fetchGatewayList, forgetGatewayList } from "../api/gateway";
import { capabilities, capabilitiesReady, isExtensionEnabled } from "./capabilities";
import { onOAuthReturn } from "./oauth-popup";

/** Alerts per gateway. The local gateway uses the empty name. Rows of one gateway never reach another. */
const [alertsByGateway, setAlertsByGateway] = createSignal<Record<string, ScheduleAlert[]>>({});
/** The configured gateway names, also a link with no visible agent or a gateway that is offline. */
const [configured, setConfigured] = createSignal<string[]>([]);
const revisions = new Map<string, number>();
/** Each configured-list read has a number. Only the latest read may set the list or start alert reads. */
let listRevision = 0;
const LOCAL = "";
/** A token saved beside the chat, or a run that works, resumes a job with no other sign to the page. */
const ALERT_POLL_MS = 30_000;

const bump = (gateway: string) => {
  const next = (revisions.get(gateway) ?? 0) + 1;
  revisions.set(gateway, next);
  return next;
};
const store = (gateway: string, alerts: ScheduleAlert[]) =>
  setAlertsByGateway((current) => ({ ...current, [gateway]: alerts }));

/** Alerts of one gateway. Omit the name for the local gateway. */
export function scheduleAlertsFor(gateway?: string): ScheduleAlert[] {
  return alertsByGateway()[gateway ?? LOCAL] ?? [];
}

/** True when any alert exists on the local gateway or on a configured gateway. */
export function anyScheduleAlert(): boolean {
  return scheduleAlertsFor().length > 0 || configured().some((name) => scheduleAlertsFor(name).length > 0);
}

export async function refreshScheduleAlerts(gateway?: string): Promise<void> {
  const key = gateway ?? LOCAL;
  const request = bump(key);
  try {
    const alerts = await fetchScheduleAlerts(gateway);
    if (request === revisions.get(key)) store(key, alerts);
  } catch (error) {
    if (request !== revisions.get(key)) return;
    if (error instanceof Error && "status" in error && (error.status === 401 || error.status === 403)) {
      // A denied scope shows no alert.
      store(key, []);
    }
    // Keep the current alerts during a transient outage.
  }
}

/** Drops the alerts of a gateway that is no longer configured, and ends its pending reads. */
function forget(gateway: string) {
  bump(gateway);
  const without = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== gateway));
  setAlertsByGateway(without);
}

/**
 * Mount once in the app shell; every alert surface reads the same lists.
 * Local alerts follow the local scheduler. Every configured gateway also loads its alerts, whatever its agents
 * or health. The remote scheduler decides which alerts a requester sees, so the local scheduler flag does not gate
 * a remote read. `chatGateway` joins the list when the configured list cannot be read.
 */
export function useScheduleAlerts(enabled: Accessor<boolean>, chatAgentId: Accessor<string | null>, chatGateway: Accessor<string | undefined> = () => undefined): void {
  let owner: string | undefined;
  createEffect(() => {
    const userId = capabilities.multiUser ? capabilities.user?.id : "local";
    const active = capabilitiesReady() && enabled() && isExtensionEnabled("scheduler") ? userId : undefined;
    chatAgentId();
    if (owner !== active) {
      bump(LOCAL);
      store(LOCAL, []);
      owner = active;
    }
    if (!active) return;
    const refresh = () => { void refreshScheduleAlerts(); };
    refresh();
    onCleanup(onOAuthReturn(refresh));
  });
  createEffect(() => {
    if (!enabled()) return;
    let live = true;
    const fromChat = chatGateway();
    const names = () => [...new Set([...configured(), ...(fromChat === undefined ? [] : [fromChat])])];
    const refreshAll = () => { for (const name of names()) void refreshScheduleAlerts(name); };
    const readList = async () => {
      const mine = ++listRevision;
      const current = () => live && mine === listRevision;
      try {
        const list = await fetchGatewayList();
        // An older read that ends after a newer one must not restore a removed gateway.
        if (!current()) return;
        const next = list.state === "ready" ? list.names : [];
        for (const old of configured()) if (!next.includes(old)) forget(old);
        setConfigured(next);
      } catch {
        // The configured list stays as it was. The next trigger reads it again.
      }
      if (current()) refreshAll();
    };
    void readList();
    onCleanup(onOAuthReturn(() => { forgetGatewayList(); void readList(); }));
    onCleanup(() => { live = false; });
  });
  // Only a change of the gateways with an alert restarts the timer, not each new read.
  const alerting = createMemo(() => JSON.stringify(Object.entries(alertsByGateway()).filter(([, alerts]) => alerts.length).map(([name]) => name)));
  createEffect(() => {
    const names = JSON.parse(alerting()) as string[];
    if (!enabled() || !names.length) return;
    const timer = setInterval(() => { for (const name of names) void refreshScheduleAlerts(name || undefined); }, ALERT_POLL_MS);
    onCleanup(() => clearInterval(timer));
  });
  onCleanup(() => {
    for (const key of [...revisions.keys()]) bump(key);
    setAlertsByGateway({});
    setConfigured([]);
  });
}
