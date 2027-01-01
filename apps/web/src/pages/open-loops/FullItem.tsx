import { createEffect, createMemo, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { OpenLoop } from "../../api/open-loops";
import { Icon } from "../../components/ui/Icon";
import type { createAgents } from "./agents";
import type { createOpenLoops, Press } from "./list-state";
import { Avatar, Composer, Exchange, Links, MarkUnread, Place, span, stored } from "./parts";

/**
 * The open item at phone width, over the whole screen. It is a modal dialog, so all below it takes no input.
 * It stays while the open item changes.
 */
export function FullItem(props: {
  state: ReturnType<typeof createOpenLoops>;
  agents: ReturnType<typeof createAgents>;
  /** The message with Undo: it must be in the dialog to be usable. */
  message: JSX.Element;
  onBack: () => void;
  onClose: (item: OpenLoop) => void;
  onSend: (item: OpenLoop, press?: Press) => void;
  onUnread: (item: OpenLoop) => void;
}) {
  let dialog!: HTMLDialogElement;
  let backButton!: HTMLButtonElement;
  let scroller!: HTMLDivElement;
  const item = () => {
    const open = props.state.openItem()!;
    return props.state.item(open.id) ?? open;
  };

  /** The step button keeps the focus. When it goes off, Back takes it. */
  const step = (button: HTMLButtonElement, id: string) => {
    button.focus({ preventScroll: true });
    props.state.step(id);
    if (button.disabled) backButton.focus({ preventScroll: true });
  };

  // The on-screen keyboard shrinks only the visual viewport. The item follows it, so the box stays in view.
  const viewport = window.visualViewport;
  const fit = () => {
    dialog.style.top = `${viewport!.offsetTop}px`;
    dialog.style.height = `${viewport!.height}px`;
    // The box of an item with a page scrolls with the page, so the keyboard can cover it.
    document.activeElement?.closest(".open-loops-scroll .open-loops-box")?.scrollIntoView?.({ block: "nearest" });
  };
  onMount(() => {
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
    if (viewport) {
      fit();
      viewport.addEventListener("resize", fit);
      viewport.addEventListener("scroll", fit);
    }
    backButton.focus({ preventScroll: true });
  });
  onCleanup(() => {
    viewport?.removeEventListener("resize", fit);
    viewport?.removeEventListener("scroll", fit);
  });

  // Another item starts at the top of its text, and Back takes the focus from all but a step button.
  // The memo runs this only when the ID changes, not at each new version of the same item.
  createEffect(on(createMemo(() => item().id), () => {
    scroller.scrollTop = 0;
    if (!document.activeElement?.matches(".open-loops-step:enabled")) backButton.focus({ preventScroll: true });
  }, { defer: true }));

  const word = () => props.state.going(item().id)?.word;
  const place = () => item().place.kind;
  const page = () => !!item().page;
  const when = () => {
    const { at } = item();
    if (at === undefined) return "";
    const past = span(at, props.state.now());
    return past ? `${past} ago` : "just now";
  };

  const composer = () => <Composer state={props.state} agents={props.agents} item={item()}
    onSend={() => props.onSend(item())}
    onEscape={() => props.onBack()} />;

  return <dialog ref={dialog} class="open-loops-full" role="dialog" aria-modal="true" aria-label={item().text}
    onCancel={(event) => event.preventDefault()}
    onKeyDown={(event) => {
      // The reply box and the agent picker take their own Escape.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // A key of a text composition (IME) belongs to it.
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      props.onBack();
    }}>
    <div class="open-loops-bar">
      <button type="button" ref={backButton} class="open-loops-icon open-loops-back" aria-label="Back to the list"
        onClick={() => props.onBack()}>
        <Icon name="chevron-left" size={20} aria-hidden="true" />
      </button>
      <span class="open-loops-position">{props.state.position().at} of {props.state.position().total}</span>
      <button type="button" class="open-loops-icon open-loops-step" aria-label="Previous"
        disabled={!props.state.position().previous}
        onClick={(event) => step(event.currentTarget, props.state.position().previous!)}>
        <Icon name="chevron-up" size={20} aria-hidden="true" />
      </button>
      <button type="button" class="open-loops-icon open-loops-step" aria-label="Next"
        disabled={!props.state.position().next}
        onClick={(event) => step(event.currentTarget, props.state.position().next!)}>
        <Icon name="chevron-down" size={20} aria-hidden="true" />
      </button>
      {/* The same button, so that it keeps the focus. A click on a row that leaves does nothing. */}
      <button type="button" class="open-loops-close" classList={{ done: !!word() }} onClick={() => props.onClose(item())}>
        <span class="open-loops-tick"><Icon name="check" size={word() ? 11 : 16} aria-hidden="true" /></span>
        {word() ?? props.state.closeWord(item())}
      </button>
    </div>
    <div class="open-loops-scroll" classList={{ page: page() }} ref={scroller}>
      <div class="open-loops-who">
        <Avatar agent={item().agent} size={page() ? 28 : 36} />
        <div>
          {/* The question of a page is its title: the page is below it. */}
          <Show when={!page()} fallback={<>
            <h2>{item().text}</h2>
            <Place item={item()} name={item().agent.name} />
          </>}>
          <b>{item().agent.name}</b>
          <Show when={place() !== "memory"} fallback={
            <p class="open-loops-meta">From memory, {stored(item(), props.state.now())}</p>
          }>
            <p class="open-loops-meta">
              <Show when={place() !== "none" || item().source}><Place item={item()} /><span>, </span></Show>
              <span>{when()}</span>
            </p>
          </Show>
          </Show>
        </div>
      </div>
      <Show when={item().type === "loop" && !page()}><h2>{item().text}</h2></Show>
      {/* A new item gets a new exchange, so no text of the last one stays. */}
      <Show when={item().id} keyed>{(_id) => <Exchange state={props.state} item={item()} onPress={(press) => props.onSend(item(), press)} />}</Show>
      <Show when={page()}>{composer()}</Show>
      <Links item={item()}>
        <MarkUnread state={props.state} id={item().id} onClick={() => props.onUnread(item())} />
      </Links>
    </div>
    <div class="open-loops-dock">
      {props.message}
      <Show when={!page()}>{composer()}</Show>
    </div>
  </dialog>;
}
