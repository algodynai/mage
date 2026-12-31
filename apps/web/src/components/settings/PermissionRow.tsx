import { Show, createSignal, createUniqueId, type JSX } from "solid-js";
import { Icon } from "../ui/Icon";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SettingRow } from "./SettingsLayout";
import "./PermissionRow.css";

/** Who a permission covers. A level includes the ones before it: superadmins, then admins, then anyone. */
export type PermissionLevel = "off" | "superadmin" | "admin" | "anyone";

export const permissionRank: Record<PermissionLevel, number> = { off: 0, superadmin: 1, admin: 2, anyone: 3 };

const choices = [
  { value: "off", label: "Off" },
  { value: "superadmin", label: "Superadmins" },
  { value: "admin", label: "Admins" },
  { value: "anyone", label: "Anyone" },
] as const;

/** A question before a save: for the picks that `needed` names, and when the gateway refuses a save without it. */
export type PermissionConfirmation = {
  needed(level: PermissionLevel, current: PermissionLevel): boolean;
  isRequired(error: unknown, level: PermissionLevel): boolean;
  dialog(level: PermissionLevel, onConfirm: () => void, onCancel: () => void): JSX.Element;
};

/** One permission of a Settings page. A pick saves itself, and the line under the help says what the level means. */
export function PermissionRow(props: {
  title: string;
  description: string;
  value: PermissionLevel;
  levelLine(level: PermissionLevel): string;
  save(level: PermissionLevel, confirmed?: boolean): Promise<void>;
  disabled?: boolean;
  /** The setting is fixed in `mage.json`, under `configKey`. */
  locked?: boolean;
  configKey?: string;
  confirmation?: PermissionConfirmation;
}) {
  const id = createUniqueId();
  const [saving, setSaving] = createSignal<PermissionLevel>();
  const [confirming, setConfirming] = createSignal<PermissionLevel>();
  const [failed, setFailed] = createSignal(false);
  const selected = () => saving() ?? props.value;

  function pick(level: PermissionLevel) {
    if (saving() || confirming() || props.locked) return;
    setFailed(false);
    if (level === props.value) return;
    if (props.confirmation?.needed(level, props.value)) setConfirming(level);
    else void save(level);
  }

  async function save(level: PermissionLevel, confirmed?: boolean) {
    setSaving(level);
    try {
      await props.save(level, confirmed);
    } catch (error) {
      if (props.confirmation?.isRequired(error, level)) setConfirming(level);
      else setFailed(true);
    } finally {
      setSaving(undefined);
    }
  }

  return <>
    <SettingRow top
      label={<span id={`${id}-title`}>{props.title}</span>}
      help={<span id={`${id}-description`}>{props.description}</span>}
      below={<>
        <p class="permission-level" id={`${id}-level`} aria-live="polite">{props.levelLine(selected())}</p>
        <Show when={props.locked}>
          <p class="permission-lock" id={`${id}-lock`}>
            <Icon name="lock" aria-hidden="true" />
            <span>Set in <code>mage.json</code>. Remove <code>{props.configKey}</code> there to change it here.</span>
          </p>
        </Show>
        <Show when={failed()}>
          <p class="permission-error" role="alert"><Icon name="circle-alert" aria-hidden="true" />Couldn't save. Try again.</p>
        </Show>
      </>}>
      <SegmentedControl aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description ${id}-level${props.locked ? ` ${id}-lock` : ""}`}
        options={choices} value={selected()} onChange={pick} disabled={props.disabled} locked={props.locked} busy={saving()} />
    </SettingRow>
    <Show when={props.confirmation && confirming()} keyed>{(level) =>
      props.confirmation!.dialog(level, () => { setConfirming(undefined); void save(level, true); }, () => setConfirming(undefined))
    }</Show>
  </>;
}
