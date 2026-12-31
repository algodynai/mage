import { Show, createSignal, createUniqueId } from "solid-js";
import type { GatewayName } from "../api/gateway";
import { saveModelPick, type ModelPick } from "../api/subagents-settings";
import type { Model } from "../desktop-setup/api";
import { ModelField } from "./agent-management/ModelField";
import { Button } from "./ui/Button";

/** One fast or strong cell of the built-in models table. A change saves at once. */
export function SubagentModelPick(props: {
  provider: string;
  tier: "fast" | "strong";
  label: string;
  pick?: ModelPick;
  models: Model[];
  modelsLoading: boolean;
  modelsError: boolean;
  gateway?: GatewayName;
  onSaved: (pick: ModelPick | undefined) => void;
}) {
  // The pick that is on its way. It shows until the save ends.
  const [pending, setPending] = createSignal<{ pick?: ModelPick }>();
  const pick = () => pending() ? pending()!.pick : props.pick;
  const [failed, setFailed] = createSignal(false);
  const errorId = createUniqueId();

  async function save(next: ModelPick | undefined) {
    setPending({ pick: next });
    setFailed(false);
    try {
      await saveModelPick(props.provider, props.tier, next?.model ?? null, props.gateway);
      props.onSaved(next);
    } catch {
      setFailed(true);
    } finally {
      setPending(undefined);
    }
  }

  return <div class="subagents-pick">
    <ModelField label={props.label} nameIsLabel fieldTrigger models={props.models}
      value={pick() && { provider: props.provider, model: pick()!.model }} loading={props.modelsLoading} loadError={props.modelsError} unavailableDetail="Unavailable"
      disabled={pending() !== undefined} describedBy={failed() ? errorId : undefined}
      onChange={(choice) => void save({ model: choice.model, name: props.models.find((model) => model.model === choice.model)?.name ?? choice.model })} />
    <Show when={pick()}>
      <Button variant="ghost" size="sm" icon="x" aria-label={`Clear ${props.label.charAt(0).toLowerCase()}${props.label.slice(1)}`}
        disabled={pending() !== undefined} onClick={() => void save(undefined)} />
    </Show>
    <Show when={failed()}><span id={errorId} class="subagents-switch-error" role="alert">Couldn't save. Try again.</span></Show>
  </div>;
}
