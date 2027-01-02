/* The model and thinking level of a project's Lead, for the New project form and an open project. */
import { createResource, Show } from "solid-js";
import type { LeadModel, ModelChoice, ThinkLevel } from "@mage/shared/types";
import type { GatewayName } from "../../api/gateway";
import { modelKey, resolveModelChoice } from "../../desktop-setup/api";
import { fetchLeadModels, Refused } from "../../api/new-project";
import { ModelField, ReasoningField, reasoningLabel } from "../agent-management/ModelField";
import "./LeadModelFields.css";

export function LeadModelFields(props: {
  gateway: GatewayName;
  /** The raw agent ID of the Lead, without `@gateway`. */
  lead: string;
  leadName: string;
  /** What is set for this project only. A missing part follows the Lead. */
  value: LeadModel;
  disabled?: boolean;
  onChange(value: LeadModel): void;
}) {
  // A string, so only another gateway or Lead reads again. The resource drops a late answer of an earlier one.
  const [answer, { refetch }] = createResource(() => JSON.stringify([props.gateway ?? null, props.lead]), async () => {
    try {
      return { list: await fetchLeadModels(props.gateway, props.lead) };
    } catch (reason) {
      return { absent: reason instanceof Refused && reason.status === 404 };
    }
  });
  const list = () => answer.loading ? undefined : answer()?.list;
  const failed = () => !answer.loading && !!answer() && !answer()!.list;
  /** An older gateway has no model route. */
  const absent = () => !answer.loading && answer()?.absent;
  const thinking = () => {
    const level = list()?.leadDefault.thinking;
    return level ? `Default (${reasoningLabel(level)})` : "Default";
  };
  const own = () => !!(props.value.model || props.value.thinking);
  /** A missing part is left out, so the project follows the Lead in it. */
  const change = (model: ModelChoice | undefined, thinking: ThinkLevel | undefined) =>
    props.onChange({ ...(model && { model }), ...(thinking && { thinking }) });
  function pickModel(choice: ModelChoice) {
    const now = list()!;
    const lead = resolveModelChoice(now.models, now.leadDefault.model) ?? now.leadDefault.model;
    // The model of the Lead is its default: the same model and "the default" are one thing.
    change(modelKey(choice) === modelKey(lead) ? undefined : choice, props.value.thinking);
  }
  return <Show when={!absent()}><div class="lead-model">
    <div class="lead-model-fields">
      <ModelField fieldTrigger inlineSummary preferBelow unavailableDetail="Unavailable" models={list()?.models ?? []}
        value={props.value.model ?? list()?.leadDefault.model} loading={answer.loading} loadError={failed()} disabled={props.disabled}
        onChange={pickModel} />
      <ReasoningField label="Thinking" firstLabel={thinking()} value={props.value.thinking ?? null}
        disabled={props.disabled || answer.loading} onChange={(level) => change(props.value.model, level ?? undefined)} />
    </div>
    <Show when={failed()}>
      <p class="lead-model-note" role="alert">
        <span>Couldn’t load models.</span>
        <button type="button" class="lead-model-default" onClick={() => void refetch()}>Try again</button>
      </p>
    </Show>
    <p class="lead-model-note">
      <Show when={own()} fallback={`${props.leadName}’s default.`}>
        <span>Only for this project.</span>
        <button type="button" class="lead-model-default" disabled={props.disabled} onClick={() => props.onChange({})}>
          Use {props.leadName}’s default
        </button>
      </Show>
    </p>
  </div></Show>;
}
