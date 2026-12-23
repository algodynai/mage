import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { releaseCatalogChanged } from "../api/release-catalog";
import { capabilities, capabilitiesFailed, capabilitiesReady } from "../lib/capabilities";
import { updateCardVisible } from "../lib/desktop-update";
import { isDesktopWindow } from "../lib/desktop-window";
import {
  AUTO_CLOSE_DELAY_MS,
  CHECK_INTERVAL_MS,
  checkExtensionUpdates,
  clearCompletedExtensionUpdates,
  dismissLocalExtensionUpdates,
  enqueueAllExtensionUpdates,
  enqueueExtensionUpdate,
  extensionUpdateRows,
  formatFailureMessage,
  formatWaitingMessage,
  isOwnCatalogChangeEvent,
  type ExtensionUpdateRow,
} from "../lib/extension-updates";
import { stripBase } from "../lib/path";
import { isSuperadmin } from "../lib/roles";
import { toastBottom } from "../lib/toast";
import { Icon } from "./ui/Icon";
import "./ExtensionUpdatesList.css";

const BASE_TOP_PX = 96;
const TOAST_GAP_PX = 12;
const EXIT_MS = 150;

function canManageLocalExtensions(): boolean {
  if (!capabilitiesReady() || capabilitiesFailed()) return false;
  if (!capabilities.multiUser) return true;
  return isSuperadmin(capabilities.user?.role);
}

function isHiddenRoute(pathname: string): boolean {
  const path = stripBase(pathname);
  return path.startsWith("/login") || path === "/setup" || path.startsWith("/setup/");
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false);
}

function useNarrowWindow(): () => boolean {
  const [narrow, setNarrow] = createSignal(
    typeof window !== "undefined" && (window.matchMedia?.("(max-width: 768px)")?.matches ?? false),
  );
  onMount(() => {
    const query = window.matchMedia?.("(max-width: 768px)");
    if (!query) return;
    const sync = () => setNarrow(query.matches);
    sync();
    query.addEventListener?.("change", sync);
    onCleanup(() => query.removeEventListener?.("change", sync));
  });
  return narrow;
}

function RowLogo(props: { src?: string }) {
  const [broken, setBroken] = createSignal(false);
  return (
    <Show
      when={!broken() ? props.src : undefined}
      fallback={
        <span class="extension-updates__logo-fallback" aria-hidden="true">
          <Icon name="puzzle" size={16} />
        </span>
      }
    >
      {(src) => <img class="extension-updates__logo" src={src()} alt="" onError={() => setBroken(true)} />}
    </Show>
  );
}

export function ExtensionUpdatesList(props: { pathname?: string }) {
  const desktop = isDesktopWindow();
  const narrow = useNarrowWindow();
  const [expanded, setExpanded] = createSignal(false);
  const [closing, setClosing] = createSignal(false);
  const [hovered, setHovered] = createSignal(false);
  const [focused, setFocused] = createSignal(false);
  const [entered, setEntered] = createSignal(false);
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  let checkTimer: ReturnType<typeof setInterval> | undefined;

  const allowed = createMemo(() => {
    const path = props.pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
    return desktop && canManageLocalExtensions() && !isHiddenRoute(path);
  });

  const rows = createMemo(() => extensionUpdateRows(undefined));
  const blockedByMageCard = createMemo(() => narrow() && updateCardVisible());
  const visible = createMemo(() => allowed() && !blockedByMageCard() && rows().length > 0);

  const leftCount = createMemo(() => rows().filter((row) => row.status !== "updated").length);
  const actionableCount = createMemo(() => rows().filter((row) => row.status === "available" || row.status === "failed").length);
  const allUpdated = createMemo(() => rows().length > 0 && rows().every((row) => row.status === "updated"));

  const title = createMemo(() => {
    if (allUpdated()) return rows().length > 1 ? "Extensions updated" : "Extension updated";
    const count = leftCount();
    return `${count} extension update${count === 1 ? "" : "s"}`;
  });

  const shownRows = createMemo(() => (expanded() || rows().length <= 4 ? rows() : rows().slice(0, 3)));
  const hiddenCount = createMemo(() => rows().length - shownRows().length);

  const topStyle = createMemo(() => {
    const bottom = toastBottom();
    if (bottom + TOAST_GAP_PX > BASE_TOP_PX) return `${Math.ceil(bottom + TOAST_GAP_PX)}px`;
    return undefined;
  });

  const clearTimers = () => {
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = undefined; }
    if (exitTimer) { clearTimeout(exitTimer); exitTimer = undefined; }
  };

  onMount(() => {
    const onCatalogChange = (event: Event) => {
      if (!allowed() || isOwnCatalogChangeEvent()) return;
      if (event instanceof CustomEvent && (event.detail === null || event.detail === undefined)) {
        void checkExtensionUpdates(undefined).catch(() => undefined);
      }
    };
    window.addEventListener(releaseCatalogChanged, onCatalogChange);
    onCleanup(() => {
      window.removeEventListener(releaseCatalogChanged, onCatalogChange);
      clearTimers();
      if (checkTimer) clearInterval(checkTimer);
    });
  });

  createEffect(() => {
    if (!allowed()) {
      if (checkTimer) { clearInterval(checkTimer); checkTimer = undefined; }
      return;
    }
    void checkExtensionUpdates(undefined).catch(() => undefined);
    if (!checkTimer) {
      checkTimer = setInterval(() => {
        void checkExtensionUpdates(undefined).catch(() => undefined);
      }, CHECK_INTERVAL_MS);
    }
  });

  createEffect(() => {
    if (!visible()) {
      setEntered(false);
      setClosing(false);
      clearTimers();
      return;
    }
    if (!entered()) setEntered(true);
  });

  createEffect(() => {
    if (!visible() || !allUpdated() || hovered() || focused()) {
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = undefined; }
      if (exitTimer) { clearTimeout(exitTimer); exitTimer = undefined; }
      if (closing()) setClosing(false);
      return;
    }
    if (closeTimer || closing()) return;
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      if (prefersReducedMotion()) {
        clearCompletedExtensionUpdates(undefined);
        return;
      }
      setClosing(true);
      exitTimer = setTimeout(() => {
        exitTimer = undefined;
        setClosing(false);
        clearCompletedExtensionUpdates(undefined);
      }, EXIT_MS);
    }, AUTO_CLOSE_DELAY_MS);
  });

  function renderEnd(row: ExtensionUpdateRow) {
    return (
      <Switch>
        <Match when={row.status === "available"}>
          <button
            type="button"
            class="extension-updates__link"
            aria-label={`Update ${row.name}`}
            onClick={() => enqueueExtensionUpdate(undefined, row.id)}
          >
            Update
          </button>
        </Match>
        <Match when={row.status === "updating"}>
          <span class="extension-updates__status">
            <Icon name="loader-circle" size={15} aria-hidden="true" />
            <span>Updating…</span>
          </span>
        </Match>
        <Match when={row.status === "queued"}>
          <span class="extension-updates__status">Next</span>
        </Match>
        <Match when={row.status === "updated"}>
          <span class="extension-updates__status">
            <Icon name="check" size={15} class="extension-updates__ok" aria-hidden="true" />
            <span>Updated</span>
          </span>
        </Match>
        <Match when={row.status === "waiting"}>
          <button
            type="button"
            class="extension-updates__link"
            aria-label={`Update now ${row.name}`}
            onClick={() => enqueueExtensionUpdate(undefined, row.id, { now: true })}
          >
            Update now
          </button>
        </Match>
        <Match when={row.status === "failed"}>
          <button
            type="button"
            class="extension-updates__link"
            aria-label={`Try again ${row.name}`}
            onClick={() => enqueueExtensionUpdate(undefined, row.id)}
          >
            Try again
          </button>
        </Match>
      </Switch>
    );
  }

  return (
    <Show when={visible()}>
      <section
        class="extension-updates"
        classList={{ "extension-updates--in": entered(), "extension-updates--out": closing() }}
        style={topStyle() ? { top: topStyle() } : undefined}
        role="status"
        aria-label="Extension updates"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocusIn={() => setFocused(true)}
        onFocusOut={(event) => {
          const next = event.relatedTarget as Node | null;
          if (!next || !event.currentTarget.contains(next)) setFocused(false);
        }}
      >
        <header class="extension-updates__header">
          <h2 class="extension-updates__title">{title()}</h2>
          <Show when={actionableCount() >= 2}>
            <button
              type="button"
              class="extension-updates__link"
              onClick={() => enqueueAllExtensionUpdates(undefined)}
            >
              Update all
            </button>
          </Show>
          <button
            type="button"
            class="extension-updates__close"
            aria-label="Dismiss"
            onClick={() => dismissLocalExtensionUpdates()}
          >
            <Icon name="x" size={15} aria-hidden="true" />
          </button>
        </header>
        <ul class="extension-updates__list">
          <For each={shownRows()}>
            {(row) => (
              <li class="extension-updates__row">
                <RowLogo src={row.iconDataUri} />
                <span class="extension-updates__name">
                  <strong>{row.name}</strong>
                  <span class="extension-updates__version">{row.version}</span>
                </span>
                {renderEnd(row)}
                <Show when={row.status === "waiting"}>
                  <p class="extension-updates__msg">{formatWaitingMessage(row.inUseBy)}</p>
                </Show>
                <Show when={row.status === "failed"}>
                  <p class="extension-updates__msg extension-updates__msg--bad" role="alert">
                    {row.failureMessage ?? formatFailureMessage(row)}
                  </p>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={hiddenCount() > 0}>
          <button
            type="button"
            class="extension-updates__link extension-updates__more"
            onClick={() => setExpanded(true)}
          >
            {`Show ${hiddenCount()} more`}
          </button>
        </Show>
      </section>
    </Show>
  );
}
