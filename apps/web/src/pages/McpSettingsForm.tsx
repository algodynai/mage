import { createEffect, createMemo, createResource, createSignal, createUniqueId, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { fetchMcpServerConfig, saveMcpServerConfig, saveMcpServerLabel, type McpServer } from "../api/mcp-servers";
import { CopyRedirectButton } from "../components/McpOAuthApp";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";

type Entry = Record<string, unknown>;

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

/** The text that replaced the dots: what a typed or pasted value adds to the mask. */
function inserted(mask: string, value: string): string {
  let start = 0;
  while (start < mask.length && value[start] === mask[start]) start++;
  let end = 0;
  while (end < mask.length - start && value[value.length - 1 - end] === mask[mask.length - 1 - end]) end++;
  return value.slice(start, value.length - end);
}

const pretty = (config: Entry) => JSON.stringify(config, null, 2);

/**
 * Everything that the settings of one MCP server can change: the JSON entry, the OAuth app and the
 * name. One Discard and Save pair in the panel footer serves all of them. The parent mounts one form
 * for each gateway, agent and server.
 */
export function McpSettingsForm(props: {
  agentId: string;
  gateway?: string;
  name: string;
  displayName: string;
  singleUser: boolean;
  manualLabel: McpServer["manualLabel"];
  /** A server without sign-in that belongs to this agent. */
  jsonEditor: boolean;
  /** The user can change the OAuth app of this server. */
  oauthApp: boolean;
  labels: boolean;
  footer: () => HTMLElement | undefined;
  onDirtyChange: (dirty: boolean) => void;
  /** Something was written. Resolves when the server is read again. */
  onSaved: () => Promise<void>;
}) {
  const bound = { agent: props.agentId, name: props.name, gateway: props.gateway };
  const id = createUniqueId();
  let disposed = false;
  onCleanup(() => { disposed = true; });

  const [view, { mutate, refetch }] = createResource(
    () => (props.jsonEditor || props.oauthApp ? bound : false),
    (key) => fetchMcpServerConfig(key.agent, key.name, key.gateway),
  );
  // A failed second read keeps the config, and with it the edits. `latest` of a first read that is
  // still pending would suspend the chat, so only a settled state reads it.
  const config = createMemo<Awaited<ReturnType<typeof fetchMcpServerConfig>> | undefined>((previous) =>
    (view.state === "ready" || view.state === "refreshing" ? view.latest : previous));

  const [jsonEdit, setJsonEdit] = createSignal<string>();
  const [clientEdit, setClientEdit] = createSignal<string>();
  const [secretEdit, setSecretEdit] = createSignal<string>();
  const [nameEdit, setNameEdit] = createSignal<string>();
  const [aboutEdit, setAboutEdit] = createSignal<string>();
  const [entryError, setEntryError] = createSignal<string>();
  const [labelError, setLabelError] = createSignal<string>();
  const [appOpen, setAppOpen] = createSignal(false);
  const [nameOpen, setNameOpen] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [saved, setSaved] = createSignal(false);

  const savedText = () => pretty(config()?.config ?? {});
  const text = () => jsonEdit() ?? savedText();
  const savedOAuth = () => {
    const oauth = config()?.config.oauth;
    return typeof oauth === "object" && oauth !== null && !Array.isArray(oauth) ? oauth as Entry : undefined;
  };
  const savedClientId = () => (typeof savedOAuth()?.clientId === "string" ? savedOAuth()!.clientId as string : "");
  const mask = () => (typeof savedOAuth()?.clientSecret === "string" ? savedOAuth()!.clientSecret as string : "");
  const clientId = () => clientEdit() ?? savedClientId();
  const showApp = () => !props.jsonEditor && props.oauthApp && config()?.type === "http" && config()?.editable !== false
    && savedClientId() !== "" && !!config()?.oauthRedirectUri;
  // What the server has: each new read, else what this form wrote last.
  const [savedLabel, setSavedLabel] = createSignal(props.manualLabel);
  createEffect(() => setSavedLabel(props.manualLabel));
  const savedName = () => savedLabel()?.displayName ?? "";
  const savedAbout = () => savedLabel()?.description ?? "";

  const jsonChanged = () => jsonEdit() !== undefined && jsonEdit() !== savedText();
  const clientChanged = () => clientEdit() !== undefined && clientId().trim() !== savedClientId();
  const appChanged = () => clientChanged() || (secretEdit() !== undefined && secretEdit() !== mask());
  const labelChanged = () => (nameEdit() !== undefined && nameEdit() !== savedName())
    || (aboutEdit() !== undefined && aboutEdit() !== savedAbout());
  const dirty = createMemo(() => jsonChanged() || appChanged() || labelChanged());
  createEffect(() => props.onDirtyChange(dirty()));
  onCleanup(() => props.onDirtyChange(false));
  // An old copy of the entry holds an old name, so the entry is read-only until a read succeeds (`view.error`).
  const canSave = () => dirty() && !saving() && !(appChanged() && clientId().trim() === "");
  const footerShown = () => (props.jsonEditor && config()?.editable === true) || (showApp() && appOpen()) || (props.labels && nameOpen()) || dirty();

  const edited = (set: () => void) => { set(); setSaved(false); };
  const clearEntry = () => { setJsonEdit(undefined); setClientEdit(undefined); setSecretEdit(undefined); setEntryError(undefined); };
  const clearLabel = () => { setNameEdit(undefined); setAboutEdit(undefined); setLabelError(undefined); };
  const discard = () => { clearEntry(); clearLabel(); setSaved(false); };

  /** The entry to write, or nothing when it did not change. Throws on JSON that cannot be sent. */
  const nextEntry = (): unknown => {
    if (jsonChanged()) {
      let parsed: unknown;
      try { parsed = JSON.parse(jsonEdit()!); }
      catch (cause) { throw new Error(`Invalid JSON: ${errorMessage(cause, "parse error")}`); }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Config must be a JSON object.");
      return parsed;
    }
    if (!appChanged()) return undefined;
    const oauth: Entry = { ...savedOAuth(), clientId: clientId().trim() };
    const secret = secretEdit();
    if (secret === "") delete oauth.clientSecret;
    else if (secret !== undefined) oauth.clientSecret = secret;
    return { ...config()!.config, oauth };
  };

  /** Reads the server and its config again. The entry also holds the name, so an old copy would undo a new one. */
  const reread = async () => {
    await Promise.allSettled([props.onSaved(), props.jsonEditor || props.oauthApp ? refetch() : undefined]);
  };

  // The entry goes first, then the label. Both write the same entry, so they never run together.
  const save = async (event: Event) => {
    event.preventDefault();
    if (!canSave()) return;
    setEntryError(undefined);
    setLabelError(undefined);
    setSaved(false);
    let entry: unknown;
    try { entry = nextEntry(); }
    catch (cause) { setEntryError((cause as Error).message); return; }
    const label = labelChanged()
      ? { displayName: nameEdit() ?? savedName(), description: aboutEdit() ?? savedAbout() } : undefined;
    setSaving(true);
    try {
      if (entry !== undefined) {
        try {
          const result = await saveMcpServerConfig(bound.agent, bound.name, entry, bound.gateway);
          if (disposed) return;
          mutate(result);
        } catch (cause) {
          if (disposed) return;
          setEntryError(errorMessage(cause, "Failed to save MCP server config."));
          if (!props.jsonEditor) setAppOpen(true);
          return;
        }
        await reread();
        if (disposed) return;
        clearEntry();
      }
      if (label) {
        try {
          await saveMcpServerLabel(bound.agent, bound.name, label, bound.gateway);
        } catch (cause) {
          if (disposed) return;
          setLabelError(errorMessage(cause, "Failed to save name and description."));
          setNameOpen(true);
          return;
        }
        if (disposed) return;
        setSavedLabel(label);
        await reread();
        if (disposed) return;
        clearLabel();
      }
      setSaved(true);
    } finally {
      if (!disposed) setSaving(false);
    }
  };

  const disclosure = (key: string, title: string, open: () => boolean, toggle: (next: boolean) => void) => (
    <button type="button" class="ext-disclosure-toggle" aria-expanded={open()} aria-controls={`${id}-${key}`} onClick={() => toggle(!open())}>
      {title}<Icon name="chevron-right" aria-hidden="true" />
    </button>
  );

  return (
    <form id={id} class="ext-config-form" noValidate onSubmit={(event) => void save(event)}>
      <Show when={view.error}>
        <p class="ext-details-error" role="alert">Failed to load config. <Button size="sm" onClick={() => void refetch()}>Try again</Button></p>
      </Show>
      <Show when={props.jsonEditor}>
        <Show when={view.loading && !config()}><p class="ext-settings-note" role="status">Loading config…</p></Show>
        <Show when={config()}>
          <div class="ext-config-field">
            <label class="ext-config-label" for={`${id}-json`}>Configuration</label>
            <textarea id={`${id}-json`} class="ext-config-input ext-config-json" spellcheck={false} aria-describedby={`${id}-json-hint`}
              readOnly={!config()!.editable || saving() || !!view.error} value={text()}
              onInput={(event) => edited(() => setJsonEdit(event.currentTarget.value === savedText() ? undefined : event.currentTarget.value))} />
            <Show when={entryError()}>{(message) => <p class="ext-details-error" role="alert">{message()}</p>}</Show>
            <p class="ext-config-hint" id={`${id}-json-hint`}>
              {config()!.type === "stdio"
                ? "Local servers are read-only here. Edit mcp.json to change them."
                : `${props.singleUser ? "" : "Applies to the whole team. "}Header values are masked. Leave a masked value unchanged to keep it.`}
            </p>
          </div>
        </Show>
      </Show>

      <Show when={showApp() || props.labels}>
        <div class="ext-disclosures">
          <Show when={showApp()}>
            <div class="ext-disclosure">
              {disclosure("app", "OAuth app", appOpen, setAppOpen)}
              <div id={`${id}-app`} class="ext-disclosure-body" hidden={!appOpen()}>
                <Show when={!props.singleUser}><p class="ext-settings-note">Changes apply to everyone on this agent.</p></Show>
                <div class="ext-config-field">
                  <label class="ext-config-label" for={`${id}-client`}>Client ID</label>
                  <input id={`${id}-client`} class="ext-config-input" type="text" autocomplete="off" spellcheck={false} readOnly={saving() || !!view.error}
                    value={clientId()} onInput={(event) => edited(() => setClientEdit(event.currentTarget.value))} />
                </div>
                <div class="ext-config-field">
                  <label class="ext-config-label" for={`${id}-secret`}>Client secret</label>
                  <input id={`${id}-secret`} class="ext-config-input" type="password" autocomplete="new-password" readOnly={saving() || !!view.error}
                    value={secretEdit() ?? mask()} onInput={(event) => {
                      // Dots plus typed text would be saved as the new secret, so the first text replaces all the dots.
                      const value = secretEdit() === undefined && mask() ? inserted(mask(), event.currentTarget.value) : event.currentTarget.value;
                      event.currentTarget.value = value;
                      edited(() => setSecretEdit(value === mask() ? undefined : value));
                    }} />
                </div>
                <div class="ext-config-field">
                  <label class="ext-config-label" for={`${id}-redirect`}>Redirect URL</label>
                  <div class="ext-copy-row">
                    <input id={`${id}-redirect`} class="ext-config-input" type="text" readOnly value={config()?.oauthRedirectUri ?? ""} />
                    <CopyRedirectButton text={config()?.oauthRedirectUri ?? ""} />
                  </div>
                </div>
                <Show when={clientChanged()}>
                  <p class="ext-settings-note" role="note">{props.singleUser
                    ? `A new client ID disconnects ${props.displayName} on this agent. Reconnect after saving.`
                    : `A new client ID signs everyone out of ${props.displayName} on this agent. Each person reconnects once.`}</p>
                </Show>
                <Show when={entryError()}>{(message) => <p class="ext-details-error" role="alert">{message()}</p>}</Show>
              </div>
            </div>
          </Show>
          <Show when={props.labels}>
            <div class="ext-disclosure">
              {disclosure("name", "Name and description", nameOpen, setNameOpen)}
              <div id={`${id}-name`} class="ext-disclosure-body" hidden={!nameOpen()}>
                <div class="ext-config-field">
                  <label class="ext-config-label" for={`${id}-label`}>Name</label>
                  <input id={`${id}-label`} class="ext-config-input" type="text" maxLength={100} readOnly={saving()} aria-describedby={`${id}-label-hint`}
                    value={nameEdit() ?? savedName()} onInput={(event) => edited(() => setNameEdit(event.currentTarget.value))} />
                  <p class="ext-config-hint" id={`${id}-label-hint`}>Shown instead of the server-reported name.</p>
                </div>
                <div class="ext-config-field">
                  <label class="ext-config-label" for={`${id}-about`}>Description</label>
                  <input id={`${id}-about`} class="ext-config-input" type="text" maxLength={500} readOnly={saving()} aria-describedby={`${id}-about-hint`}
                    value={aboutEdit() ?? savedAbout()} onInput={(event) => edited(() => setAboutEdit(event.currentTarget.value))} />
                  <p class="ext-config-hint" id={`${id}-about-hint`}>Shown instead of the server-reported description.</p>
                </div>
                <Show when={labelError()}>{(message) => <p class="ext-details-error" role="alert">{message()}</p>}</Show>
              </div>
            </div>
          </Show>
        </div>
      </Show>

      <Show when={footerShown() && props.footer()}>
        {(footer) => <Portal mount={footer()}>
          <span class="ext-settings-saved" role="status">{saved() && !dirty() ? "Saved" : ""}</span>
          <Button disabled={!dirty() || saving()} onClick={discard}>Discard</Button>
          <Button type="submit" form={id} variant="primary" disabled={!canSave()}>{saving() ? "Saving…" : "Save"}</Button>
        </Portal>}
      </Show>
    </form>
  );
}
