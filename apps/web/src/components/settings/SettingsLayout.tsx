import { Show, createEffect, createSignal, createUniqueId, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Icon, type IconName } from "../ui/Icon";
import "./settings.css";

/** A titled block of a Settings page: heading with an optional count and one control on the right, a help line, then its rows. */
export function SettingsSection(props: { title: string; heading?: "h2" | "h3"; count?: number; right?: JSX.Element; help?: JSX.Element; children?: JSX.Element }) {
  const id = createUniqueId();
  return <section class="settings-section" aria-labelledby={id}>
    <div class="settings-section-head">
      <Dynamic component={props.heading ?? "h2"} class="settings-section-title"><span id={id}>{props.title}</span><Show when={props.count !== undefined}><span class="settings-count">{props.count}</span></Show></Dynamic>
      <Show when={props.right}><div class="settings-section-right">{props.right}</div></Show>
    </div>
    <Show when={props.help}><p class="settings-section-help">{props.help}</p></Show>
    {props.children}
  </section>;
}

export type SettingField = { id: string; describedBy: string };

/**
 * One setting: label and help on the left, its control on the right. On a phone the control drops under the label,
 * unless `inline` keeps it on the right (a switch). `nested` hangs the row off the one above. `error` takes the help's
 * place as danger text. Give `children` as a function to get the ids that tie a field to its `<label>` and its help
 * or error line.
 */
export function SettingRow(props: {
  label: JSX.Element;
  help?: JSX.Element;
  error?: JSX.Element;
  /** Lines under the help: a setting's current level, a lock note or a save error. */
  below?: JSX.Element;
  /** Align the control with the top of the label text instead of centring it. */
  top?: boolean;
  nested?: boolean;
  inline?: boolean;
  children?: JSX.Element | ((field: SettingField) => JSX.Element);
}) {
  const id = createUniqueId();
  const helpId = `${id}-help`;
  const control = () => {
    const children = props.children;
    return typeof children === "function" ? children({ id, describedBy: helpId }) : children;
  };
  return <div class="setting-row" classList={{ "setting-row--nested": props.nested, "setting-row--inline": props.inline, "setting-row--top": props.top }}>
    <div class="setting-row-label">
      {typeof props.children === "function" ? <label for={id}>{props.label}</label> : <strong>{props.label}</strong>}
      <Show when={props.error} fallback={<Show when={props.help}><p id={helpId}>{props.help}</p></Show>}>
        <p id={helpId} class="setting-row-error" role="alert">{props.error}</p>
      </Show>
      {props.below}
    </div>
    <div class="setting-row-control">{control()}</div>
  </div>;
}

/** The list that holds `ListRow`s. */
export function ListRows(props: { children: JSX.Element; busy?: boolean; label?: string }) {
  return <ul class="list-rows" role="list" aria-label={props.label} aria-busy={props.busy}>{props.children}</ul>;
}

/**
 * A row of a list: a tile (a logo, an icon, or your own `tile` such as a team tile), the name with an optional version,
 * a one-line description and meta line, a line of facts under them, actions on the right and an optional block under the text.
 */
export function ListRow(props: {
  name: JSX.Element;
  label?: string;
  version?: string;
  nameAside?: JSX.Element;
  tileless?: boolean;
  description?: JSX.Element;
  meta?: JSX.Element;
  logo?: string;
  icon?: IconName;
  tile?: JSX.Element;
  actions?: JSX.Element;
  extra?: JSX.Element;
  /** A line of facts under the text, such as a team's people and agents. */
  under?: JSX.Element;
  dimmed?: boolean;
  /** Draw the meta line above the description (Local CLIs: the path, then what to know). */
  metaFirst?: boolean;
  /** On a phone the actions move to their own full-width line under the text and tile. */
  phoneActions?: boolean;
  /** On a phone, put the actions on their own line under the text instead of on the right. */
  stackActions?: boolean;
}) {
  const description = () => <Show when={props.description}><div class="list-row-description">{props.description}</div></Show>;
  const meta = () => <Show when={props.meta}><div class="list-row-meta">{props.meta}</div></Show>;
  const [brokenLogo, setBrokenLogo] = createSignal(false);
  createEffect(() => { void props.logo; setBrokenLogo(false); });
  return <li class="list-row" aria-label={props.label} classList={{ "list-row--dimmed": props.dimmed, "list-row--tileless": props.tileless, "list-row--phone-actions": props.phoneActions, "list-row--stack-actions": props.stackActions }}>
    <Show when={!props.tileless}><Show when={props.tile} fallback={
      <span class="list-row-tile">
        <Show when={brokenLogo() ? undefined : props.logo} fallback={
          <Show when={props.icon}>{(icon) => <Icon name={icon()} aria-hidden="true" />}</Show>
        }>{(logo) => <img src={logo()} alt="" onError={() => setBrokenLogo(true)} />}</Show>
      </span>
    }>{(tile) => <span class="list-row-custom-tile">{tile()}</span>}</Show></Show>
    <div class="list-row-name">
      <span class="list-row-name-text">{props.name}</span>
      {props.nameAside}
      <Show when={props.version}><span class="list-row-version">{props.version}</span></Show>
    </div>
    {props.metaFirst ? <>{meta()}{description()}</> : <>{description()}{meta()}</>}
    <Show when={props.under}><div class="list-row-under">{props.under}</div></Show>
    <Show when={props.actions}><div class="list-row-actions">{props.actions}</div></Show>
    <Show when={props.extra}><div class="list-row-extra">{props.extra}</div></Show>
  </li>;
}

/** The label above a group of rows: an optional server icon, a faint count and faint text on the right. */
export function ListGroupLabel(props: { icon?: IconName; count?: number; right?: JSX.Element; children: JSX.Element }) {
  return <h3 class="list-group-label">
    <Show when={props.icon}>{(icon) => <Icon name={icon()} aria-hidden="true" />}</Show>
    <span>{props.children}</span>
    <Show when={props.count !== undefined}><span class="settings-count">{props.count}</span></Show>
    <Show when={props.right}><span class="list-group-label-right">{props.right}</span></Show>
  </h3>;
}
