/* The items of extensions as items of the sidebar. */
import { createMemo, createSignal, Show } from "solid-js";
import { answeredExtensions, extensionAnswers, extensionItemHref, listedItems, runExtensionAction, watchExtensionItems, type AnsweredExtension, type ExtensionItem } from "../../lib/extension-items";
import { showToast } from "../../lib/toast";
import type { Screen } from "../../lib/unread";
import { impersonationStatus } from "../ImpersonationBanner";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { useNewProject } from "../projects/new-project";
import { iconName } from "../ui/Icon";
import type { SidebarEntry, SidebarItem, SidebarSourceFactory } from "./items";

type Found = { extension: AnsweredExtension; item: ExtensionItem };

export function extensionSource(props: {
  selectedPath: string;
  /** The conversation on the screen. */
  screen: Screen;
  visible: boolean;
  now: number;
  relativeTime: (timestamp: number, now: number) => string;
  onSelect?: () => void;
}): SidebarSourceFactory {
  return (host) => {
    const newProject = useNewProject(props);
    watchExtensionItems(() => props.visible);
    // A list of two gateways has one key. The local one comes first, so it stays.
    const listed = createMemo(() => {
      const byKey = new Map<string, Found>();
      for (const extension of answeredExtensions()) {
        for (const item of extension.items) if (!byKey.has(item.key)) byKey.set(item.key, { extension, item });
      }
      return byKey;
    });

    /** The server refuses a change while a person is viewed as another one. */
    const readOnly = () => !!impersonationStatus()?.active;
    const [asking, setAsking] = createSignal<{ question: string; label: string; run: () => Promise<void> }>();
    const [askError, setAskError] = createSignal("");
    const failed = (reason: unknown) => (reason as Error).message;

    /** Entries with the same extension and path are one entry. The local one comes first, so it names it. */
    const menu = createMemo(() => {
      const merged = new Map<string, { name: string; icon: string; path: string; gateways: (string | undefined)[] }>();
      for (const extension of answeredExtensions()) {
        for (const entry of extension.entries) {
          const key = JSON.stringify([extension.id, entry.path]);
          const known = merged.get(key);
          if (known) { if (!known.gateways.includes(extension.gateway)) known.gateways.push(extension.gateway); }
          else merged.set(key, { name: entry.name, icon: entry.icon, path: entry.path, gateways: [extension.gateway] });
        }
      }
      return [...merged.values()];
    }, undefined, { equals: (previous, next) => JSON.stringify(previous) === JSON.stringify(next) });

    const items = new Map<string, SidebarItem>();
    function extensionItem(key: string, first: Found): SidebarItem {
      // A hidden item keeps its last data until its row is gone.
      let last = first;
      const found = () => last = listed().get(key) ?? last;
      const item = () => found().item;
      const type = () => found().extension.types.find(({ id }) => id === item().type);
      const target = () => ({ gateway: found().extension.gateway, extension: found().extension.id, type: item().type, id: item().id });
      const href = () => extensionItemHref(found().extension.id, item(), found().extension.gateway);
      // An item with a thread is its chat, so the path alone does not say that it is open.
      const selected = () => {
        const { thread } = item();
        return thread ? props.screen.agentId === thread.agentId && props.screen.thread === thread.id
          : props.selectedPath === href();
      };
      /** An open chat shows its reply and its question, so its row holds back the dot. */
      const onScreen = () => !!item().thread && selected();
      /** A list waits while one of its items does, also while its page is open. */
      const waits = () => {
        const { list } = item();
        return list === undefined ? !!item().question && !onScreen()
          : listedItems(found().extension.id, list).some((other) => !!other.item.question);
      };
      return {
        key,
        get face() { return { icon: iconName(type()?.icon) }; },
        get name() { return item().title; },
        get about() { return type()?.name; },
        // A list is a page, not a chat. Without a message, `activityAt` is the time of the creation.
        get palette() {
          const { list, lastMessage, activityAt } = item();
          if (list !== undefined) return undefined;
          const dated = lastMessage && activityAt && !Number.isNaN(new Date(activityAt).getTime());
          return { at: dated ? activityAt : undefined };
        },
        get preview() { return item().lastMessage; },
        // As a thread row does, an item with a thread names its gateway in the tooltip only.
        get gateway() { return item().thread || item().list !== undefined ? undefined : found().extension.gateway; },
        get tooltip() {
          return item().thread
            ? [type()?.name, found().extension.gateway, item().lastMessage].filter(Boolean).join(" · ") : undefined;
        },
        get href() { return href(); },
        get unread() { return waits() || (item().list === undefined && item().unread === true && !onScreen()); },
        get needsYou() { return waits(); },
        get working() { return item().working === true; },
        get status() { return item().working ? ", working" : undefined; },
        get time() {
          const at = item().activityAt;
          // An extension can send a time that no date holds.
          return at && !Number.isNaN(new Date(at).getTime()) ? { at, label: props.relativeTime(at, props.now) } : undefined;
        },
        get selected() { return selected(); },
        get renameLabel() { return `${type()?.name ?? "Item"} name`; },
        get rename() {
          if (readOnly() || !item().canRename) return undefined;
          return (name: string) => void runExtensionAction({ ...target(), rename: name })
            .catch((reason) => showToast(failed(reason), "error"));
        },
        get actions() {
          if (readOnly()) return undefined;
          return item().actions?.map((action) => {
            const call = { ...target(), action: action.id };
            return {
              label: action.name,
              icon: action.icon === undefined ? undefined : iconName(action.icon),
              run: () => {
                host.dismissMenu();
                if (!action.confirm) {
                  void runExtensionAction(call).catch((reason) => showToast(failed(reason), "error"));
                  return;
                }
                setAskError("");
                setAsking({ question: action.confirm, label: action.name, run: () => runExtensionAction(call) });
              },
            };
          });
        },
        onClick: () => props.onSelect?.(),
      };
    }

    return {
      keys: () => [...listed().keys()],
      item: (key) => {
        const known = items.get(key);
        if (known) return known;
        const found = listed().get(key);
        if (!found) return;
        const item = extensionItem(key, found);
        items.set(key, item);
        return item;
      },
      loaded: () => extensionAnswers() !== undefined,
      entries: (group) => readOnly() ? [] : [
        // The form asks for the gateway, so this entry never does.
        ...(newProject.offered() ? [{ label: "New project", icon: "square-kanban" as const, order: 2.5,
          run: () => { host.dismissMenu(); newProject.open(group); } }] : []),
        ...menu().map(({ name, icon, path, gateways }): SidebarEntry => {
        const href = (gateway?: string) => "/items/new?" + new URLSearchParams(
          { entry: path, ...(gateway === undefined ? {} : { gateway }), ...(group ? { group } : {}) });
        const entry = { label: name, icon: iconName(icon), order: 3 };
        if (gateways.length === 1) return { ...entry, href: href(gateways[0]) };
        return { ...entry, title: `${name} on`, choices: gateways.map((gateway) => ({ label: gateway ?? "This computer", href: href(gateway) })) };
      }),
      ],
      overlay: () => (<>
        {newProject.form()}
        <Show when={asking()}>{(ask) =>
          <ConfirmDialog title={ask().question} confirmLabel={ask().label} error={askError()}
            onCancel={() => setAsking(undefined)}
            onConfirm={async () => {
              const current = ask();
              setAskError("");
              try {
                await current.run();
                if (asking() === current) setAsking(undefined);
              } catch (reason) {
                if (asking() === current) setAskError(failed(reason));
              }
            }} />
        }</Show>
      </>),
    };
  };
}
