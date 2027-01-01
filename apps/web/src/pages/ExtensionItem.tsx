/* The page of one item or entry of an extension, in a frame next to the sidebar. */
import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { createEffect, createMemo, Match, onCleanup, Show, Switch } from "solid-js";
import { durableModeSettled, useDurableMode } from "../api/durable-mode";
import { FrameView, type FrameControls } from "../components/chat/FrameView";
import { impersonationStatus } from "../components/ImpersonationBanner";
import { ItemTitle } from "../components/ItemTitle";
import { PageToolbar } from "../components/PageToolbar";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { iconName, type IconName } from "../components/ui/Icon";
import { capabilities } from "../lib/capabilities";
import { buildTitle } from "../lib/document-title";
import { answeredExtensions, extensionAnswers, extensionItemHref, extensionLists, extensionMissedRead, extensionReadFailed, readExtensionItems, watchExtensionItems, type AnsweredExtension } from "../lib/extension-items";
import { decodeRouteParam } from "../lib/path";
import { putAtTopOfGroup, sidebarArrangement } from "../lib/sidebar-arrangement";
import { showToast } from "../lib/toast";
import { ExtensionList } from "./ExtensionList";
import "./ExtensionItem.css";

/** The 2 messages of a page. All other shapes and fields are ignored. */
function parseMessage(data: unknown) {
  const { type, item } = (data ?? {}) as { type?: unknown; item?: { type?: unknown; id?: unknown } };
  if ((type !== "mage:navigate" && type !== "mage:created") || typeof item?.type !== "string" || typeof item.id !== "string") return;
  return { created: type === "mage:created", type: item.type, id: item.id };
}

type Page = { address: string; gateway?: string; extension: string; title: string; icon: IconName; url: string };

export function ExtensionItem() {
  const durable = useDurableMode();
  return (
    <Show when={durable() || !durableModeSettled()} fallback={
      <EmptyState variant="page" icon="puzzle" title="This page isn’t available"
        actions={[{ label: "Open Settings", href: "/settings/general" }]}>
        Turn on Natural conversations in Settings to use it.
      </EmptyState>
    }>
      <ItemPage />
    </Show>
  );
}

function ItemPage() {
  const location = useLocation();
  const params = useParams<{ gateway?: string; extension?: string; type?: string; id?: string }>();
  watchExtensionItems(() => true);

  const entryPath = () => params.extension === undefined ? String(location.query.entry ?? "") : undefined;
  /** The linked gateway of the open address. Absent for a local page. */
  const gateway = (): string | undefined => {
    if (entryPath() !== undefined) return location.query.gateway === undefined ? undefined : String(location.query.gateway);
    return params.gateway === undefined ? undefined : decodeRouteParam(params.gateway);
  };
  const address = () => JSON.stringify([gateway() ?? null,
    ...(entryPath() !== undefined ? [entryPath()] : [params.extension, params.type, params.id].map((part) => decodeRouteParam(part!)))]);
  /** The item of the open address in an extension of the last answer. */
  const openItem = (extension: AnsweredExtension) => extension.gateway === gateway() && entryPath() === undefined &&
    extension.id === decodeRouteParam(params.extension!)
    ? extension.items.find((other) => other.type === decodeRouteParam(params.type!) && other.id === decodeRouteParam(params.id!))
    : undefined;
  /** The page of the open address in the last answer. */
  const answered = (): Page | undefined => {
    const path = entryPath();
    for (const extension of answeredExtensions()) {
      if (extension.gateway !== gateway()) continue;
      const shared = { address: address(), gateway: extension.gateway, extension: extension.id };
      if (path !== undefined) {
        // The server refuses a change while a person is viewed as another one.
        if (impersonationStatus()?.active) return;
        const entry = extension.entries.find((other) => other.path === path);
        if (entry) return { ...shared, title: entry.name, icon: iconName(entry.icon), url: entry.path };
      } else {
        const item = openItem(extension);
        const type = item && extension.types.find(({ id }) => id === item.type);
        if (item?.path !== undefined) return { ...shared, title: item.title, icon: iconName(type?.icon), url: item.path };
      }
    }
  };
  /**
   * The list of the open address. Its address has no gateway, and the local one comes first. It stays while a gateway
   * or extension that has it misses a read.
   */
  const list = () => {
    if (gateway() !== undefined || entryPath() !== undefined) return;
    const [extension, type, id] = [params.extension, params.type, params.id].map((part) => decodeRouteParam(part!));
    // A local item with a page keeps its address, as its sidebar row does, also over a missed read.
    if (page()) return;
    const holders = extensionLists().filter((other) => other.extension === extension && other.item.type === type && other.item.id === id);
    const first = holders[0];
    if (!first) return;
    const icon = iconName(first.types.find((other) => other.id === type)?.icon);
    const away = holders.filter((other) => extensionMissedRead({ gateway: other.gateway, id: extension! }));
    return { extension: extension!, type: first.item.list!, title: first.item.title, icon, away: away.map((other) => other.gateway) };
  };
  // An open page stays while its gateway or its extension misses a read, so the person keeps what they typed.
  const page = createMemo((previous: Page | undefined): Page | undefined => {
    const next = answered();
    if (next || previous?.address !== address()) return next;
    return extensionMissedRead({ gateway: previous.gateway, id: previous.extension }) ? previous : undefined;
  });

  createEffect(() => {
    const title = list()?.title ?? page()?.title;
    if (title) document.title = buildTitle([title], capabilities.branding?.name);
  });

  const navigate = useNavigate();
  // An item that opens a thread has no page here.
  createEffect(() => {
    for (const extension of answeredExtensions()) {
      const item = openItem(extension);
      if (item?.thread) navigate(extensionItemHref(extension.id, item, extension.gateway), { replace: true });
    }
  });
  let gone = false;
  onCleanup(() => { gone = true; });

  async function onMessage({ extension, gateway }: Page, data: unknown) {
    const message = parseMessage(data);
    if (!message) return;
    const from = location.pathname + location.search;
    const fromEntry = entryPath() !== undefined;
    const group = fromEntry ? String(location.query.group ?? "") : "";
    const left = () => gone || location.pathname + location.search !== from;
    // This read starts after the message, so it has a new item.
    await readExtensionItems();
    const answer = extensionReadFailed() ? undefined : answeredExtensions().find((other) => other.id === extension && other.gateway === gateway);
    const item = answer?.items.find((other) => other.type === message.type && other.id === message.id);
    if (!item) {
      if (!left()) showToast("This item is not available.", "error");
      return;
    }
    if (message.created) {
      // Without this read, the list reads the order again by itself.
      await sidebarArrangement().read().catch(() => {});
      // The new item goes to its group, also when the person left.
      if (group) await putAtTopOfGroup(item.key, group, item.title);
    }
    if (left()) return;
    navigate(extensionItemHref(extension, item, gateway), { replace: message.created && fromEntry });
  }

  /** The header of the frame that shows. A linked page can expire or fail, so it can be loaded again. */
  const header = (controls: FrameControls) => (
    <Show when={page()}>{(shown) =>
      <PageToolbar>
        <div class="item-toolbar">
          <ItemTitle icon={shown().icon} title={shown().title} gateway={shown().gateway} />
          <Show when={shown().gateway}>
            <Button variant="ghost" class="item-reload" icon="rotate-cw" aria-label="Reload" title="Reload"
              disabled={controls.loading()} onClick={controls.reload}>{null}</Button>
          </Show>
        </div>
      </PageToolbar>
    }</Show>
  );

  return (
    <div class="item-page">
      <Switch>
        {/* Not keyed: a new read keeps the page, its scroll and its focus. */}
        <Match when={list()}>{(shown) => <ExtensionList {...shown()} />}</Match>
        <Match when={page()}>
          {/* Each address gets a new frame, so that one press on Back leaves the item. */}
          <Show when={JSON.stringify([page()!.address, page()!.url])} keyed>
            <FrameView mode="panel" renderHeader={header} onMessage={(data) => void onMessage(page()!, data)}
              target={{ kind: "extension", gateway: page()!.gateway, extensionId: page()!.extension, key: page()!.address, url: page()!.url, title: page()!.title }} />
          </Show>
        </Match>
        <Match when={extensionAnswers()}>
          <EmptyState variant="page" icon="map-pin-off" title="This item is not available"
            actions={[{ label: "Go to Chats", href: "/" }]}>
            {gateway() === undefined ? "Its extension can be off or not answering, or you can’t open it."
              : "Its gateway can be offline, its extension can be off or not answering, or you can’t open it."}
          </EmptyState>
        </Match>
        <Match when={extensionReadFailed()}>
          <div class="item-note" role="alert">
            <p>This page could not be loaded.</p>
            <Button size="sm" icon="rotate-cw" onClick={() => void readExtensionItems()}>Try again</Button>
          </div>
        </Match>
        <Match when={true}>
          <div class="item-note" role="status">Loading…</div>
        </Match>
      </Switch>
    </div>
  );
}
