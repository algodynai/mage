import type { ScheduleAlert } from "@mage/shared/types";
import { API_BASE, apiFetch } from "./core";
import { gatewayApiPath, type GatewayName } from "./gateway";

export async function fetchScheduleAlerts(gateway?: GatewayName): Promise<ScheduleAlert[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await apiFetch(gatewayApiPath(gateway, `${API_BASE}/schedule-alerts`), { signal: controller.signal });
    if (!res.ok) throw Object.assign(new Error("Failed to load schedule alerts."), { status: res.status });
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}
