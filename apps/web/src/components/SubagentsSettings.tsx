import { Icon } from "./ui/Icon";
import { For, Index, Show, createResource, createSignal, createUniqueId } from "solid-js";
import type { ManagementMode } from "../api/agent-management";
import type { GatewayName } from "../api/gateway";
import { fetchSubagentModels, removeSubagentProfile, saveBuiltinModels, type ModelPick } from "../api/subagents-settings";
import { createCachedRead } from "../lib/cached-read";
import { subagentsQuery } from "../lib/page-reads";
import { resolveModelChoice } from "../desktop-setup/api";
import { ModelSourceIcon, providerMark } from "../desktop-setup/ModelSourceIcon";
import { reasoningLabel } from "./agent-management/ModelField";
import { cliTargets, profileModel, profileReasoning, SubagentProfileDialog } from "./SubagentProfileDialog";
import { providerBrand } from "../desktop-setup/ModelPicker";
import { SubagentModelPick } from "./SubagentModelPick";
import { ActionMenu } from "./ui/ActionMenu";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Button } from "./ui/Button";
import { ListRow, ListRows, SettingsSection } from "./settings";
import { Notice, WarningBox } from "./ui/Notice";
import { Skeleton } from "./ui/Skeleton";
import { Switch } from "./ui/Switch";
import "./SubagentsSettings.css";

export function SubagentsSettings(props: { gateway?: GatewayName; place: string; embedded?: boolean; cliMode?: ManagementMode }) {
  const settings = createCachedRead(() => subagentsQuery(props.gateway));
  const loaded = settings.data;
  const [models, { refetch: refetchModels }] = createResource(
    () => loaded()?.available ? props.cliMode ?? "default" : false,
    () => fetchSubagentModels(props.gateway),
  );
  let addButton: HTMLButtonElement | undefined;
  const [removing, setRemoving] = createSignal<string>();
  const [removeError, setRemoveError] = createSignal("");
  const [editing, setEditing] = createSignal<string | null>();
  const profiles = () => loaded()?.profiles ?? [];
  const [switchPending, setSwitchPending] = createSignal<boolean>();
  const [switchError, setSwitchError] = createSignal(false);
  const builtinEnabled = () => switchPending() ?? loaded()?.builtinModels ?? true;
  const heading = () => props.embedded ? "h3" : "h2";
  const id = createUniqueId();

  async function toggleBuiltin() {
    if (switchPending() !== undefined) return;
    const enabled = !builtinEnabled();
    setSwitchPending(enabled);
    setSwitchError(false);
    try {
      await saveBuiltinModels(enabled, props.gateway);
      settings.mutate((current) => current && { ...current, builtinModels: enabled });
      // The change replaced a refresh that was still on its way, for example the one after a profile save.
      void settings.refetch();
    } catch {
      setSwitchError(true);
    } finally {
      setSwitchPending(undefined);
    }
  }

  const pickerModels = () => models.state === "pending" || models.error ? [] : models.latest ?? [];
  const builtinRow = (provider: string) => loaded()?.builtin.find((entry) => entry.provider === provider);

  function pickSaved(provider: string, tier: "fast" | "strong", pick: ModelPick | undefined) {
    settings.mutate((current) => current && { ...current,
      builtin: current.builtin.map((entry) => entry.provider === provider ? { ...entry, [tier]: pick } : entry) });
    void settings.refetch();
  }

  function profileSaved() {
    setEditing(undefined);
    void settings.refetch();
  }

  async function remove(name: string) {
    setRemoveError("");
    try {
      await removeSubagentProfile(name, props.gateway);
      settings.mutate((current) => current && { ...current, profiles: current.profiles.filter((profile) => profile.name !== name) });
      setRemoving(undefined);
      addButton?.focus();
      void settings.refetch();
    } catch {
      setRemoveError("Couldn't remove the profile. Try again.");
    }
  }

  return <div class="subagents-settings">
    <Show when={settings.loading() && !loaded() && !settings.error()}><Skeleton rows={3} label="Loading subagent settings" /></Show>
    <Show when={settings.error()}>
      <Notice onAction={() => void settings.refetch()} busy={settings.loading()}>Couldn’t load the subagent settings.</Notice>
    </Show>
    <Show when={loaded()?.available && loaded()}>{(data) => <>
      <SettingsSection title="Profiles" heading={heading()} help={props.embedded ? "Models you name and describe. Agents see them first." : "Models you name and describe, so agents know when to pick each one."}
        right={<Button size="sm" ref={addButton} icon="plus" onClick={() => setEditing(null)}>Add profile</Button>}>
        <Show when={profiles().length} fallback={<p class="subagents-empty">No profiles yet. Add one, like a careful reviewer on Codex.</p>}>
          <ListRows>
            <Index each={profiles()}>{(profile) => {
              const name = () => profile().name;
              const cli = () => profile().cli;
              const target = () => { const runner = cli(); return runner ? cliTargets[runner] : undefined; };
              // A profile stores no credential source, so a gateway model is marked by its provider alone.
              const mark = () => cli() ? target()?.icon : providerMark(profile().provider ?? "");
              const broken = () => { const runner = cli(); return runner && data().clis[runner] === "not-installed"; };
              const modelName = () => (models.state === "pending" || models.error ? undefined : resolveModelChoice(models.latest ?? [], profileModel(profile()))?.name)
                ?? profile().model;
              const provider = () => target()?.label ?? providerBrand(profile().provider ?? "");
              return <ListRow
                name={<button type="button" class="subagents-profile-name" onClick={() => setEditing(name())}>{name() || "Unnamed profile"}</button>}
                description={profile().description ? <span title={profile().description}>{profile().description}</span> : undefined}
                icon={mark() ? undefined : "key-round"}
                tile={mark() ? <span class="subagents-cli-tile" classList={{ "subagents-cli-tile--unavailable": !!broken() }}>
                  <ModelSourceIcon source={mark()!} />
                </span> : undefined}
                meta={<>
                  <Show when={cli()} fallback={<span>{modelName()}</span>}>
                    <Show when={profile().model} fallback={<span>CLI default</span>}>{(model) => <code>{model()}</code>}</Show>
                  </Show>
                  <span aria-hidden="true">·</span><span>{provider()}</span>
                  <Show when={profileReasoning(profile())}>{(level) => <><span aria-hidden="true">·</span><span>{reasoningLabel(level())} reasoning</span></>}</Show>
                </>}
                actions={<ActionMenu label={`Actions for ${name() || "unnamed profile"}`} class="settings-row-menu-trigger" separateDanger fitViewport
                  trigger={<Icon name="ellipsis" aria-hidden="true" />} items={[
                    { label: "Edit", icon: "pencil", onSelect: () => setEditing(name()) },
                    { label: "Remove", icon: "trash-2", danger: true, onSelect: () => { setRemoveError(""); setRemoving(name()); } },
                  ]} />}
                extra={broken() ? <p class="subagents-profile-problem">
                  <Icon name="triangle-alert" aria-hidden="true" />
                  <span>{target()?.label} isn’t installed on {props.place}. Runs with this profile fail.</span>
                </p> : undefined} />;
            }}</Index>
          </ListRows>
        </Show>
      </SettingsSection>
      <SettingsSection title="Built-in models" heading={heading()} help={
        builtinEnabled() ? data().editablePicks
          ? "Pick a fast and a strong model for each provider you have access to. Agents can also search all your models."
          : "A fast and a strong model for each provider you have a key for. Agents can also search all your models."
          : profiles().length ? "Off. Agents see only your profiles." : undefined
      } right={<>
        <Show when={switchError()}>
          <span id={`${id}-switch-error`} class="subagents-switch-error" role="alert">Couldn't save. Try again.</span>
        </Show>
        <Switch label="Built-in models" checked={builtinEnabled()} busy={switchPending() !== undefined}
          aria-describedby={switchError() ? `${id}-switch-error` : undefined} onChange={() => void toggleBuiltin()} />
      </>}>
        <Show when={!builtinEnabled() && !profiles().length}>
          <WarningBox>Agents have nothing to hand work to. Add a profile or turn built-in models on.</WarningBox>
        </Show>
        <Show when={data().builtin.length}>
          <table class="subagents-builtins" classList={{ "subagents-builtins--off": !builtinEnabled() }} aria-label="Built-in models">
            <thead><tr><th scope="col">Provider</th><th scope="col">Fast</th><th scope="col">Strong</th></tr></thead>
            {/* Keyed by provider: a reload of the settings keeps each picker, with its focus and pending save. */}
            <tbody><For each={data().builtin.map((entry) => entry.provider)}>{(provider) => <tr>
              <th scope="row">{providerBrand(provider)}</th>
              <For each={["fast", "strong"] as const}>{(tier) => <td>
                <Show when={data().editablePicks} fallback={builtinRow(provider)?.[tier]?.name}>
                  <SubagentModelPick provider={provider} tier={tier} label={`${tier === "fast" ? "Fast" : "Strong"} model for ${providerBrand(provider)}`}
                    pick={builtinRow(provider)?.[tier]} gateway={props.gateway}
                    models={pickerModels().filter((model) => model.provider === provider && !model.runtime)}
                    modelsLoading={models.loading} modelsError={!!models.error} onSaved={(pick) => pickSaved(provider, tier, pick)} />
                </Show>
              </td>}</For>
            </tr>}</For></tbody>
          </table>
        </Show>
      </SettingsSection>
      <p class="subagents-footer">Saved to <code>mage.json</code>. Changes apply to the next subagent run.</p>
      <Show when={removing() !== undefined}>
        <ConfirmDialog sheet title={`Remove ${removing() || "unnamed profile"}?`} description="Agents that call it get an error until you add it again."
          confirmLabel="Remove" danger error={removeError()} onCancel={() => setRemoving(undefined)} onConfirm={() => remove(removing()!)} />
      </Show>
      <Show when={editing() !== undefined}>
        <SubagentProfileDialog profile={profiles().find((profile) => profile.name === editing())} names={profiles().map((profile) => profile.name)} place={props.place}
          gateway={props.gateway} models={pickerModels()} modelsLoading={models.loading} modelsError={!!models.error}
          retryModels={() => void refetchModels()} onClose={() => setEditing(undefined)} onSaved={profileSaved} />
      </Show>
    </>}</Show>
  </div>;
}
