import { createMemo } from "solid-js";
import type { ThinkLevel } from "@mage/shared/types";
import { modelKey, resolveModelChoice, type Model } from "../../desktop-setup/api";
import { ManagedModelPicker } from "../../desktop-setup/ManagedModelPicker";
import type { ModelChoice } from "../../api/agent-management";
import type { Agent } from "../../api/types";
import { SearchPicker } from "../SearchPicker";

/** The model fields the gateway's strict create and settings schemas accept: a full `Model` row has more. */
export function modelChoiceOf(model: Model): ModelChoice {
  return { provider: model.provider, model: model.model, source: model.source, runtime: model.runtime };
}

export function ModelField(props: {
  label?: string;
  invalid?: boolean;
  describedBy?: string;
  preferBelow?: boolean;
  models: Model[];
  value?: Omit<ModelChoice, "provider"> & { provider?: string };
  fallback?: boolean;
  fieldTrigger?: boolean;
  inlineSummary?: boolean;
  /** Tag the gateway's default row "Default", in the trigger and the list. */
  defaultModel?: Model;
  authMode?: Agent["authMode"];
  disabled?: boolean;
  loading?: boolean;
  loadError?: boolean;
  unavailableDetail?: string;
  nameIsLabel?: boolean;
  local?: boolean;
  onAccessChanged?: () => unknown;
  onChange: (choice: ModelChoice) => void;
}) {
  const index = createMemo(() => new Map(props.models.map((model) => [modelKey(model), model])));
  const selected = createMemo(() => props.value && resolveModelChoice(props.models, props.value, props.authMode));
  const unavailable = () => props.value && {
    ...props.value,
    credentialType: !props.fallback && props.authMode === "api_key" ? "api_key" as const : undefined,
  };
  return <ManagedModelPicker label={props.label} invalid={props.invalid} describedBy={props.describedBy} preferBelow={props.preferBelow} models={props.models} selected={selected()} unavailable={unavailable()} disabled={props.disabled === true}
    loading={props.loading} loadError={props.loadError} unavailableDetail={props.unavailableDetail} nameIsLabel={props.nameIsLabel} fallback={props.fallback} fieldTrigger={props.fieldTrigger} inlineSummary={props.inlineSummary}
    defaultKey={props.defaultModel && modelKey(props.defaultModel)} local={props.local} onAccessChanged={props.onAccessChanged}
    onSelect={(key) => { const model = index().get(key); if (model) props.onChange(modelChoiceOf(model)); }} />;
}

export const reasoningOptions: ReadonlyArray<readonly [ThinkLevel | "", string]> = [
  ["", "Default"], ["off", "Off"], ["minimal", "Minimal"], ["low", "Low"], ["medium", "Medium"],
  ["high", "High"], ["xhigh", "Extra high"], ["max", "Max"],
];

export function reasoningLabel(value: string) {
  return reasoningOptions.find(([key]) => key === value)?.[1] ?? value;
}

export function ReasoningField(props: { value: string | null; excludeMax?: boolean; disabled?: boolean; onChange: (value: ThinkLevel | null) => void }) {
  const value = () => props.value ?? "";
  const label = () => reasoningLabel(value());
  return <SearchPicker label="Reasoning" searchLabel="Search reasoning levels" placeholder="Default" disabled={props.disabled}
    selected={value()} selectionLabel={label()} summary={<span>{label()}</span>}
    groups={(query) => [{
      id: "reasoning",
      rows: reasoningOptions.filter(([key, label]) => (!props.excludeMax || key !== "max") && label.toLowerCase().includes(query.trim().toLowerCase()))
        .map(([key, label]) => ({ id: key || "default", value: key, content: label })),
    }]}
    onSelect={(key) => props.onChange(reasoningOptions.find(([value]) => value === key)?.[0] || null)} />;
}
