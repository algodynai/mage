import { type Accessor, createComputed, createEffect, createMemo, createResource, createSignal, on, onCleanup, Show } from "solid-js";
import { createDiscardPrompt } from "../components/agent-management/discard";
import { Icon } from "../components/ui/Icon";
import { Switch } from "../components/ui/Switch";
import { Tooltip } from "../components/ui/Tooltip";
import type { ExtensionsView } from "../components/chat/extensions-view";
import "./ExtensionSettings.css";
import {
  fetchAgentExtensions,
  patchAgentExtension,
  type ExtensionCatalogEntry,
} from "../api/extensions";
import { OAuthConnectCard } from "../components/OAuthConnectCard";
import type { CredentialScope } from "../components/CredentialScopeTabs";
import { ExtensionConfigForm, type ConnectSettingsActions } from "./ExtensionConfigForm";
import { Button } from "../components/ui/Button";
import { isSingleUser, type Requester } from "../lib/requester";
import { gatewayKey, type GatewayName } from "../api/gateway";

/** The settings of one extension on one agent, in the Extensions panel: its OAuth connection or schema-driven form. */
export function ExtensionDetails(props: {
  extensionId: string;
  requester: Accessor<Requester>;
  panel: {
    id: string;
    gateway: GatewayName;
    view: ExtensionsView;
    /** True when the list offers to add the extension. */
    notAdded: () => boolean;
    /** The switch of the list row, when it has one. */
    toggle: () => { checked: boolean; disabled?: string; busy?: boolean; error?: string; change: (next: boolean) => void } | undefined;
    /** Something was saved, so the list is stale. */
    onChanged: () => void;
    /** The name, for the "Add" setup. It ends with Done. */
    adding?: string;
    onDone?: () => void;
  };
}) {
  const params = {
    get agentId() { return props.panel.id; },
    get extensionId() { return props.extensionId; },
  };
  const gateway = () => props.panel.gateway;
  const requester = props.requester;

  // The identity of this page: the gateway and the agent. The catalog, the form drafts, and every
  // mutation belong to one identity. A new identity drops them all, so no old permission carries over.
  const targetKey = createMemo(() => gatewayKey(gateway(), params.agentId));
  // The form, its drafts, and its actions belong to one extension of one agent. The catalog stays agent-wide.
  const formKey = createMemo(() => JSON.stringify([targetKey(), params.extensionId]));
  const [extensions, { mutate, refetch }] = createResource(
    () => ({ agentId: params.agentId, gateway: gateway() }),
    async (current) => ({ key: gatewayKey(current.gateway, current.agentId), list: await fetchAgentExtensions(current.agentId, current.gateway) })
  );
  const [busy, setBusy] = createSignal(false);
  const [formBusy, setFormBusy] = createSignal(false);
  // The OAuth card's selected tab also selects which settings the form edits.
  const [pickedScope, setScope] = createSignal<CredentialScope>("personal");
  const singleUser = () => isSingleUser(requester());
  const scope = () => singleUser() ? "team" : pickedScope();
  let settingsActions: ConnectSettingsActions | undefined;
  const [toggleError, setToggleError] = createSignal<string | null>(null);
  // Each change of the form key starts a new generation. A late result checks both before it changes the page.
  let generation = 0;
  createComputed(() => {
    void formKey();
    setScope("personal");
    generation++;
    setBusy(false);
    setFormBusy(false);
    setToggleError(null);
  });
  onCleanup(() => { generation++; });
  // Only the catalog of the resolved target counts. A failed lookup leaves no catalog, so no mutation control.
  const loadedCatalog = createMemo<{ key: string; list: ExtensionCatalogEntry[] } | undefined>((previous) => {
    // `latest` keeps the form on screen during a second read. A failed one keeps it too, with its edits.
    const loaded = extensions.error ? previous : extensions.latest;
    return loaded && loaded.key === targetKey() ? loaded : undefined;
  });
  const catalog = () => loadedCatalog()?.list;
  const entry = createMemo(() => catalog()?.find((candidate) => candidate.id === params.extensionId));
  /** An extension with its own config route has no settings here. Its gateway must load it. */
  const bespokeBlocked = (ext: ExtensionCatalogEntry) =>
    ext.tier === "bespoke-route" && !!ext.configRoutePath && !requester().isExtensionEnabled(ext.id);

  /** A form of an older identity can finish after the page moved on. Its catalog is dropped. */
  const saved = (catalogKey: string, form: string, mine: number, list: ExtensionCatalogEntry[]) => {
    if (generation === mine && formKey() === form) { mutate({ key: catalogKey, list }); props.panel.onChanged(); }
  };

  /** Runs one mutation for the exact target that is shown now. Results of an older target change nothing. */
  const mutateExtension = async (ext: ExtensionCatalogEntry, patch: Parameters<typeof patchAgentExtension>[2], failure: string) => {
    const key = targetKey();
    const form = formKey();
    const current = { agentId: params.agentId, gateway: gateway() };
    if (entry()?.id !== ext.id || busy() || formBusy()) return;
    const mine = generation;
    const live = () => generation === mine && formKey() === form;
    setBusy(true);
    setToggleError(null);
    try {
      const list = await patchAgentExtension(current.agentId, ext.id, patch, current.gateway);
      if (live()) { mutate({ key, list }); props.panel.onChanged(); }
    } catch (cause) {
      if (live()) setToggleError(cause instanceof Error ? cause.message : failure);
    } finally {
      if (live()) setBusy(false);
    }
  };

  // Toggle the extension without resubmitting settings.
  const toggle = (ext: ExtensionCatalogEntry) => mutateExtension(ext, { enabled: !ext.enabled }, "Failed to update extension.");
  // Whoever connects turns the extension on for the agent. Signed-in users go
  // through their own scope, which any agent member may write (a team-scope
  // enable is admin-only); resending their overrides keeps them.
  const enableAfterConnect = (ext: ExtensionCatalogEntry) => {
    // The requester must belong to the gateway of this page. Another gateway's rights do not apply.
    const asked = requester();
    if (asked.gateway !== gateway()) return Promise.resolve();
    return mutateExtension(
      ext,
      asked.multiUser && asked.user
        ? { credentialScope: "personal", config: ext.personalConfigValues ?? {} }
        : { enabled: true },
      "Failed to enable extension."
    );
  };

  const [footer, setFooter] = createSignal<HTMLElement>();
  const discard = createDiscardPrompt(() => !!props.panel.view.dirty(), "Discard unsaved changes?");
  // The row switch writes through the list. Read the catalog again after that write.
  createEffect(on(() => props.panel.toggle()?.busy, (busy, was) => { if (was && !busy) void refetch(); }, { defer: true }));

  const toggleBlocked = (ext: ExtensionCatalogEntry) =>
    busy() || formBusy() ||
    (ext.managedAtRoot && !ext.teamOnly) ||
    ext.canConfigureTeam === false ||
    (!ext.enabled && ext.configurable === false);
  const toggleReason = (ext: ExtensionCatalogEntry) =>
    ext.managedAtRoot && !ext.teamOnly
      ? "Configured in agent.yaml — edit the file to change."
      : !singleUser() && ext.canConfigureTeam === false
      ? "Ask an agent manager"
      : !singleUser() && !ext.enabled && ext.configurable === false
      ? "The agent must be assigned to a team to enable this extension"
      : undefined;
  /** An extension with no account and no form turns on by itself. */
  const ownSwitch = (ext: ExtensionCatalogEntry) => !ext.oauth && (ext.tier !== "auto-form" || !!ext.teamOnly) && !bespokeBlocked(ext);
  const panelSwitch = (ext: ExtensionCatalogEntry) => props.panel.toggle() ?? (ownSwitch(ext)
    ? { checked: ext.enabled, disabled: toggleBlocked(ext) ? toggleReason(ext) ?? "" : undefined, busy: busy(), error: undefined, change: () => void toggle(ext) }
    : undefined);

  return (
    <>
      <div class="ext-settings">
      <div class="ext-settings-scroll">
        <Show when={props.panel.adding}>{(name) => <h3>Add {name()}</h3>}</Show>
        <Show when={extensions.loading && !catalog()}>
          <div class="ext-details-status">Loading extension…</div>
        </Show>
        <Show when={extensions.error}>
          <div class="ext-details-status ext-details-error">
            Failed to load extension.{" "}<Button size="sm" onClick={() => void refetch()}>Try again</Button>
          </div>
        </Show>
        <Show when={!extensions.loading && !extensions.error && !entry()}>
          <div class="ext-details-status ext-details-error">
            Extension not found.
          </div>
        </Show>

        <Show when={formKey()} keyed>
          {(form) => {
          // A new identity remounts everything below: form drafts, saved permissions, and the sign-in card.
          const mine = generation;
          const catalogKey = targetKey();
          // The registered actions belong to this form. They end with it.
          onCleanup(() => { settingsActions = undefined; });
          return (
          <Show when={entry()}>
          {(ext) => (
            <>
                <div class="ext-settings-top">
                  <span class="ext-settings-logo" aria-hidden="true">
                    <Show when={ext().iconDataUri} fallback={<Icon name="puzzle" />}>{(src) => <img src={src()} alt="" />}</Show>
                  </span>
                  <div class="ext-settings-title">
                    <h3 tabIndex={-1} ref={(element) => queueMicrotask(() => element.focus())}>{ext().displayName}</h3>
                    <p>{ext().description}</p>
                  </div>
                  <Show when={panelSwitch(ext())}>
                    <Tooltip label={panelSwitch(ext())?.disabled ?? ""} disabled={() => !panelSwitch(ext())?.disabled}>
                      <span tabIndex={panelSwitch(ext())?.disabled ? 0 : undefined} aria-label={panelSwitch(ext())?.disabled || undefined}>
                        <Switch aria-label={ext().displayName} checked={!!panelSwitch(ext())?.checked}
                          disabled={panelSwitch(ext())?.disabled !== undefined} busy={panelSwitch(ext())?.busy}
                          onChange={(next) => panelSwitch(ext())?.change(next)} />
                      </span>
                    </Tooltip>
                  </Show>
                </div>
                <Show when={panelSwitch(ext())?.error}>{(message) => <p class="ext-details-error" role="alert">{message()}</p>}</Show>

              <Show when={ext().oauth}>
                {(oauth) => (
                  <OAuthConnectCard
                    agentId={params.agentId}
                    gateway={gateway()}
                    requester={requester}
                    popup
                    panel={{
                      result: props.panel.view.takeResult,
                      guard: discard.request,
                      hasEdits: props.panel.view.dirty,
                      onChanged: () => { if (generation === mine && formKey() === form) { void refetch(); props.panel.onChanged(); } },
                    }}
                    onConnected={async () => {
                      if (generation === mine && formKey() === form && !busy()) await refetch();
                    }}
                    provider={oauth().provider}
                    scopes={oauth().scopes}
                    personalScopes={oauth().personalScopes}
                    scope={scope()}
                    onScopeChange={setScope}
                    hasUnsavedSettings={() => settingsActions?.hasUnsaved() ?? false}
                    saveSettings={async () => settingsActions?.save()}
                    label={ext().displayName}
                    onStatus={(connected) => {
                      // A connection in either scope turns the extension on.
                      if (generation !== mine || formKey() !== form) return;
                      if (connected && !ext().enabled && !busy() && !ext().managedAtRoot && ext().configurable !== false) void enableAfterConnect(ext());
                    }}
                  >
                    <Show when={ext().tier === "auto-form"}>
                      <ExtensionConfigForm
                        entry={ext()}
                        agentId={params.agentId}
                        gateway={gateway()}
                        scope={scope()}
                        singleUser={singleUser()}
                        onSaved={(list) => saved(catalogKey, form, mine, list)}
                        panel={{ footer, onDirtyChange: props.panel.view.setDirty, guard: discard.request, notAdded: props.panel.notAdded }}
                        registerConnectActions={(actions) => { settingsActions = actions; }}
                      />
                    </Show>
                  </OAuthConnectCard>
                )}
              </Show>

              <Show when={ext().tier === "auto-form" && !ext().oauth}>
                <ExtensionConfigForm
                  entry={ext()}
                  agentId={params.agentId}
                  gateway={gateway()}
                  singleUser={singleUser()}
                  disabled={ext().teamOnly && busy()}
                  onBusyChange={(value) => {
                    if (generation === mine && formKey() === form && ext().teamOnly) setFormBusy(value);
                  }}
                  onSaved={(list) => saved(catalogKey, form, mine, list)}
                  panel={{ footer, onDirtyChange: props.panel.view.setDirty, guard: discard.request, notAdded: props.panel.notAdded }}
                  registerConnectActions={(actions) => { settingsActions = actions; }}
                />
              </Show>

              <Show when={bespokeBlocked(ext())}>
                <Show
                  when={requester().unknown}
                  fallback={
                    <Show when={requester().ready}>
                      <p class="ext-details-error" role="status">
                        This extension is not available on {gateway() === undefined ? "this gateway" : "the gateway of this agent"}, so its page cannot open.
                      </p>
                    </Show>
                  }
                >
                  <p class="ext-details-error" role="alert">
                    Unable to read what the gateway of this agent offers.{" "}
                    <button type="button" class="ext-details-configure" onClick={() => requester().retry()}>Retry</button>
                  </p>
                </Show>
              </Show>
              <Show when={toggleError()}>{(message) =>
                <p class="ext-details-error" role="alert">{message()}</p>
              }</Show>
              <Show when={props.panel.onDone && ext().enabled && ext().configured && (!ext().oauth || ext().oauthConnected)}>
                <Button size="sm" variant="primary" classList={{ "ext-details-done": true }} onClick={() => discard.request(() => props.panel.onDone?.())}>Done</Button>
              </Show>
            </>
          )}
        </Show>
          );
          }}
        </Show>
      </div>
      <div class="ext-settings-footer" ref={setFooter} />
      </div>

      <discard.Dialog />
      <style>{EXTENSION_DETAILS_STYLES}</style>
    </>
  );
}

export const EXTENSION_DETAILS_STYLES = `
        .ext-details-status {
          padding: 12px 0;
          font-size: 14px;
          color: var(--ink-faint);
        }

        .ext-details-error {
          color: var(--danger);
        }

        .ext-details-configure {
          display: inline-block;
          padding: 10px 18px;
          border: none;
          border-radius: var(--r-md);
          background: var(--raised);
          color: var(--ink);
          font-size: 14px;
          font-weight: 500;
          cursor: pointer;
        }

        .ext-details-configure:hover {
          background: var(--line-control);
        }
      `;
