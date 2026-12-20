import { A } from "@solidjs/router";
import { Match, Show, Switch as Choose, createResource, createSignal, onMount } from "solid-js";
import { getDurableMode, saveDurableMode } from "../api/durable-mode";
import { fetchModelQuota, saveModelQuotaSettings, type ModelQuotaSettings, type QuotaDisplay } from "../api/model-quota";
import { gatewayLinksRevision } from "../api/relay-link";
import { canUseFullView, detailLevel, setDetailLevel } from "../lib/detail-level";
import { showToast } from "../lib/toast";
import { ArchivedRooms } from "../components/ArchivedRooms";
import { SettingRow, SettingsPage, SettingsSection } from "../components/settings";
import { Notice } from "../components/ui/Notice";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Skeleton } from "../components/ui/Skeleton";
import { Switch } from "../components/ui/Switch";
import { capabilities, capabilitiesReady, configuredPlatformName } from "../lib/capabilities";
import { useGatewayDirectory } from "../lib/gateway-choice";
import { adminHref, settingsHome } from "../lib/settings-nav";
import { LocalProfileSettings } from "./LocalProfileSettings";

const detailOptions = [{ value: "simple", label: "Simple" }, { value: "full", label: "Full" }] as const;
const displayOptions = [{ value: "used", label: "Used" }, { value: "left", label: "Left" }] as const;

/** Gateway-wide usage rings: on/off, and whether rings and bars show the share used or left. */
function UsageLimitsSetting() {
  const [setting, setSetting] = createSignal<ModelQuotaSettings>();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal(false);
  // A change made while a save is in flight is sent once it finishes, not dropped.
  let queued: { enabled?: boolean; display?: QuotaDisplay } | undefined;
  // What the gateway last confirmed; a failed save rolls back to this, not to the optimistic state.
  let confirmed: ModelQuotaSettings | undefined;

  onMount(() => {
    // Hidden when the setting can't be read, e.g. for a non-superadmin.
    fetchModelQuota().then(
      (quota) => {
        confirmed = { pollingEnabled: quota.pollingEnabled, display: quota.display ?? "used" };
        setSetting(confirmed);
      },
      () => setSetting(undefined),
    );
  });

  async function save(change: { enabled?: boolean; display?: QuotaDisplay }) {
    const previous = setting();
    if (!previous) return;
    setSetting({ pollingEnabled: change.enabled ?? previous.pollingEnabled, display: change.display ?? previous.display });
    if (saving()) { queued = { ...queued, ...change }; return; }
    setSaving(true);
    setError(false);
    try {
      confirmed = await saveModelQuotaSettings(change);
      if (!queued) setSetting(confirmed);
    } catch {
      if (!queued) setSetting(confirmed ?? previous);
      setError(true);
    } finally {
      setSaving(false);
    }
    const next = queued;
    queued = undefined;
    if (next) await save(next);
  }

  const quotaHref = () => capabilities.multiUser ? adminHref("quota") : `${settingsHome}/quota`;

  return (
    <Show when={setting()}>
      {(current) => (
        <SettingsSection title="Usage limits">
          <Show when={error()}><Notice>Could not save. Try again.</Notice></Show>
          <SettingRow inline label="Show usage rings"
            help={<>Rings in the nav rail for each signed-in provider and CLI. Details on the <A href={quotaHref()}>Quota</A> page.</>}>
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
              {(setting) => (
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
              )}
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
