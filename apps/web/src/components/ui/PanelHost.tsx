import { batch, createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js";
import { createDiscardPrompt } from "../agent-management/discard";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";

export type PanelDefinition = {
  id: string;
  label: string;
  title: () => JSX.Element;
  icon: () => JSX.Element;
  leading?: boolean;
  warningLabel?: () => string | undefined;
  detail?: () => string | undefined;
  attention?: () => string | undefined;
  /** A question that waits for the person. The button has an accent dot, and the desktop tooltip shows the text. */
  question?: () => string | undefined;
  dirty?: () => boolean;
  /** A nested view of the panel: the header shows a way back in place of the title, and Escape runs it. */
  back?: () => { label: string; run: () => void } | undefined;
  busy?: () => boolean;
  onOpen?: () => void;
  /** Runs after an explicit close from the panel, its button, or the shortcut. */
  onClose?: () => void;
  /** Keep this panel alongside view tabs in the desktop chat stage. */
  homeTab?: boolean;
  /**
   * Only the page opens it: no button, no phone tab, no place in the keyboard shortcut. The desktop button shows
   * while it has a warning.
   */
  quiet?: boolean;
  /** The desktop button shows the label, and the label names the phone button when this is the only tool. */
  named?: boolean;
  /** On the desktop the content fills the panel, with no title row. */
  bare?: boolean;
  content: () => JSX.Element;
};

const needsAttention = (panel: PanelDefinition) => !!(panel.question?.() || panel.attention?.());
const lastUsedPanels = new Map<string, string>();

export function createPanelHost(panels: Accessor<readonly PanelDefinition[]>, sessionKey?: string) {
  const [activeId, setActiveId] = createSignal<string>();
  let opener: HTMLElement | undefined;
  let lastId = sessionKey ? lastUsedPanels.get(sessionKey) : undefined;
  const active = createMemo(() => panels().find((panel) => panel.id === activeId()));
  const dirty = () => !!active()?.dirty?.();
  const busy = () => !!active()?.busy?.();
  const discard = createDiscardPrompt(dirty, "Discard unsaved changes?");
  createEffect(() => { if (!active()) setActiveId(undefined); });
  /** The panels that have a button, a phone tab and a place in the shortcut. */
  const tools = () => panels().filter((panel) => !panel.quiet);

  /** The panel that names the phone button, when it is the only tool. */
  const namedTool = () => { const [first, ...rest] = tools(); return first?.named && !rest.length ? first : undefined; };

  /** `opened` runs after the panel opens, so it is skipped when the user keeps unsaved changes. */
  function open(id: string, trigger?: HTMLElement, opened?: () => void, remember = true) {
    if (busy() || activeId() === id || !panels().some((panel) => panel.id === id)) return;
    discard.request(() => {
      const panel = panels().find((entry) => entry.id === id);
      if (!panel) return;
      opener = trigger ?? opener;
      if (remember && !panel.quiet) {
        lastId = id;
        if (sessionKey) lastUsedPanels.set(sessionKey, id);
      }
      setActiveId(id);
      panel.onOpen?.();
      opened?.();
    });
  }
  function close(then?: () => void) {
    if (busy()) return;
    discard.request(() => batch(() => { setActiveId(undefined); then?.(); }));
  }
  function closeExplicit(then?: () => void) {
    const panel = active();
    close(() => { panel?.onClose?.(); then?.(); });
  }
  function back() {
    const way = active()?.back?.();
    if (way && !busy()) discard.request(way.run);
  }
  function dismissOverlayAt(event: MouseEvent, dismiss: () => void) {
    // The form is portalled over the controls. Route a press on a panel control
    // through its normal guarded action, while keeping the rest of the app modal.
    for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
      const control = element.closest<HTMLButtonElement>(".panel-tool-button, .panel-surface-header button");
      if (control) {
        control.click();
        return;
      }
    }
    discard.request(dismiss);
  }
  function toggleLast(trigger?: HTMLElement) {
    if (active()) closeExplicit();
    else {
      const next = tools().find((panel) => panel.id === lastId) ?? tools()[0];
      if (next) open(next.id, trigger);
    }
  }
  onMount(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((!active() && !tools().length) || event.defaultPrevented || event.isComposing || event.repeat ||
          event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey) || event.key !== ".") return;
      if (event.target instanceof Element && event.target.closest('dialog[open], [role="alertdialog"]')) return;
      event.preventDefault();
      if (!discard.pending()) toggleLast(document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
    };
    window.addEventListener("keydown", keydown);
    onCleanup(() => window.removeEventListener("keydown", keydown));
  });

  return {
    panels, tools, active, dirty,
    /** The accessible name of the phone button and of its tabs. */
    toolsLabel: () => namedTool()?.label ?? "Agent tools",
    /** The phone button of a named panel is about that panel only. */
    toolsPressed: () => { const named = namedTool(); return named ? active()?.id === named.id : !!active(); },
    toggleTools: (trigger?: HTMLElement) => {
      const named = namedTool();
      if (!named) toggleLast(trigger);
      else if (active()?.id === named.id) closeExplicit();
      else open(named.id, trigger);
    },
    busy, open, close, back,
    openAutomatically: (id: string) => open(id, undefined, undefined, false),
    /** Runs `proceed` now, or after the user drops the unsaved changes. */
    confirm: discard.request, toggleLast, dismissOverlayAt, Dialog: discard.Dialog,
    isOpen: (id: string) => active()?.id === id,
    toggle: (id: string, trigger?: HTMLElement) => active()?.id === id ? closeExplicit() : open(id, trigger),
    closeFromSurface: () => closeExplicit(() => { if (opener?.isConnected) opener.focus(); }),
    anyAttention: () => tools().some(needsAttention),
    anyQuestion: () => tools().some((panel) => !!panel.question?.()),
  };
}

type PanelHost = ReturnType<typeof createPanelHost>;
function AttentionDot(props: { shown: boolean; question: boolean }) {
  return <Show when={props.shown}><span class="panel-attention" classList={{ "panel-attention-question": props.question }} aria-hidden="true" /></Show>;
}
const attentionLabel = (label: string, attention: boolean) => attention ? label + ", needs attention" : label;

export function PanelButtons(props: { host: PanelHost; phone?: boolean; leading?: boolean }) {
  return <Show when={props.phone} fallback={
    <For each={props.host.panels().filter((panel) => !!panel.leading === !!props.leading && (!panel.quiet || !!panel.warningLabel?.()))}>{(panel) => <Tooltip label={panel.label} detail={panel.question?.() || panel.detail?.()} warning={panel.attention?.()} placement="bottom">
      <button type="button" class="chat-toolbar-button panel-tool-button"
        classList={{ "panel-tool-leading": panel.leading, "panel-tool-warning": !!panel.warningLabel?.(), "panel-tool-named": panel.named }}
        aria-label={attentionLabel([panel.label, panel.warningLabel?.()].filter(Boolean).join(", "), needsAttention(panel))} aria-pressed={props.host.isOpen(panel.id)}
        onClick={(event) => props.host.toggle(panel.id, event.currentTarget)}>
        {panel.icon()}
        <Show when={panel.named}><span>{panel.label}</span></Show>
        <Show when={panel.warningLabel?.()}>{(label) => <span>{label()}</span>}</Show>
        <AttentionDot shown={needsAttention(panel)} question={!!panel.question?.()} />
      </button>
    </Tooltip>}</For>
  }>
    <Show when={props.host.tools().length}>
      <button type="button" class="chat-toolbar-button panel-tool-button" aria-label={attentionLabel(props.host.toolsLabel(), props.host.anyAttention())}
        aria-pressed={props.host.toolsPressed()} onClick={(event) => props.host.toggleTools(event.currentTarget)}>
        <Icon name="panel-right" aria-hidden="true" />
        <AttentionDot shown={props.host.anyAttention()} question={props.host.anyQuestion()} />
      </button>
    </Show>
  </Show>;
}

export function BackButton(props: { label: string; ariaLabel?: string; onClick: () => void }) {
  return <button type="button" class="panel-surface-back" aria-label={props.ariaLabel} onClick={() => props.onClick()}>
    <Icon name="arrow-left" aria-hidden="true" />{props.label}
  </button>;
}

export function PanelSurface(props: { host: PanelHost; phone: boolean }) {
  const id = createUniqueId();
  const tabbed = (panel: PanelDefinition) => props.phone && !panel.quiet && !panel.bare;
  const closeButton = (floating?: boolean) => <button type="button" class="chat-toolbar-button" classList={{ "panel-surface-close": floating }}
    aria-label="Close panel" onClick={props.host.closeFromSurface}>
    <Icon name="x" aria-hidden="true" />
  </button>;
  return <Show when={props.host.active()}>{(panel) =>
    <section class="panel-surface" classList={{ "panel-surface-page-row": props.phone && panel().bare }} aria-label={panel().label} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (panel().back?.()) props.host.back();
      else props.host.closeFromSurface();
    }}>
      {/* A bare page on a phone draws the only row, and keeps its right end free for the close button. */}
      <Show when={!panel().bare} fallback={<Show when={props.phone}>{closeButton(true)}</Show>}>
      <header class="panel-surface-header">
        <Show when={props.phone && !panel().quiet} fallback={
          <Show when={panel().back?.()} fallback={<h2>{panel().title()}</h2>}>
            {(way) => <BackButton label={way().label} onClick={props.host.back} />}
          </Show>
        }>
          <div class="panel-surface-tabs" role="tablist" aria-label={props.host.toolsLabel()} onKeyDown={(event) => {
            const tabs = props.host.tools();
            const index = tabs.findIndex((tab) => tab.id === panel().id);
            const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
              : event.key === "ArrowRight" ? (index + 1) % tabs.length
              : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : -1;
            if (next < 0) return;
            event.preventDefault();
            props.host.open(tabs[next].id);
            if (props.host.isOpen(tabs[next].id)) document.getElementById(id + "-" + tabs[next].id)?.focus();
          }}>
            <For each={props.host.tools()}>{(tab) => <button type="button" role="tab"
              id={id + "-" + tab.id} aria-controls={tab.id === panel().id ? id : undefined}
              aria-selected={tab.id === panel().id} tabIndex={tab.id === panel().id ? 0 : -1}
              onClick={() => props.host.open(tab.id)}>{tab.label}</button>}</For>
          </div>
        </Show>
        {closeButton()}
      </header>
      </Show>
      <Show when={props.phone && panel().back?.()}>
        {(way) => <div class="panel-surface-back-row"><BackButton label={way().label} onClick={props.host.back} /></div>}
      </Show>
      <div class="panel-surface-body" classList={{ "panel-surface-home-body": panel().homeTab, "panel-surface-bare-body": panel().bare }} id={id}
        role={tabbed(panel()) ? "tabpanel" : undefined}
        aria-labelledby={tabbed(panel()) ? id + "-" + panel().id : undefined}><Show when={panel()} keyed>{(active) => active.content()}</Show></div>
    </section>
  }</Show>;
}
