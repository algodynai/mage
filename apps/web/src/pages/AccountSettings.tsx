import { A } from "@solidjs/router";
import { Match, Show, Switch as Choose, createMemo, createResource, createSignal } from "solid-js";
import { getDurableMode, saveDurableMode, saveThreadsAsTabs } from "../api/durable-mode";
import { saveModelQuotaSettings, type ModelQuotaSettings, type QuotaDisplay } from "../api/model-quota";
import { gatewayLinksRevision } from "../api/relay-link";
import { canUseFullView, detailLevel, setDetailLevel } from "../lib/detail-level";
import { showToast } from "../lib/toast";
import { ArchivedRooms } from "../components/ArchivedRooms";
import { SettingRow, SettingsPage, SettingsSection } from "../components/settings";
import { Notice } from "../components/ui/Notice";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Skeleton } from "../components/ui/Skeleton";
import { Switch } from "../components/ui/Switch";
import { createCachedRead } from "../lib/cached-read";
import { capabilities, capabilitiesReady, configuredPlatformName } from "../lib/capabilities";
import { useGatewayDirectory } from "../lib/gateway-choice";
import { quotaQuery } from "../lib/page-reads";
import { isSuperadmin } from "../lib/roles";
import { adminHref, settingsHome } from "../lib/settings-nav";
import { LocalProfileSettings } from "./LocalProfileSettings";

const detailOptions = [{ value: "simple", label: "Simple" }, { value: "full", label: "Full" }] as const;
const displayOptions = [{ value: "used", label: "Used" }, { value: "left", label: "Left" }] as const;

/** Gateway-wide usage rings: on/off, and whether rings and bars show the share used or left. */
function UsageLimitsSetting() {
  // Hidden when the setting can't be read, e.g. for a non-superadmin.
  const quota = createCachedRead(quotaQuery);
  // The choice on screen while its save runs. Without it, the gateway's last answer shows, so a failed save rolls back.
  const [choice, setChoice] = createSignal<ModelQuotaSettings>();
  const setting = createMemo<ModelQuotaSettings | undefined>(() => {
    const data = quota.data();
    return choice() ?? (data && { pollingEnabled: data.pollingEnabled, display: data.display ?? "used" });
  });
  const readable = () => !capabilities.multiUser || isSuperadmin(capabilities.user?.role);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal(false);
  // A change made while a save is in flight is sent once it finishes, not dropped.
  let queued: { enabled?: boolean; display?: QuotaDisplay } | undefined;

  async function save(change: { enabled?: boolean; display?: QuotaDisplay }) {
    const previous = setting();
    if (!previous) return;
    setChoice({ pollingEnabled: change.enabled ?? previous.pollingEnabled, display: change.display ?? previous.display });
    if (saving()) { queued = { ...queued, ...change }; return; }
    setSaving(true);
    setError(false);
    try {
      const saved = await saveModelQuotaSettings(change);
      quota.mutate((data) => data && { ...data, ...saved });
    } catch {
      setError(true);
    } finally {
      if (!queued) setChoice(undefined);
      setSaving(false);
    }
    const next = queued;
    queued = undefined;
    if (next) await save(next);
  }

  const quotaHref = () => capabilities.multiUser ? adminHref("quota") : `${settingsHome}/quota`;

  return (
    <Show when={setting()} fallback={
      <Show when={readable() && quota.loading() && !quota.error()}>
        <SettingsSection title="Usage limits"><Skeleton rows={2} /></SettingsSection>
      </Show>
    }>
      {(current) => (
        <SettingsSection title="Usage limits">
          <Show when={error()}><Notice>Could not save. Try again.</Notice></Show>
          <SettingRow inline label="Show usage rings"
            help={<>Rings in the nav rail for each signed-in provider and CLI. <Show when={capabilities.multiUser}>Who can use the server's CLIs sets who sees them. </Show>Details on the <A href={quotaHref()}>Quota</A> page.</>}>
            {(field) => <Switch label="Show usage rings" aria-describedby={field.describedBy} checked={current().pollingEnabled}
              busy={saving()} onChange={(enabled) => void save({ enabled })} />}
          </SettingRow>
          <Show when={current().pollingEnabled}>
            <SettingRow nested label="Show usage as"
              help="The share of each limit you used, or the share you have left. Applies to the rings and the Quota page.">
              {(field) => <SegmentedControl label="Show usage as" aria-describedby={field.describedBy} options={displayOptions}
                value={current().display} onChange={(display) => void save({ display })} />}
            </SettingRow>
          </Show>
        </SettingsSection>
      )}
    </Show>
  );
}

export function AccountSettings() {
  const [mode, { mutate, refetch }] = createResource(getDurableMode);
  const [saving, setSaving] = createSignal(false);
  const directory = useGatewayDirectory(() => !capabilities.multiUser, gatewayLinksRevision);
  const hasLinkedGateways = () => { const list = directory(); return list?.state === "ready" && list.names.length > 0; };
  // The sections stay mounted under the skeleton, so the profile and quota reads start with the first read.
  const firstRead = () => mode.state === "pending";

  async function toggle() {
    const previous = mode();
    if (!previous || saving()) return;
    const enabled = !previous.enabled;
    setSaving(true);
    mutate({ ...previous, enabled });
    try {
      mutate(await saveDurableMode(enabled));
    } catch {
      mutate(previous);
      showToast("Could not save Natural conversations. Try again.", "error");
    } finally {
      setSaving(false);
    }
  }

  async function toggleThreadsAsTabs() {
    const previous = mode();
    if (!previous || saving()) return;
    const threadsAsTabs = !previous.threadsAsTabs;
    setSaving(true);
    mutate({ ...previous, threadsAsTabs });
    try {
      await saveThreadsAsTabs(threadsAsTabs);
    } catch {
      mutate(previous);
      showToast("Could not save Show threads as tabs. Try again.", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsPage account title="General">
      <Show when={firstRead()}><Skeleton rows={4} /></Show>
      <div hidden={firstRead()}>
        <Show when={capabilitiesReady() && !capabilities.multiUser}><LocalProfileSettings /></Show>
        <SettingsSection title="Chat">
          <Choose>
            <Match when={mode.error}>
              <Notice onAction={() => void refetch()}>Couldn’t load your account settings.</Notice>
            </Match>
            <Match when={!mode.loading && mode()}>
              {(setting) => (<>
                <SettingRow inline label="Natural conversations"
                  help={<>
                    One ongoing conversation per agent{hasLinkedGateways() ? ", here and on linked gateways" : ""}. {configuredPlatformName()} manages context and memory for you.
                    <Show when={setting().unsynced?.length}>
                      <span class="setting-row-note" id="durable-mode-sync-status" role="status">Not updated on {setting().unsynced?.join(", ")}. Syncs on reconnect.</span>
                    </Show>
                  </>}>
                  {(field) => <Switch label="Natural conversations" checked={setting().enabled} busy={saving()}
                    aria-describedby={field.describedBy} onChange={() => void toggle()} />}
                </SettingRow>
                <Show when={setting().enabled}>
                  <SettingRow nested inline label="Show threads as tabs"
                    help="Threads open as tabs in their agent or room. When off, each thread is its own item in the sidebar.">
                    {(field) => <Switch label="Show threads as tabs" checked={setting().threadsAsTabs} busy={saving()}
                      aria-describedby={field.describedBy} onChange={() => void toggleThreadsAsTabs()} />}
                  </SettingRow>
                </Show>
              </>)}
            </Match>
          </Choose>
          <Show when={canUseFullView()}>
            <SettingRow label="Conversation detail"
              help="Simple folds an agent’s tool calls into one line under its reply. Full shows every call and its result.">
              {(field) => <SegmentedControl label="Conversation detail" aria-describedby={field.describedBy} options={detailOptions}
                value={detailLevel()} onChange={setDetailLevel} />}
            </SettingRow>
          </Show>
        </SettingsSection>
        <UsageLimitsSetting />
        <Show when={!mode.loading && !mode.error && mode()?.enabled}><ArchivedRooms /></Show>
      </div>
    </SettingsPage>
  );
}
