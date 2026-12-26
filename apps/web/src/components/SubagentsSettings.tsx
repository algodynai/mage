import { Icon } from "./ui/Icon";
import { For, Index, Show, createResource, createSignal, createUniqueId } from "solid-js";
import type { ManagementMode } from "../api/agent-management";
import type { GatewayName } from "../api/gateway";
import { fetchSubagentModels, removeSubagentProfile, saveBuiltinModels, saveHopLimit } from "../api/subagents-settings";
import { createCachedRead } from "../lib/cached-read";
import { subagentsQuery } from "../lib/page-reads";
import { resolveModelChoice } from "../desktop-setup/api";
import { ModelSourceIcon } from "../desktop-setup/ModelSourceIcon";
import { reasoningLabel } from "./agent-management/ModelField";
import { cliTargets, profileModel, profileReasoning, SubagentProfileDialog } from "./SubagentProfileDialog";
import { providerBrand } from "../desktop-setup/ModelPicker";
import { ActionMenu } from "./ui/ActionMenu";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Button } from "./ui/Button";
import { ListRow, ListRows, SettingRow, SettingsSection } from "./settings";
import { EmptyState } from "./ui/EmptyState";
import { Notice, WarningBox } from "./ui/Notice";
import { Skeleton } from "./ui/Skeleton";
import { Stepper } from "./ui/Stepper";
import { Switch } from "./ui/Switch";
import "./SubagentsSettings.css";

function hopHelp(hops: number) {
  return `How many times two agents can go back and forth in one conversation. A hop is one question and its reply, so ${hops === 1 ? "1 hop is" : `${hops} hops are`} up to ${hops * 2} turns between the same two agents. It doesn’t limit how many agents a conversation can reach.`;
}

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

  const [pendingHops, setPendingHops] = createSignal<number>();
  const [hopError, setHopError] = createSignal(false);
  let savingHops = false;

  /** One save runs at a time. A click during a save is kept, and the last value is saved next. */
  async function changeHops(hopLimit: number) {
    setPendingHops(hopLimit);
    setHopError(false);
    if (savingHops) return;
    savingHops = true;
    // The loop keeps its own saved value: a closed page no longer updates `loaded()`.
    let saved = loaded()?.hopLimit;
    try {
      for (let next = pendingHops(); next !== undefined && next !== saved; next = pendingHops()) {
        const value = next;
        await saveHopLimit(value, props.gateway);
        saved = value;
        settings.mutate((current) => current && { ...current, hopLimit: value });
      }
      void settings.refetch();
    } catch {
      setHopError(true);
    } finally {
      savingHops = false;
      setPendingHops(undefined);
    }
  }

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
    <Show when={loaded()?.hopLimit !== undefined}>
      <SettingsSection title="Agent Conversations" heading={heading()}>
        <SettingRow label="Agent-to-agent hops" help={hopHelp(pendingHops() ?? loaded()!.hopLimit!)}
          below={<Show when={hopError()}><p class="setting-row-error" role="alert">Couldn’t save. Try again.</p></Show>}>
          {(field) => <Stepper value={pendingHops() ?? loaded()!.hopLimit!} min={1} max={10} label="Agent-to-agent hops"
            decrementLabel="Fewer hops" incrementLabel="More hops" id={field.id} describedBy={field.describedBy} onChange={(value) => void changeHops(value)} />}
        </SettingRow>
      </SettingsSection>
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
