import { Icon } from "./ui/Icon";
import { For, Show, createEffect, createSignal, onCleanup, onMount, type Accessor } from "solid-js";
import type { SkillAddAction } from "../lib/skills-sidebar";
import "./ui/ActionMenu.css";
import "./SkillsSidebar.css";

export function createSkillAddMenu(action: Accessor<SkillAddAction | undefined>) {
  const [anchor, setAnchor] = createSignal<{ trigger: HTMLButtonElement; source: "sidebar" | "page" }>();
  const close = () => setAnchor(undefined);
  const disabled = () => action()?.disabled ?? true;
  createEffect(() => { if (disabled()) close(); });
  return {
    expanded: (source: "sidebar" | "page") => anchor()?.source === source,
    disabled,
    busy: () => action()?.busy || undefined,
    toggle: (event: MouseEvent & { currentTarget: HTMLButtonElement }, source: "sidebar" | "page") => {
      if (!disabled()) setAnchor(anchor()?.trigger === event.currentTarget ? undefined : { trigger: event.currentTarget, source });
    },
    menu: () => <Show when={anchor()} keyed>{(entry) =>
      <SkillAddMenu trigger={entry.trigger} close={close} action={action} />}</Show>,
  };
}

function SkillAddMenu(props: {
  trigger: HTMLButtonElement;
  close: () => void;
  action: Accessor<SkillAddAction | undefined>;
}) {
  let menu!: HTMLDivElement;
  const buttons = () => Array.from(menu.querySelectorAll("button"));
  const closeAndFocus = () => { props.close(); props.trigger.focus(); };
  onMount(() => {
    if (typeof menu.showPopover === "function") {
      menu.setAttribute("popover", "manual");
      menu.showPopover();
    }
    const anchor = props.trigger.getBoundingClientRect();
    menu.style.top = `${anchor.bottom + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(anchor.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 8))}px`;
    buttons()[0]?.focus();
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !menu.contains(target) && !props.trigger.contains(target)) props.close();
    };
    document.addEventListener("pointerdown", dismissOutside);
    window.addEventListener("resize", props.close);
    onCleanup(() => {
      document.removeEventListener("pointerdown", dismissOutside);
      window.removeEventListener("resize", props.close);
    });
  });
  return <div ref={menu} class="action-menu action-menu--room-panel skills-add" role="menu" aria-label="Add skill" onKeyDown={(event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeAndFocus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const items = buttons();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const current = items.findIndex((item) => item === document.activeElement);
      items[(current + step + items.length) % items.length]?.focus();
    } else if (event.key === "Tab") closeAndFocus();
  }}>
    <For each={props.action()?.items}>{(item) => <>
      <button type="button" role="menuitem" aria-label={item.detail ? item.label : undefined} aria-description={item.detail} onClick={() => {
        if (props.action()?.disabled !== false) return;
        closeAndFocus();
        item.run();
      }}><Icon name={item.icon} aria-hidden="true" /><span>{item.label}<Show when={item.detail}><small class="action-menu-detail">{item.detail}</small></Show></span></button>
      <Show when={item.dividerAfter}><div class="action-menu-separator" role="separator" /></Show>
    </>}
    </For>
  </div>;
}
