import { Show, createSignal, createUniqueId, untrack, type JSX } from "solid-js";
import { FeatureError, featureErrorText, setUpMultiUser, type Features, type FeatureWrite, type LangfuseField, type LangfuseSettings, type MultiUserFeature, type MultiUserSetup } from "../../api/features";
import { isDesktopWindow } from "../../lib/desktop-window";
import { withBase } from "../../lib/path";
import { Button } from "../ui/Button";
import { TextAreaField, TextField } from "../ui/Field";
import { Icon, type IconName } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { Switch } from "../ui/Switch";

type DialogProps = { place: string; save(body: FeatureWrite): Promise<void>; onClose(): void };
type FrameProps<S> = { place: string; save(body: { enabled?: boolean; settings: S }): Promise<void>; onClose(): void };

/**
 * The frame of a setup dialog. A first setup turns the feature on with its settings; an edit saves the
 * settings only. `read` returns the settings, or nothing when a field is wrong. A failed save keeps the
 * dialog and what the person typed; `refused` can take an error that belongs under a field.
 */
function SetupDialog<S extends object>(props: FrameProps<S> & {
  name: string;
  first: boolean;
  read(): S | undefined;
  refused?: (error: unknown) => boolean;
  initialFocus: () => HTMLElement | undefined;
  /** The form cannot be sent. */
  blocked?: boolean;
  class?: string;
  children: JSX.Element;
}) {
  const formId = createUniqueId();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  // The title does not change while the dialog saves.
  const first = untrack(() => props.first);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (saving() || props.blocked) return;
    setError("");
    const settings = props.read();
    if (!settings) return;
    setSaving(true);
    try {
      await props.save(first ? { enabled: true, settings } : { settings });
      props.onClose();
    } catch (failure) {
      if (!props.refused?.(failure)) setError(featureErrorText(failure, props.place));
      setSaving(false);
    }
  }

  return <Modal sheet closeButton class={`features-dialog ${props.class ?? ""}`} title={`${first ? "Set up" : "Edit"} ${props.name}`} error={error()}
    dismissible={!saving()} initialFocus={props.initialFocus} onClose={props.onClose}
    footer={<>
      <Button size="md" disabled={saving()} onClick={props.onClose}>Cancel</Button>
      <Button size="md" variant="primary" type="submit" form={formId} disabled={props.blocked} aria-disabled={saving() || undefined}>
        {saving() ? first ? "Turning on…" : "Saving…" : first ? "Turn on" : "Save"}
      </Button>
    </>}>
    <form id={formId} novalidate onSubmit={submit}>{props.children}</form>
  </Modal>;
}

export function OrchestratorDialog(props: DialogProps & { feature: Features["orchestrator"]; folderPlace?: string }) {
  const saved = untrack(() => props.feature);
  const [folders, setFolders] = createSignal(saved.settings.projects.join("\n"));
  const [concurrency, setConcurrency] = createSignal(String(saved.settings.concurrency || 3));
  const [folderError, setFolderError] = createSignal("");
  const [numberError, setNumberError] = createSignal("");
  let folderInput: HTMLTextAreaElement | undefined;
  let numberInput: HTMLInputElement | undefined;

  function read() {
    const projects = folders().split("\n").map((line) => line.trim()).filter(Boolean);
    const agents = Number(concurrency());
    const whole = Number.isInteger(agents) && agents >= 1;
    setFolderError(projects.length ? "" : "Add at least one folder.");
    setNumberError(whole ? "" : "The number must be a whole number of 1 or more.");
    if (!projects.length) folderInput?.focus();
    else if (!whole) numberInput?.focus();
    return projects.length && whole ? { projects, concurrency: agents } : undefined;
  }
  function refused(error: unknown) {
    if (!(error instanceof FeatureError) || error.code !== "invalid_projects") return false;
    setFolderError(featureErrorText(error, props.place));
    folderInput?.focus();
    return true;
  }

  return <SetupDialog name="Orchestrator" first={props.feature.state === "needs_setup"} place={props.place}
    read={read} refused={refused} save={props.save} onClose={props.onClose} initialFocus={() => folderInput}>
    <p>Point Mage at the projects agents should work on. Each folder needs a <code>WORKFLOW.md</code> that names its Linear or Plane project.</p>
    <TextAreaField variant="access" label="Project folders" ref={folderInput} rows={2} spellcheck={false} placeholder="~/projects/website"
      value={folders()} onInput={(event) => setFolders(event.currentTarget.value)} error={folderError()}
      help={props.folderPlace ? `One per line, on ${props.folderPlace}.` : "One per line."} />
    <TextField variant="access" label="Agents working at once" ref={numberInput} type="number" min="1"
      value={concurrency()} onInput={(event) => setConcurrency(event.currentTarget.value)} error={numberError()} help="Across all projects." />
  </SetupDialog>;
}

const dots = "••••••••••••";
const lockedHelp = "Set by the gateway’s environment.";

export function LangfuseDialog(props: DialogProps & { feature: Features["langfuse"] }) {
  const saved = untrack(() => props.feature.settings);
  // Read on each use: the read after a failed save can lock a field while the dialog is open.
  const current = () => props.feature.settings;
  const locked = (field: LangfuseField) => current().locked.includes(field);
  const [publicKey, setPublicKey] = createSignal(saved.publicKey ?? "");
  const [secretKey, setSecretKey] = createSignal("");
  const [baseUrl, setBaseUrl] = createSignal(saved.baseUrl);
  const [errors, setErrors] = createSignal<LangfuseSettings>({});
  const inputs: Partial<Record<LangfuseField, HTMLInputElement>> = {};

  /** The browser checks the empty fields, because the gateway keeps the old value of an empty field. */
  function read() {
    const fields: [LangfuseField, string, string | false][] = [
      ["publicKey", publicKey().trim(), "Enter the public key."],
      ["secretKey", secretKey().trim(), !current().secretKeySet && "Enter the secret key."],
      ["baseUrl", baseUrl().trim(), "Enter the server address."],
    ];
    const open = fields.filter(([field]) => !locked(field));
    const missing = open.filter(([, value, required]) => !value && required);
    setErrors(Object.fromEntries(missing.map(([field, , required]) => [field, required])));
    if (missing.length) {
      inputs[missing[0]![0]]?.focus();
      return undefined;
    }
    return Object.fromEntries(open.filter(([, value]) => value).map(([field, value]) => [field, value])) as LangfuseSettings;
  }

  return <SetupDialog name="Langfuse tracing" first={props.feature.state === "needs_setup"} place={props.place}
    read={read} save={props.save} onClose={props.onClose}
    initialFocus={() => [inputs.publicKey, inputs.secretKey, inputs.baseUrl].find((input) => input && !input.disabled)}>
    <p>Langfuse receives the messages, tool calls and replies of every agent on {props.place}.</p>
    <TextField variant="access" label="Public key" ref={(element) => inputs.publicKey = element} placeholder="pk-lf-…" autocomplete="off" spellcheck={false}
      value={locked("publicKey") ? current().publicKey ?? "" : publicKey()} onInput={(event) => setPublicKey(event.currentTarget.value)} disabled={locked("publicKey")}
      error={errors().publicKey} help={locked("publicKey") ? lockedHelp : undefined} />
    <TextField variant="access" label="Secret key" ref={(element) => inputs.secretKey = element} type="password" autocomplete="new-password"
      placeholder={current().secretKeySet ? dots : "sk-lf-…"} value={locked("secretKey") ? dots : secretKey()}
      onInput={(event) => setSecretKey(event.currentTarget.value)} disabled={locked("secretKey")} error={errors().secretKey}
      help={locked("secretKey") ? lockedHelp : current().secretKeySet ? "Leave it empty to keep the saved key."
        : "Both are in your Langfuse project, under Settings › API Keys."} />
    <TextField variant="access" label="Server" ref={(element) => inputs.baseUrl = element} spellcheck={false}
      value={locked("baseUrl") ? current().baseUrl : baseUrl()} onInput={(event) => setBaseUrl(event.currentTarget.value)} disabled={locked("baseUrl")}
      error={errors().baseUrl} help={locked("baseUrl") ? lockedHelp : "Change it if you host Langfuse yourself."} />
  </SetupDialog>;
}

const names = (list: string[]) => list.length < 2 ? list[0] : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

/**
 * Turns multi-user on for this gateway, then loads the sign-in page. The dialog stays in "Turning on…" until
 * that page is there, so the save never ends after a success.
 */
export function MultiUserDialog(props: { place: string; feature: Extract<MultiUserFeature, { state: "off" }>; onClose(): void }) {
  const feature = untrack(() => props.feature);
  const desktop = isDesktopWindow();
  const here = `${location.origin}${withBase("")}`;
  // The Mac app offers Google only when the gateway gives the address that Google returns to.
  const offersGoogle = !desktop || Boolean(feature.googleRedirectUrl);
  const firstAddress = feature.webAddress ?? here;
  const [address, setAddress] = createSignal(firstAddress);
  const [email, setEmail] = createSignal(true);
  const [google, setGoogle] = createSignal(false);
  const [clientId, setClientId] = createSignal("");
  const [clientSecret, setClientSecret] = createSignal("");
  const [domains, setDomains] = createSignal("");
  const [errors, setErrors] = createSignal<{ address?: string; clientId?: string; clientSecret?: string }>({});
  const [copied, setCopied] = createSignal(false);
  const waysId = createUniqueId();
  const noneId = createUniqueId();
  const inputs: { address?: HTMLInputElement; clientId?: HTMLInputElement; clientSecret?: HTMLInputElement } = {};
  let ways: HTMLDivElement | undefined;

  const none = () => !email() && !google();
  const webAddress = () => address().trim().replace(/\/+$/, "");
  const redirect = () => (desktop && feature.googleRedirectUrl) || `${URL.canParse(webAddress()) ? new URL(webAddress()).origin : webAddress()}/api/auth/callback/google`;

  function read(): MultiUserSetup | undefined {
    const missing = {
      address: !desktop && !webAddress() ? "Enter the address people open." : undefined,
      clientId: google() && !clientId().trim() ? "Enter the client ID." : undefined,
      clientSecret: google() && !clientSecret().trim() ? "Enter the client secret." : undefined,
    };
    setErrors(missing);
    const first = (["address", "clientId", "clientSecret"] as const).find((field) => missing[field]);
    if (first) return void inputs[first]?.focus();
    const allowedDomains = domains().split(/[\s,]+/).filter(Boolean);
    return {
      ...(desktop ? {} : { webAddress: address().trim() }),
      emailAndPassword: email(),
      ...(google() ? { google: { clientId: clientId().trim(), clientSecret: clientSecret().trim() } } : {}),
      ...(allowedDomains.length ? { allowedDomains } : {}),
    };
  }

  async function save({ settings }: { settings: MultiUserSetup }) {
    // The address that the gateway checked. The field can change while the request runs.
    let login = settings.webAddress ? `${settings.webAddress.replace(/\/+$/, "")}/login` : withBase("/login");
    try {
      await setUpMultiUser(settings);
    } catch (error) {
      // Multi-user is already on, so the sign-in page is the next step.
      const status = error instanceof FeatureError ? error.status : undefined;
      if (status !== 401 && status !== 409) throw error;
      login = withBase("/login");
    }
    location.assign(login);
    await new Promise<never>(() => {});
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(redirect());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The URL remains available to select when clipboard access is denied.
    }
  }

  const way = (label: string, checked: boolean, change: (next: boolean) => void) => <div class="features-way">
    <span>{label}</span>
    <Switch label={label} checked={checked} aria-describedby={none() ? noneId : undefined} onChange={change} />
  </div>;
  const change = (icon: IconName, text: string) => <li><Icon name={icon} aria-hidden="true" /><span>{text}</span></li>;

  return <SetupDialog name="multi-user" first class="features-dialog--multi" place={props.place} blocked={none()}
    read={read} save={save} onClose={props.onClose} initialFocus={() => inputs.address ?? ways?.querySelector("button") ?? undefined}>
    <p>Everyone who uses Mage on {props.place} has to sign in, including you.</p>
    <Show when={!desktop}>
      <TextField variant="access" label="Web address" type="url" spellcheck={false} ref={(element) => inputs.address = element}
        value={address()} onInput={(event) => setAddress(event.currentTarget.value)} error={errors().address}
        help={address() === here ? "Where people open Mage. It’s the address you’re using now." : "Where people open Mage."} />
    </Show>
    <div class="features-ways" role="group" aria-labelledby={waysId} ref={ways}>
      <span class="features-label" id={waysId}>Ways to sign in</span>
      {way("Email and password", email(), setEmail)}
      <Show when={offersGoogle}>{way("Google", google(), setGoogle)}</Show>
      <Show when={google()}>
        <div class="features-google">
          <TextField variant="access" label="Client ID" autocomplete="off" spellcheck={false} ref={(element) => inputs.clientId = element}
            value={clientId()} onInput={(event) => setClientId(event.currentTarget.value)} error={errors().clientId} />
          <TextField variant="access" label="Client secret" type="password" autocomplete="new-password" ref={(element) => inputs.clientSecret = element}
            value={clientSecret()} onInput={(event) => setClientSecret(event.currentTarget.value)} error={errors().clientSecret} />
        </div>
        <div class="features-redirect">
          <span class="features-label">Redirect URL</span>
          <div class="features-url">
            <code>{redirect()}</code>
            <Button size="sm" aria-label="Copy the redirect URL" onClick={() => void copy()}>{copied() ? "Copied" : "Copy"}</Button>
          </div>
          <p class="ui-field__help">Add it to your OAuth client in Google Cloud.</p>
        </div>
      </Show>
      <Show when={none()}><p class="features-none" id={noneId} role="alert">Turn on at least one.</p></Show>
    </div>
    <TextField variant="access" label={<>Allowed email domains <span class="features-optional">· optional</span></>} placeholder="example.com"
      spellcheck={false} value={domains()} onInput={(event) => setDomains(event.currentTarget.value)} help="Leave empty to let any address sign up." />
    <ul class="features-changes" aria-label="What changes">
      {change("shield", feature.hasSuperadmin ? "Sign in with your existing account."
        : "The first person to sign in becomes superadmin. Create your account as soon as the sign-in page opens.")}
      {change("message-square", "Your current chats don’t carry over to the new accounts.")}
      <Show when={desktop}>{change("laptop", "Only people using this computer can sign in. To share agents with a team, run Mage on a server.")}</Show>
      <Show when={feature.linkedGateways.length}>
        {change("unlink", `Linked gateways stop working here. ${feature.linkedGateways.length === 1
          ? `${feature.linkedGateways[0]}’s agents leave`
          : `The agents of ${names(feature.linkedGateways)} leave`} this app.`)}
      </Show>
      <Show when={feature.cliAgents}>{change("terminal", "Agents on a local CLI, like Claude Code, stop until a superadmin allows them.")}</Show>
    </ul>
  </SetupDialog>;
}
