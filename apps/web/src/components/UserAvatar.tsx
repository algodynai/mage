import { Icon, type IconName } from "./ui/Icon";
import { Show, createSignal } from "solid-js";

export function UserAvatar(props: {
  name?: string | null;
  email?: string | null;
  image?: string | null;
  fallbackImage?: string | null;
  iconFallback?: boolean;
  fallbackIcon?: IconName;
  onLoad?: (url: string) => void;
  onError?: (url: string) => void;
  class?: string;
}) {
  const [failedImage, setFailedImage] = createSignal<string>();
  const [failedFallback, setFailedFallback] = createSignal<string>();
  const [loadedImage, setLoadedImage] = createSignal<string>();
  const initials = () => {
    const name = props.name?.trim();
    if (name) return name.split(/\s+/).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("");
    const local = props.email?.trim().split("@")[0];
    const parts = local?.split(/[._-]+/).filter(Boolean) ?? [];
    if (parts.length > 1) return parts.slice(0, 2).map((part) => part[0]!.toUpperCase()).join("");
    return parts[0]?.[0]?.toUpperCase() ?? "?";
  };
  const image = () => props.image && props.image !== failedImage() ? props.image
    : props.fallbackImage && props.fallbackImage !== failedFallback() ? props.fallbackImage : undefined;
  const fallback = () => props.iconFallback ? <Icon name={props.fallbackIcon ?? "user"} /> : initials();
  return (
    <span class={props.class} aria-hidden="true" style={{ overflow: "hidden" }}>
      <Show when={props.iconFallback ? !image() || image() !== loadedImage() : !image()}>{fallback()}</Show>
      <Show when={image()} keyed>{(src) => (
        <img src={src} alt="" referrerPolicy="no-referrer"
          style={{ width: "100%", height: "100%", "object-fit": "cover", display: props.iconFallback ? loadedImage() === src ? "block" : "none" : undefined }}
          onLoad={() => { setLoadedImage(src); props.onLoad?.(src); }}
          onError={() => {
            if (src === props.image) setFailedImage(src);
            if (src === props.fallbackImage) setFailedFallback(src);
            props.onError?.(src);
          }} />
      )}</Show>
    </span>
  );
}
