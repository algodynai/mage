import { Show, createUniqueId, type JSX } from "solid-js";
import { Icon, type IconName } from "../ui/Icon";
import "./settings.css";

/** A titled block of a Settings page: heading with an optional count and one control on the right, a help line, then its rows. */
export function SettingsSection(props: { title: string; count?: number; right?: JSX.Element; help?: JSX.Element; children?: JSX.Element }) {
  const id = createUniqueId();
  return <section class="settings-section" aria-labelledby={id}>
    <div class="settings-section-head">
      <h2><span id={id}>{props.title}</span><Show when={props.count !== undefined}><span class="settings-count">{props.count}</span></Show></h2>
      <Show when={props.right}><div class="settings-section-right">{props.right}</div></Show>
    </div>
    <Show when={props.help}><p class="settings-section-help">{props.help}</p></Show>
    {props.children}
  </section>;
}

/**
 * One setting: label and help on the left, its control on the right. On a phone the control drops under the label,
 * unless `inline` keeps it on the right (a switch). `nested` hangs the row off the one above.
 */
export function SettingRow(props: { label: JSX.Element; help?: JSX.Element; nested?: boolean; inline?: boolean; children?: JSX.Element }) {
  return <div class="setting-row" classList={{ "setting-row--nested": props.nested, "setting-row--inline": props.inline }}>
    <div class="setting-row-label">
      <strong>{props.label}</strong>
      <Show when={props.help}><p>{props.help}</p></Show>
    </div>
    <div class="setting-row-control">{props.children}</div>
  </div>;
}

/** The list that holds `ListRow`s. */
export function ListRows(props: { children: JSX.Element }) {
  return <ul class="list-rows">{props.children}</ul>;
}

/**
 * A row of a list: a tile (a logo, an icon, or your own `tile` such as a team tile), the name with an optional version,
 * a one-line description and meta line, actions on the right and an optional block under the text.
 */
export function ListRow(props: {
  name: JSX.Element;
  version?: string;
  description?: JSX.Element;
  meta?: JSX.Element;
  logo?: string;
  icon?: IconName;
  tile?: JSX.Element;
  actions?: JSX.Element;
  extra?: JSX.Element;
  dimmed?: boolean;
  /** Draw the meta line above the description (Local CLIs: the path, then what to know). */
  metaFirst?: boolean;
}) {
  const description = () => <Show when={props.description}><div class="list-row-description">{props.description}</div></Show>;
  const meta = () => <Show when={props.meta}><div class="list-row-meta">{props.meta}</div></Show>;
  return <li class="list-row" classList={{ "list-row--dimmed": props.dimmed }}>
    <Show when={props.tile} fallback={
      <span class="list-row-tile">
        <Show when={props.logo}>{(logo) => <img src={logo()} alt="" />}</Show>
        <Show when={props.icon}>{(icon) => <Icon name={icon()} aria-hidden="true" />}</Show>
      </span>
    }>{(tile) => <span class="list-row-custom-tile">{tile()}</span>}</Show>
    <div class="list-row-name">
      <span class="list-row-name-text">{props.name}</span>
      <Show when={props.version}><span class="list-row-version">{props.version}</span></Show>
    </div>
    {props.metaFirst ? <>{meta()}{description()}</> : <>{description()}{meta()}</>}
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
