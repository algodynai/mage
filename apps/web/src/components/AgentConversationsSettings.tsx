import { Show, createSignal } from "solid-js";
import { saveHopLimit } from "../api/agent-conversations-settings";
import { isUnreachable } from "../api/features";
import type { GatewayName } from "../api/gateway";
import { createCachedRead } from "../lib/cached-read";
import { agentConversationsSettingsQuery } from "../lib/page-reads";
import { SettingRow } from "./settings";
import { Notice } from "./ui/Notice";
import { Skeleton } from "./ui/Skeleton";
import { Stepper } from "./ui/Stepper";

function hopHelp(hops: number) {
  return `How many times two agents can go back and forth in one conversation. A hop is one question and its reply, so ${hops === 1 ? "1 hop is" : `${hops} hops are`} up to ${hops * 2} turns between the same two agents. It doesn’t limit how many agents a conversation can reach.`;
}

/** The hop limit of one gateway. Each change saves itself. */
export function AgentConversationsSettings(props: { gateway?: GatewayName }) {
  const settings = createCachedRead(() => agentConversationsSettingsQuery(props.gateway));
  const [pendingHops, setPendingHops] = createSignal<number>();
  const [hopError, setHopError] = createSignal(false);
  let savingHops = false;

  /** One save runs at a time. A click during a save is kept, and the last value is saved next. */
  async function changeHops(hopLimit: number) {
    setPendingHops(hopLimit);
    setHopError(false);
    if (savingHops) return;
    savingHops = true;
    // The loop keeps its own saved value: a closed page no longer updates `settings.data()`.
    let saved = settings.data()?.hopLimit;
    try {
      for (let next = pendingHops(); next !== undefined && next !== saved; next = pendingHops()) {
        const value = next;
        await saveHopLimit(value, props.gateway);
        saved = value;
        settings.mutate((current) => current && { ...current, hopLimit: value });
      }
      void settings.refetch();
    } catch {
      setHopError(true);
    } finally {
      savingHops = false;
      setPendingHops(undefined);
    }
  }

  const failure = () => props.gateway !== undefined && isUnreachable(settings.error())
    ? `Couldn’t reach ${props.gateway}. Its settings are unchanged.` : "Couldn’t load the Agent Conversations settings.";

  return <div>
    <Show when={settings.loading() && !settings.data() && !settings.error()}>
      <Skeleton rows={1} label="Loading Agent Conversations settings" />
    </Show>
    <Show when={settings.error()}>
      <Notice onAction={() => void settings.refetch()} busy={settings.loading()}>{failure()}</Notice>
    </Show>
    <Show when={settings.data()}>{(data) => {
      const hops = () => pendingHops() ?? data().hopLimit;
      return <SettingRow label="Hop limit" help={hopHelp(hops())}
        below={<Show when={hopError()}><p class="setting-row-error" role="alert">Couldn’t save. Try again.</p></Show>}>
        {(field) => <Stepper value={hops()} min={1} max={10} label="Hop limit" decrementLabel="Fewer hops" incrementLabel="More hops"
          id={field.id} describedBy={field.describedBy} onChange={(value) => void changeHops(value)} />}
      </SettingRow>;
    }}</Show>
  </div>;
}
