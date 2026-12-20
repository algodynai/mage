import { Icon } from "./ui/Icon";
import { For, Index, Show, createResource, createSignal, createUniqueId } from "solid-js";
import type { ManagementMode } from "../api/agent-management";
import type { GatewayName } from "../api/gateway";
import { fetchSubagentModels, fetchSubagentsSettings, removeSubagentProfile, saveBuiltinModels, type SubagentsSettingsData } from "../api/subagents-settings";
import { resolveModelChoice } from "../desktop-setup/api";
import { ModelSourceIcon } from "../desktop-setup/ModelSourceIcon";
import { reasoningLabel } from "./agent-management/ModelField";
import { cliTargets, profileModel, profileReasoning, SubagentProfileDialog } from "./SubagentProfileDialog";
import { providerBrand } from "../desktop-setup/ModelPicker";
import { ActionMenu } from "./ui/ActionMenu";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Button } from "./ui/Button";
import { ListRow, ListRows, SettingsSection } from "./settings";
import { EmptyState } from "./ui/EmptyState";
import { Notice, WarningBox } from "./ui/Notice";
import { Skeleton } from "./ui/Skeleton";
import { Switch } from "./ui/Switch";
import "./SubagentsSettings.css";

export function SubagentsSettings(props: { gateway?: GatewayName; place: string; embedded?: boolean; cliMode?: ManagementMode }) {
  let switchRevision = 0;
  const [settings, { mutate, refetch }] = createResource<SubagentsSettingsData>(async (): Promise<SubagentsSettingsData> => {
    const revision = switchRevision;
    const data = await fetchSubagentsSettings(props.gateway);
    // A profile refresh may have started before the latest switch write committed.
    if (revision !== switchRevision && settings.latest) return { ...data, builtinModels: settings.latest.builtinModels };
    return data;
  });
  const loaded = () => settings.state === "pending" || settings.error ? undefined : settings.latest;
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
      switchRevision += 1;
      mutate((current) => current && { ...current, builtinModels: enabled });
    } catch {
      setSwitchError(true);
    } finally {
      setSwitchPending(undefined);
    }
  }

  function profileSaved() {
    setEditing(undefined);
    void refetch();
  }

  async function remove(name: string) {
    setRemoveError("");
    try {
      await removeSubagentProfile(name, props.gateway);
      setRemoving(undefined);
      addButton?.focus();
      void refetch();
    } catch {
      setRemoveError("Couldn't remove the profile. Try again.");
    }
  }

  return <div class="subagents-settings">
    <Show when={settings.state === "pending"}><Skeleton rows={3} label="Loading subagent settings" /></Show>
    <Show when={settings.error}>
      <Notice onAction={() => void refetch()} busy={settings.loading}>Couldn’t load the subagent settings.</Notice>
    </Show>
    <Show when={loaded()?.available === false}>
      <EmptyState icon="git-fork" title={`Subagents are off on ${props.place}`}>
        Turn them on under <code>extensions.subagents</code> in <code>mage.json</code>.
      </EmptyState>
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
              const broken = () => { const runner = cli(); return runner && data().clis[runner] === "not-installed"; };
              const modelName = () => (models.state === "pending" || models.error ? undefined : resolveModelChoice(models.latest ?? [], profileModel(profile()))?.name)
                ?? profile().model;
              const provider = () => target()?.label ?? providerBrand(profile().provider ?? "");
              return <ListRow
                name={<button type="button" class="subagents-profile-name" onClick={() => setEditing(name())}>{name() || "Unnamed profile"}</button>}
                description={profile().description ? <span title={profile().description}>{profile().description}</span> : undefined}
                icon={target() ? undefined : "key-round"}
                tile={target() ? <span class="subagents-cli-tile" classList={{ "subagents-cli-tile--unavailable": !!broken() }}>
                  <ModelSourceIcon source={target()!.icon} />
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
        builtinEnabled() ? "A fast and a strong model for each provider you have a key for. Agents can also search all your models."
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
            <tbody><For each={data().builtin}>{(entry) => <tr>
              <th scope="row">{providerBrand(entry.provider)}</th>
              <td>{entry.fast?.name}</td>
              <td>{entry.strong?.name}</td>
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
          gateway={props.gateway} models={models.state === "pending" || models.error ? [] : models.latest ?? []} modelsLoading={models.loading} modelsError={!!models.error}
          retryModels={() => void refetchModels()} onClose={() => setEditing(undefined)} onSaved={profileSaved} />
      </Show>
    </>}</Show>
  </div>;
}
