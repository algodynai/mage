import { Show, createMemo, createSignal, onMount } from "solid-js";
import {
  endImpersonation,
  fetchImpersonationStatus,
  type ImpersonationStatus,
} from "../api/admin";

export const [impersonationStatus, setImpersonationStatus] =
  createSignal<ImpersonationStatus | null>(null);

export async function refetchImpersonationStatus(): Promise<void> {
  try {
    setImpersonationStatus(await fetchImpersonationStatus());
  } catch {
    // Unknown, not inactive: a read mark waits for a real answer.
    setImpersonationStatus(null);
  }
}

type ActiveImpersonationStatus = Extract<ImpersonationStatus, { active: true }>;

export function ImpersonationBanner() {
  const activeStatus = createMemo<ActiveImpersonationStatus | null>(() => {
    const status = impersonationStatus();
    return status?.active ? status : null;
  });

  onMount(() => {
    void refetchImpersonationStatus();
  });

  async function handleExit() {
    await endImpersonation();
    // The status stays active until the next page: nothing on this one may act as the administrator.
    location.assign("/settings/admin/users");
  }

  return (
    <Show when={activeStatus()}>
      {(status) => (
        <div class="impersonation-banner" role="status">
          <span>
            Viewing as {status().target.name ?? "Unnamed user"} (
            {status().target.email ?? "no email"})
          </span>
          <button type="button" onClick={() => void handleExit()}>
            Exit
          </button>
          <style>{`
            .impersonation-banner {
              position: sticky;
              top: 0;
              z-index: 1000;
              display: flex;
              align-items: center;
              justify-content: center;
              gap: 12px;
              padding: 10px 16px;
              background: var(--warning);
              color: var(--on-ink);
              font-weight: 700;
            }

            .impersonation-banner button {
              border: 1px solid color-mix(in srgb, currentColor 35%, transparent);
              border-radius: 999px;
              background: color-mix(in srgb, currentColor 12%, transparent);
              color: inherit;
              padding: 4px 12px;
              font-weight: 700;
              cursor: pointer;
            }
          `}</style>
        </div>
      )}
    </Show>
  );
}
