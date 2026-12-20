import { useNavigate } from "@solidjs/router";
import { For, Show, createEffect, createMemo, createResource, createSignal, createUniqueId, onCleanup } from "solid-js";
import { fetchModelQuota, type ModelQuota } from "../../api/model-quota";
import { QuotaProviderMark } from "../../components/QuotaRings";
import { SettingsPage } from "../../components/settings/SettingsPage";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Icon } from "../../components/ui/Icon";
import { Notice } from "../../components/ui/Notice";
import { ProgressBar } from "../../components/ui/ProgressBar";
import { Skeleton } from "../../components/ui/Skeleton";
import { StatusWord } from "../../components/ui/StatusWord";
import { capabilities } from "../../lib/capabilities";
import { quotaTabs, type QuotaTabWindow } from "../../lib/quota-tabs";
import { isSuperadmin } from "../../lib/roles";
import "./Quota.css";

const POLL_INTERVAL_MS = 20_000;
const REQUEST_TIMEOUT_MS = 30_000;
const LEAD = "Subscription usage for the logins on this computer. Claude updates after each call. ChatGPT can lag 5 to 10 minutes.";
const FLAG_LABEL = { limit: "Limit reached", error: "Usage unavailable", stale: "Stale" } as const;
const BAR_TONE = { calm: "normal", warn: "warning", crit: "critical" } as const;

function QuotaTime(props: { timestamp: number; text: string }) {
  const date = () => new Date(props.timestamp * 1000);
  return <time title={date().toLocaleString()} dateTime={date().toISOString()}>{props.text}</time>;
}

function QuotaWindow(props: { window: QuotaTabWindow }) {
  const bar = () => props.window.kind === "absent" ? undefined : props.window;
  return <div class="quota-window">
    <div class="quota-window-label">
      <span>{props.window.label}</span>
      <Show when={bar()}>{(window) => <strong>{window().value}</strong>}</Show>
    </div>
    <Show when={bar()} fallback={<p class="quota-window-absent">{props.window.under}</p>}>
      {(window) => <>
        <ProgressBar label={window().label} percent={window().percent} tone={BAR_TONE[window().tone]}
          valueText={window().kind === "unknown" ? window().under : window().value} marker={window().marker} />
        <div class="quota-window-note">
          <Show when={window().resetAt} fallback={window().under}>{(time) =>
            <QuotaTime timestamp={time()} text={window().under} />
          }</Show>
          <Show when={window().pace}>{(pace) =>
            <> · <span classList={{ "quota-pace-warning": pace().warn }}>{pace().text}</span></>
          }</Show>
        </div>
      </>}
    </Show>
  </div>;
}

function QuotaEmpty(props: { pollingEnabled: boolean }) {
  const navigate = useNavigate();
  return <EmptyState icon="gauge" title="No quota readings yet"
    action={props.pollingEnabled ? undefined : { label: "Open General", size: "md", onClick: () => navigate("/settings/general") }}>
    {props.pollingEnabled ? undefined : "Usage limits are off, so Mage doesn’t read your subscriptions. Turn them on in General."}
  </EmptyState>;
}

export default function Quota() {
  const permitted = () => !capabilities.multiUser || isSuperadmin(capabilities.user?.role);
  let activeRequest: AbortController | undefined;
  let requestDeadline: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => { activeRequest?.abort(); clearTimeout(requestDeadline); });
  const [result, { refetch }] = createResource(permitted, async (_, { value }): Promise<{ data?: ModelQuota; error?: true }> => {
    const controller = new AbortController();
    activeRequest = controller;
    let deadline: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => { controller.abort(); reject(new Error("Quota request timed out.")); }, REQUEST_TIMEOUT_MS);
    });
    requestDeadline = deadline!;
    try { return { data: await Promise.race([fetchModelQuota(controller.signal), timeout]) }; }
    catch { return { data: value?.data, error: true }; }
    finally { clearTimeout(deadline!); if (activeRequest === controller) activeRequest = undefined; }
  });
  // Reading an unresolved resource inside Suspense would hide the page skeleton.
  const latest = () => result.state === "pending" ? undefined : result.latest;
  const data = () => latest()?.data;
  createEffect(() => {
    if (!permitted()) return;
    const timer = setInterval(() => { if (!result.loading) void refetch(); }, POLL_INTERVAL_MS);
    onCleanup(() => clearInterval(timer));
  });
  const tabs = createMemo(() => {
    const quota = data();
    return quota ? quotaTabs(quota, quota.generatedAt) : [];
  });
  const [selectedKey, setSelectedKey] = createSignal<string>();
  const selected = () => tabs().find((tab) => tab.key === selectedKey()) ?? tabs()[0];
  createEffect(() => {
    const key = selected()?.key;
    if (key !== selectedKey()) setSelectedKey(key);
  });
  const instance = createUniqueId();
  const panelId = instance + "-quota-panel";
  const tabId = (key: string) => instance + "-quota-tab-" + encodeURIComponent(key);

  function moveTab(event: KeyboardEvent, index: number) {
    const currentTabs = tabs();
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + currentTabs.length - 1) % currentTabs.length; break;
      case "ArrowRight": next = (index + 1) % currentTabs.length; break;
      case "Home": next = 0; break;
      case "End": next = currentTabs.length - 1; break;
      default: return;
    }
    const key = currentTabs[next]!.key;
    event.preventDefault();
    setSelectedKey(key);
    document.getElementById(tabId(key))?.focus();
  }

  return <SettingsPage title="Quota" lead={LEAD} account>
    <Show when={permitted()} fallback={<p class="quota-permission" role="alert">Superadmin access required.</p>}>
      <Show when={latest()?.error}>
        <Notice busy={result.loading} onAction={() => void refetch()}>
          {data() ? "Couldn’t refresh usage. Showing the last readings." : "Couldn’t load usage."}
        </Notice>
      </Show>
      <Show when={result.loading && !latest()}><Skeleton rows={3} label="Loading quota" /></Show>
      <Show when={data()?.logins.length === 0}><QuotaEmpty pollingEnabled={data()!.pollingEnabled} /></Show>
      <Show when={selected()}>{(active) => <>
        <div class="quota-tabs" role="tablist" aria-label="Logins">
          <For each={tabs().map((tab) => tab.key)}>{(key, index) => {
            const tab = () => tabs()[index()]!;
            const isSelected = () => active().key === key;
            const flag = () => tab().flag;
            return <Button variant="ghost" classList={{ "quota-tab": true }} role="tab" id={tabId(key)}
              aria-controls={panelId} aria-selected={isSelected()} tabIndex={isSelected() ? 0 : -1}
              aria-label={flag() ? tab().name + " " + FLAG_LABEL[flag()!] : undefined}
              onClick={() => setSelectedKey(key)} onKeyDown={(event) => moveTab(event, index())}>
              <QuotaProviderMark provider={tab().provider} class="quota-tab-mark" />
              {tab().name}
              <Show when={tab().flag}>{(flag) =>
                <Icon class="quota-tab-flag" name={flag() === "stale" ? "clock" : "circle-alert"}
                  role="img" aria-label={FLAG_LABEL[flag()]} data-flag={flag()} />
              }</Show>
            </Button>;
          }}</For>
        </div>
        <section class="quota-panel" id={panelId} role="tabpanel" aria-labelledby={tabId(active().key)} tabIndex={0}>
          <For each={active().groups}>{(group) =>
            <div class="quota-group">
              <Show when={group.title}><h2 class="quota-group-title">{group.title}</h2></Show>
              <Show when={group.planLine}>
                <p class="quota-plan">{group.planLine}<Show when={group.stale}> · <StatusWord tone="warn" icon="clock">Stale</StatusWord></Show></p>
              </Show>
              <Show when={group.alert}>{(alert) =>
                <div class="quota-alert" data-tone={alert().tone} role="alert">
                  <For each={alert().text.split("`")}>{(part, index) => index() % 2 === 1 ? <code>{part}</code> : part}</For>
                </div>
              }</Show>
              <Show when={group.windows.length}>
                <div class="quota-windows" classList={{ "quota-windows-stale": group.stale }}>
                  <For each={group.windows}>{(window) => <QuotaWindow window={window} />}</For>
                </div>
              </Show>
            </div>
          }</For>
          <Show when={active().legend}>
            <p class="quota-legend">Even pace: where you’d be if you spread use evenly over the week</p>
          </Show>
          <footer class="quota-footer">
            <Show when={active().updatedAt !== null} fallback={active().updated}>
              <QuotaTime timestamp={active().updatedAt!} text={active().updated} />
            </Show>
          </footer>
        </section>
      </>}</Show>
    </Show>
  </SettingsPage>;
}
