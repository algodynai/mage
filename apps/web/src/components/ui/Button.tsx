import { A, type AnchorProps } from "@solidjs/router";
import { Icon, type IconName } from "./Icon";
import { JSX, Show, splitProps } from "solid-js";
import "./Button.css";

type ButtonProps = {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md" | "lg" | "xl";
  block?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  icon?: IconName;
  children?: JSX.Element;
} & JSX.ButtonHTMLAttributes<HTMLButtonElement>;

export function Button(props: ButtonProps) {
  const [local, rest] = splitProps(props, ["variant", "size", "block", "loading", "loadingLabel", "icon", "children", "class", "classList"]);
  const variant = () => local.variant ?? "secondary";

  return (
    <button
      type="button"
      class={local.class ? `ui-button ${local.class}` : "ui-button"}
      classList={{
        ...local.classList,
        "ui-button--sm": local.size === "sm",
        "ui-button--md": local.size === "md",
        "ui-button--lg": local.size === "lg",
        "ui-button--xl": local.size === "xl",
        "ui-button--block": local.block === true,
        "ui-button--primary": variant() === "primary",
        "ui-button--secondary": variant() === "secondary",
        "ui-button--danger": variant() === "danger",
        "ui-button--ghost": variant() === "ghost",
      }}
      {...rest}
    >
      <Show when={local.icon}>
        {(name) => <Icon name={name()} aria-hidden="true" />}
      </Show>
      {local.loading ? (local.loadingLabel ?? "…") : local.children}
    </button>
  );
}

/** An outlined navigation action with button styling and standard link behavior. */
export function ButtonLink(props: AnchorProps & { size?: "sm" | "md"; icon?: IconName }) {
  const [local, rest] = splitProps(props, ["size", "icon", "children", "classList"]);
  return <A {...rest} classList={{
    ...local.classList,
    "ui-button": true,
    "ui-button--secondary": true,
    "ui-button-link": true,
    "ui-button--sm": local.size === "sm",
    "ui-button--md": local.size === "md",
  }}>
    <Show when={local.icon}>{(name) => <Icon name={name()} aria-hidden="true" />}</Show>
    {local.children}
  </A>;
}
