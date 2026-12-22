import { Icon } from "./ui/Icon";
import { SegmentedControl } from "./ui/SegmentedControl";
import { Tooltip } from "./ui/Tooltip";
import { A, useLocation } from "@solidjs/router";
import { Show, createEffect, createSignal, on, onCleanup, type JSX } from "solid-js";
import { setThemeChoice, themeChoice } from "../theme";
import { stripBase } from "../lib/path";
import { sectionForPath } from "../lib/sections";
import {
  checkForUpdates,
  hasUpdateDot,
  initDesktopUpdate,
  openUpdateCard,
  setAccountMenuOpen,
  updateState,
} from "../lib/desktop-update";
import "./SidebarAccountMenu.css";

const themes = [
  { value: "light", label: "Light", icon: "sun" },
  { value: "dark", label: "Dark", icon: "moon" },
  { value: "system", label: "System", icon: "monitor" },
] as const;

/** The gear and its menu: Settings, Archive, Theme, who you are, and Sign out when given. */
export function SidebarAccountMenu(props: {
  avatar: JSX.Element;
  name: string;
  detail?: string | null;
  identityHref?: string;
  inviteProfile?: boolean;
  /** Archive moves into the app when Durable is on, so the menu leaves it out. */
  hideArchive?: boolean;
  logout?: JSX.Element;
}) {
  const location = useLocation();
  const [open, setOpen] = createSignal(false);
  const inSettings = () => sectionForPath(stripBase(location.pathname)).id === "settings";
  let menu: HTMLDivElement | undefined;
  let trigger: HTMLButtonElement | undefined;

  createEffect(on(() => [location.pathname, location.search], () => setOpen(false)));
  createEffect(() => {
    setAccountMenuOpen(open());
    onCleanup(() => setAccountMenuOpen(false));
  });
  createEffect(() => { initDesktopUpdate(); });
  const showUpdateDot = () => hasUpdateDot(updateState());
  const gearLabel = () => showUpdateDot() ? "Settings, update available" : "Settings";
  createEffect(() => {
    if (!open()) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu?.contains(target) && !trigger?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    onCleanup(() => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    });
  });

  const items = () => Array.from(
    menu?.querySelectorAll<HTMLElement>(':is([role="menuitem"], [role="radio"][aria-checked="true"]):not(:disabled)') ?? [],
  );

  function moveFocus(event: KeyboardEvent) {
    const choices = items();
    if (!choices.length) return;
    const current = choices.indexOf(document.activeElement as HTMLElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = (current + 1) % choices.length; break;
      case "ArrowUp": next = current <= 0 ? choices.length - 1 : current - 1; break;
      case "Home": next = 0; break;
      case "End": next = choices.length - 1; break;
      default: return;
    }
    event.preventDefault();
    choices[next]?.focus();
  }

  const identity = () => <>
    {props.avatar}
    <div class="sidebar-account-body">
      <div class="sidebar-account-name">{props.name}</div>
      <div class="sidebar-account-detail" classList={{ "sidebar-account-invite": !!props.inviteProfile }}>{props.detail}</div>
    </div>
  </>;

  return (
    <div class="sidebar-account-menu">
      <Tooltip label={gearLabel()} placement="right" disabled={open}>
        <button
          ref={trigger}
          class="nav-rail-button sidebar-account-toggle"
          type="button"
          aria-label={gearLabel()}
          aria-current={inSettings() ? "page" : undefined}
          aria-haspopup="menu"
          aria-expanded={open()}
          onClick={() => setOpen(!open())}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            setOpen(true);
            const choices = items();
            (event.key === "ArrowDown" ? choices[0] : choices.at(-1))?.focus();
          }}
        >
          <Icon name="settings" size={18} aria-hidden="true" />
          <Show when={showUpdateDot()}>
            <span class="account-update-dot" aria-hidden="true" />
          </Show>
        </button>
      </Tooltip>
      <Show when={open()}>
        <div ref={menu} class="account-menu" role="menu" aria-label="Settings" onKeyDown={moveFocus} onClick={(event) => {
          if (event.target instanceof Element) {
            const item = event.target.closest('[role="menuitem"]');
            if (item && !item.hasAttribute("data-keep-open")) setOpen(false);
          }
        }}>
          <A href="/settings" class="account-menu-item" role="menuitem">
            <Icon name="settings" aria-hidden="true" />
            Settings
          </A>
          <Show when={updateState()}>
            {(state) => {
              const s = () => state();
              const isReady = () => s().phase === "waiting" || s().phase === "ready";
              const isAvailable = () => Boolean(s().version) && ["available", "downloadFailed", "damaged", "installFailed", "notInApplications"].includes(s().phase);
              const isChecking = () => s().phase === "checking";
              const isUpToDate = () => s().phase === "upToDate";
              const isFailed = () => s().phase === "checkFailed";
              return (
                <button
                  type="button"
                  role="menuitem"
                  class="account-menu-item account-update-item"
                  classList={{
                    "account-update-item--new": isReady() || isAvailable(),
                    "account-update-item--muted": isChecking() || isUpToDate(),
                  }}
                  disabled={isChecking()}
                  data-keep-open={!isReady() && !isAvailable() ? "" : undefined}
                  onClick={() => {
                    if (isReady() || isAvailable()) void openUpdateCard();
                    else void checkForUpdates();
                  }}
                >
                  <Show when={isReady() || isAvailable()} fallback={
                    <Show when={isUpToDate()} fallback={
                      <Show when={isFailed()} fallback={<Icon name="refresh-cw" aria-hidden="true" />}>
                        <Icon name="triangle-alert" aria-hidden="true" />
                      </Show>
                    }>
                      <Icon name="check" aria-hidden="true" />
                    </Show>
                  }>
                    <Icon name="download" aria-hidden="true" />
                  </Show>
                  <span class="account-update-label">
                    {isReady()
                      ? "Restart to update"
                      : isAvailable()
                        ? `Update to ${s().version}`
                        : isChecking()
                          ? "Checking for updates…"
                          : isUpToDate()
                            ? "Mage is up to date"
                            : isFailed()
                              ? "Couldn't check. Try again"
                              : "Check for updates"}
                  </span>
                  <Show when={isReady()}>
                    <span class="account-update-meta">{s().version}</span>
                  </Show>
                  <Show when={isAvailable()}>
                    <span class="account-update-meta">Restarts Mage</span>
                  </Show>
                  <Show when={!isReady() && !isAvailable() && !isChecking() && !isFailed()}>
                    <span class="account-update-meta">{s().current}</span>
                  </Show>
                </button>
              );
            }}
          </Show>
          <Show when={!props.hideArchive}>
            <A href="/archive" class="account-menu-item" role="menuitem">
              <Icon name="archive" aria-hidden="true" />
              Archive
            </A>
          </Show>
          <hr class="account-menu-separator" />
          <div class="account-theme-row">
            <span><Icon name="sun-moon" aria-hidden="true" />Theme</span>
            <SegmentedControl label="Theme" options={themes} value={themeChoice()} onChange={setThemeChoice} iconOnly horizontalOnly />
          </div>
          <hr class="account-menu-separator" />
          <Show when={props.identityHref} fallback={<div class="account-menu-identity">{identity()}</div>}>
            {(href) => <A href={href()} class="account-menu-identity account-menu-identity-link" role="menuitem">
              {identity()}
              <Icon name="chevron-right" class="account-menu-identity-chevron" aria-hidden="true" />
            </A>}
          </Show>
          {props.logout}
        </div>
      </Show>
    </div>
  );
}
