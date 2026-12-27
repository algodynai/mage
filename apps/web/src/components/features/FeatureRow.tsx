import { Show, createSignal, createUniqueId, type JSX } from "solid-js";
import { featureErrorText } from "../../api/features";
import { SettingRow } from "../settings";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Icon } from "../ui/Icon";
import { Switch } from "../ui/Switch";

/**
 * One feature: its name, what it does, its state line and its switch. The row saves the switch itself and
 * shows the progress and the failure. `onSetup` takes the first turn-on of a feature that has no settings yet.
 */
export function FeatureRow(props: {
  name: string;
  description: string;
  detail?: JSX.Element;
  checked: boolean;
  place: string;
  onSetup?: () => void;
  onEdit?: () => void;
  /** Asks before the switch turns off. */
  confirmOff?: { title: string; description: string };
  save(enabled: boolean): Promise<void>;
}) {
  const [saving, setSaving] = createSignal<boolean>();
  const [failure, setFailure] = createSignal("");
  const [confirming, setConfirming] = createSignal(false);
  const failureId = createUniqueId();
  const busy = () => saving() !== undefined;

  async function save(enabled: boolean) {
    setSaving(enabled);
    setFailure("");
    try {
      await props.save(enabled);
    } catch (error) {
      setFailure(`Couldn’t turn ${enabled ? "on" : "off"}: ${featureErrorText(error, props.place)}`);
    } finally {
      setSaving(undefined);
    }
  }

  /** The setup dialog is a new try, so the failure of the switch goes away. */
  function edit() {
    setFailure("");
    props.onEdit!();
  }
  function toggle(enabled: boolean) {
    if (enabled && props.onSetup) props.onSetup();
    else if (!enabled && props.confirmOff) setConfirming(true);
    else void save(enabled);
  }

  return <>
    <SettingRow top inline label={props.name} help={props.description} below={
      <Show when={failure()} fallback={<Show when={props.detail}><p class="features-detail">{props.detail}</p></Show>}>
        <p class="features-failure" id={failureId} role="alert"><Icon name="circle-alert" aria-hidden="true" />{failure()}</p>
      </Show>
    }>
      <Show when={busy()}><span class="features-busy" role="status">{saving() ? "Turning on…" : "Turning off…"}</span></Show>
      <Show when={props.onEdit && !busy()}>
        <Button size="sm" class="features-edit" aria-label={`Edit ${props.name}`} onClick={edit}>Edit</Button>
      </Show>
      <Switch label={props.name} checked={props.checked} busy={busy()} aria-describedby={failure() ? failureId : undefined} onChange={toggle} />
    </SettingRow>
    <Show when={confirming() && props.confirmOff}>{(ask) =>
      <ConfirmDialog sheet title={ask().title} description={ask().description} confirmLabel="Turn off"
        onCancel={() => setConfirming(false)} onConfirm={() => { setConfirming(false); void save(false); }} />
    }</Show>
  </>;
}
