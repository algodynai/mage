import { batch, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { fetchAskAgents, fetchDeviceLinks, saveAskAgents, type DeviceLink } from "../../api/device";

/** `value` is unset until the switch loads. `failed` means the read failed. `error` is a failed save. */
export type AskSwitch = { value?: boolean; failed?: boolean; error?: string; saving?: boolean };

/** The panel of an agent of this computer: one "can ask agents here" switch of the chat for each linked gateway. */
export function createAskAccess(options: {
  agentId: () => string;
  /** False in chats that get no such panel. Nothing is read then. */
  enabled: () => boolean;
  chat: () => string;
  draft: () => boolean;
  refreshKey: () => number;
}) {
  const [links, setLinks] = createSignal<DeviceLink[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  const [switches, setSwitches] = createSignal<ReadonlyMap<string, AskSwitch>>(new Map());
  let generation = 0;
  let linksRequest = 0;
  const requests = new Map<string, number>();

  const update = (gateway: string, change: AskSwitch) =>
    setSwitches((all) => new Map(all).set(gateway, { ...all.get(gateway), ...change }));
  /** Each read and write of a switch supersedes the earlier ones of the same gateway and chat. */
  const begin = (gateway: string) => {
    const id = (requests.get(gateway) ?? 0) + 1;
    requests.set(gateway, id);
    const scope = generation;
    return () => scope === generation && requests.get(gateway) === id;
  };

  const readSwitch = (gateway: string) => {
    if (options.draft() || switches().get(gateway)?.saving) return;
    const current = begin(gateway);
    void fetchAskAgents(options.agentId(), options.chat(), gateway).then(
      (value) => { if (current()) update(gateway, { value, failed: false }); },
      () => { if (current()) update(gateway, { value: undefined, failed: true }); },
    );
  };

  const read = () => {
    if (!options.enabled()) return;
    const id = ++linksRequest;
    void fetchDeviceLinks().then((next) => {
      if (id !== linksRequest) return;
      batch(() => { setLinks(next); setLoaded(true); });
      for (const link of next) readSwitch(link.name);
    }, () => setLoaded(true));
  };

  createEffect(on([options.agentId, options.enabled, options.chat, options.draft], () => {
    generation++;
    setSwitches(new Map<string, AskSwitch>());
    read();
  }));
  createEffect(on(options.refreshKey, read, { defer: true }));
  onMount(() => {
    const onVisible = () => { if (document.visibilityState === "visible") read(); };
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", onVisible);
    onCleanup(() => {
      generation++;
      linksRequest++;
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", onVisible);
    });
  });

  const set = async (gateway: string, value: boolean) => {
    if (options.draft() || switches().get(gateway)?.value === undefined) return;
    const current = begin(gateway);
    update(gateway, { saving: true, error: undefined });
    try {
      const saved = await saveAskAgents(options.agentId(), options.chat(), gateway, value);
      if (current()) update(gateway, { value: saved, saving: false });
    } catch (error) {
      if (current()) batch(() => update(gateway, {
        saving: false, error: error instanceof Error ? error.message : "The settings did not save.",
      }));
    }
  };

  return {
    links: () => options.enabled() ? links() : [],
    loaded,
    switchOf: (gateway: string): AskSwitch => switches().get(gateway) ?? {},
    read, readSwitch, set,
  };
}
