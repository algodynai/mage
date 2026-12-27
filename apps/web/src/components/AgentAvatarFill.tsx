import { createEffect, createMemo, createRenderEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { decodeRibbonAvatar } from "@mage/shared/ribbon-avatar-wire";
import { defaultRibbonAvatar, ribbonAvatarUrl, type RibbonState } from "../lib/ribbon-avatar";

const [pageHidden, setPageHidden] = createSignal(globalThis.document?.hidden ?? false);
globalThis.document?.addEventListener("visibilitychange", () => setPageHidden(document.hidden));

const CONTROL = "a, button, [role=button], [role=option], [role=tab], [role^=menuitem]";

type AvatarProps = {
  avatar?: string | null;
  agentId: string;
  draggable?: boolean;
  class?: string;
  emojiClass?: string;
  label?: string;
  state?: RibbonState;
  /** Keep moving while the agent is idle. Only for a large avatar: each moving image repaints on every frame. */
  idleMotion?: boolean;
};

/** The stopped motion can be in any pose: fade its last look into the still image. */
function fadeOutCopy(image: HTMLImageElement) {
  if (!image.isConnected || !image.animate) return;
  const copy = image.cloneNode() as HTMLImageElement;
  copy.alt = "";
  copy.ariaHidden = "true";
  Object.assign(copy.style, {
    position: "absolute", margin: "0", pointerEvents: "none", left: `${image.offsetLeft}px`, top: `${image.offsetTop}px`,
    width: `${image.offsetWidth}px`, height: `${image.offsetHeight}px`,
  });
  image.after(copy);
  copy.animate({ opacity: [1, 0] }, { duration: 150, easing: "ease-out" }).onfinish = () => copy.remove();
}

function AvatarImage(props: AvatarProps & { image?: string }) {
  let element!: HTMLImageElement;
  const [failed, setFailed] = createSignal<string>();
  const [hovered, setHovered] = createSignal(false);
  const [onScreen, setOnScreen] = createSignal(true);
  const picture = () => props.image && failed() !== props.image ? props.image : undefined;
  const wantsMotion = createMemo(() => !picture() && (props.idleMotion || props.state === "working" || hovered()));
  const moving = createMemo(() => wantsMotion() && onScreen() && !pageHidden());
  const source = createMemo(() => picture() ?? ribbonAvatarUrl(
    decodeRibbonAvatar(props.avatar) ?? defaultRibbonAvatar(props.agentId),
    { state: props.state, agentId: props.agentId, still: !moving() },
  ));
  let wasMoving = false;
  const show = (next: string) => {
    if (wasMoving && onScreen() && !pageHidden()) fadeOutCopy(element);
    element.src = next;
    wasMoving = moving();
  };
  // The browser still repaints a moving image that a scroll container clips.
  createEffect(() => {
    if (!wantsMotion() || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)!.isIntersecting));
    observer.observe(element);
    onCleanup(() => {
      observer.disconnect();
      setOnScreen(true);
    });
  });
  onMount(() => {
    const control = element.closest(CONTROL) ?? element;
    const enter = (event: Event) => { if ((event as PointerEvent).pointerType !== "touch") setHovered(true); };
    const leave = () => setHovered(false);
    control.addEventListener("pointerenter", enter);
    control.addEventListener("pointerleave", leave);
    onCleanup(() => {
      control.removeEventListener("pointerenter", enter);
      control.removeEventListener("pointerleave", leave);
    });
  });
  return <img ref={(image) => {
    element = image;
    createRenderEffect(on(source, show));
  }} alt={props.label ?? ""} class={props.class} draggable={props.draggable}
    onError={() => setFailed(props.image)} />;
}

export function AgentAvatarFill(props: AvatarProps) {
  const image = () => props.avatar && /^(\/|https?:\/\/|data:image\/)/i.test(props.avatar) ? props.avatar : undefined;
  return <Show
    when={props.avatar && !image() && !decodeRibbonAvatar(props.avatar) && !props.avatar.startsWith("ribbon:v1:")}
    fallback={<AvatarImage {...props} image={image()} />}
  >
    <span class={props.emojiClass} role={props.label ? "img" : undefined} aria-label={props.label}>{props.avatar}</span>
  </Show>;
}
