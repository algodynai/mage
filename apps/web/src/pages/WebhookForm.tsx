import { createSignal, For, Show } from "solid-js";
import type { WebhookCredentials, WebhookField, WebhookPatch } from "../api/webhooks";
import { Select } from "../components/ui/Select";
import { ScopeIcon } from "../components/CredentialScopeTabs";
import { MODES } from "../lib/schedule-actions";

type FieldErrors = Partial<Record<WebhookField, string>>;
type SecretAction = "keep" | "replace" | "remove";
export type SaveFailure = { field?: WebhookField; message: string };

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DEFAULT_MAX_PAYLOAD_KB = 1024;
const CHECK_LOCATIONS = [
  { value: "none", label: "None" },
  { value: "header", label: "Header" },
  { value: "payload", label: "Payload" },
];

export const focusOnOpen = (element: HTMLElement) => queueMicrotask(() => element.focus());

/** The Add / Edit dialog. Mount one per opening: it starts from `webhook`. */
export function WebhookForm(props: {
  webhook?: WebhookCredentials;
  agentName: string;
  rawId: string;
  multi: boolean;
  canUseMine: boolean;
  canManageTeam: boolean;
  langfuseEnabled: boolean;
  saving: boolean;
  onCancel: () => void;
  onSubmit: (patch: WebhookPatch, created: { name: string; prompt: string }) => Promise<SaveFailure | undefined>;
}) {
  const [formName, setFormName] = createSignal(props.webhook?.name ?? "");
  const [formPrompt, setFormPrompt] = createSignal(props.webhook?.prompt ?? "");
  const [formMode, setFormMode] = createSignal<WebhookCredentials["credentialMode"]>(
    props.webhook?.credentialMode ?? (props.canManageTeam ? "team" : "owner"),
  );
  const [formTrace, setFormTrace] = createSignal(props.webhook ? props.webhook.langfuseTracing === true : true);
  const [advancedOpen, setAdvancedOpen] = createSignal(false);
  const [secretText, setSecretText] = createSignal("");
  const [secretShown, setSecretShown] = createSignal(false);
  const [secretAction, setSecretAction] = createSignal<SecretAction>("keep");
  const [checkLocation, setCheckLocation] = createSignal<"none" | "header" | "payload">(props.webhook?.verification?.location ?? "none");
  const [checkField, setCheckField] = createSignal(props.webhook?.verification?.fieldName ?? "");
  const [sizeKb, setSizeKb] = createSignal(String(
    props.webhook?.maxPayloadSize ? props.webhook.maxPayloadSize / 1024 : DEFAULT_MAX_PAYLOAD_KB,
  ));
  const [fieldErrors, setFieldErrors] = createSignal<FieldErrors>({});
  const [formError, setFormError] = createSignal<string>();
  const hasSecret = () => props.webhook?.hasSigningSecret === true;

  const validate = (): FieldErrors => {
    const errors: FieldErrors = {};
    if (!props.webhook && !NAME_PATTERN.test(formName())) errors.name = "Use letters, digits, - and _ only. No “:”.";
    if (!formPrompt().trim()) errors.prompt = "Write a prompt.";
    const kb = Number(sizeKb());
    if (!(kb > 0)) errors.maxPayloadSize = "Enter a size above 0 KB.";
    if (checkLocation() !== "none" && !checkField().trim()) errors.verification = "Enter the field name.";
    return errors;
  };

  const submit = async () => {
    if (props.saving) return;
    const errors = validate();
    setFieldErrors(errors);
    setFormError(undefined);
    if (Object.keys(errors).length > 0) {
      if (errors.maxPayloadSize || errors.verification) setAdvancedOpen(true);
      return;
    }
    const existing = props.webhook;
    const patch: WebhookPatch = { prompt: formPrompt() };
    if (props.multi) patch.credentialMode = formMode();
    if (props.langfuseEnabled) patch.langfuseTracing = formTrace();
    const bytes = Math.round(Number(sizeKb()) * 1024);
    if (existing || bytes !== DEFAULT_MAX_PAYLOAD_KB * 1024) patch.maxPayloadSize = bytes;
    if (checkLocation() !== "none") patch.verification = { location: checkLocation() as "header" | "payload", fieldName: checkField().trim() };
    else if (existing?.verification) patch.verification = null;
    if (existing) {
      if ((!hasSecret() || secretAction() === "replace") && secretText()) patch.signingSecret = secretText();
      if (secretAction() === "remove") patch.signingSecret = "";
    } else if (secretText()) {
      patch.signingSecret = secretText();
    }
    const failure = await props.onSubmit(patch, { name: formName(), prompt: formPrompt() });
    if (!failure) return;
    const { field, message } = failure;
    if (field) {
      setFieldErrors({ [field]: message });
      if (field === "signingSecret" || field === "verification" || field === "maxPayloadSize") setAdvancedOpen(true);
    } else {
      setFormError(message);
    }
  };

  const modeHint = () =>
    formMode() === "owner"
      ? "Uses your personal connections first, then the team's. Only you can change it."
      : "Uses the team's connections. Only agent managers can change it.";

  return (
    <div class="schedule-dialog wh-dialog" role="dialog" aria-modal="true" aria-labelledby="wh-title">
      <h3 id="wh-title">{props.webhook ? `Edit “${props.webhook.name}”` : "Add webhook"}</h3>
      <p class="wh-sub">
        {props.webhook
          ? "Changes apply to the next call. The URL stays the same."
          : "You'll get its URL as soon as it's saved."}
      </p>
      <Show when={props.webhook?.pendingApproval && !props.webhook?.enabled}>
        <div class="wh-banner">
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3l8 14H2z" /><path d="M10 8.5v3.5M10 14.6v.1" /></svg>
          <div><b>Waiting for approval.</b> {props.agentName} created this in chat. Check the prompt, then turn it on from the list.</div>
        </div>
      </Show>
      <div class="wh-field">
        <label for="wh-name">Name</label>
        <input
          class="wh-input"
          id="wh-name"
          value={formName()}
          readonly={!!props.webhook}
          placeholder={props.webhook ? undefined : "github-push"}
          aria-invalid={fieldErrors().name ? "true" : undefined}
          aria-describedby="wh-name-note"
          spellcheck={false}
          autocomplete="off"
          ref={(el) => { if (!props.webhook) focusOnOpen(el); }}
          onInput={(event) => setFormName(event.currentTarget.value)}
        />
        <Show
          when={fieldErrors().name}
          fallback={
            <p class="wh-hint" id="wh-name-note">
              <Show
                when={props.webhook}
                fallback={
                  <>
                    Letters, digits, - and _. It becomes part of the URL:{" "}
                    <span class="wh-preview">…/hooks/{props.rawId}/<b>{formName() || "name"}</b>/…</span>
                  </>
                }
              >
                A webhook can’t be renamed.
              </Show>
            </p>
          }
        >
          {(message) => <p class="wh-err" id="wh-name-note" role="alert">{message()}</p>}
        </Show>
      </div>
      <div class="wh-field">
        <label for="wh-prompt">Prompt</label>
        <textarea
          class="wh-textarea"
          id="wh-prompt"
          ref={(el) => { if (props.webhook) focusOnOpen(el); }}
          placeholder={`What should ${props.agentName} do with each call? Use $WEBHOOK_PAYLOAD for the request body.`}
          aria-invalid={fieldErrors().prompt ? "true" : undefined}
          aria-describedby="wh-prompt-note"
          value={formPrompt()}
          onInput={(event) => setFormPrompt(event.currentTarget.value)}
        />
        <Show
          when={fieldErrors().prompt}
          fallback={
            <p class="wh-hint" id="wh-prompt-note">
              <code>$WEBHOOK_PAYLOAD</code> inserts the request body. You can also give a path to a <code>.md</code> or{" "}
              <code>.txt</code> file in {props.agentName}'s workspace.
            </p>
          }
        >
          {(message) => <p class="wh-err" id="wh-prompt-note" role="alert">{message()}</p>}
        </Show>
      </div>
      <Show when={props.multi}>
        <div class="wh-field">
          <span class="wh-label" id="wh-mode-label">Runs with</span>
          <div class="schedule-mode-switch" role="radiogroup" aria-labelledby="wh-mode-label" style={{ "align-self": "flex-start" }}>
            <For each={MODES}>
              {(option) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={formMode() === option.mode}
                  disabled={option.mode === "owner" ? !props.canUseMine : !props.canManageTeam}
                  onClick={() => setFormMode(option.mode)}
                >
                  <ScopeIcon scope={option.mode === "owner" ? "personal" : "team"} class="schedule-mode-icon" />
                  {option.label}
                </button>
              )}
            </For>
          </div>
          <Show
            when={fieldErrors().credentialMode}
            fallback={<p class="wh-hint">{modeHint()}</p>}
          >
            {(message) => <p class="wh-err" role="alert">{message()}</p>}
          </Show>
        </div>
      </Show>
      <Show when={props.langfuseEnabled}>
        <label class="wh-check">
          <input type="checkbox" checked={formTrace()} onChange={(event) => setFormTrace(event.currentTarget.checked)} />
          <span>Trace runs in Langfuse<small>Record each run for debugging.</small></span>
        </label>
      </Show>
      <div class="wh-adv">
        <button
          type="button"
          class="wh-adv-toggle"
          aria-expanded={advancedOpen()}
          onClick={() => setAdvancedOpen((current) => !current)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5L10.5 8 6 12.5" /></svg>
          Advanced{" "}
          <small>
            {(hasSecret() && secretAction() !== "remove") || secretText()
              ? "Signing secret set"
              : "Signing secret, setup check, size limit"}
          </small>
        </button>
        <Show when={advancedOpen()}>
          <div class="wh-adv-body">
            <div class="wh-field">
              <div class="wh-label-row">
                <label for="wh-secret">Signing secret</label>
                <span class="wh-opt">Optional</span>
              </div>
              <Show
                when={hasSecret() && secretAction() === "keep"}
                fallback={
                  <Show
                    when={secretAction() !== "remove"}
                    fallback={
                      <div class="wh-secret-set">
                        <span class="wh-dots">Will be removed when you save.</span>
                        <button type="button" class="wh-btn" onClick={() => setSecretAction("keep")}>Keep it</button>
                      </div>
                    }
                  >
                    <div class="wh-pw">
                      <input
                        class="wh-input"
                        id="wh-secret"
                        type={secretShown() ? "text" : "password"}
                        placeholder="Paste the secret from the sending service"
                        autocomplete="off"
                        aria-invalid={fieldErrors().signingSecret ? "true" : undefined}
                        value={secretText()}
                        onInput={(event) => setSecretText(event.currentTarget.value)}
                      />
                      <button
                        type="button"
                        aria-label={secretShown() ? "Hide secret" : "Show secret"}
                        aria-pressed={secretShown()}
                        onClick={() => setSecretShown((current) => !current)}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z" /><circle cx="10" cy="10" r="2.5" /></svg>
                      </button>
                    </div>
                  </Show>
                }
              >
                <div class="wh-secret-set">
                  <span class="wh-dots">
                    <span class="wh-ok">
                      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" /></svg>
                      Set
                    </span>
                  </span>
                  <button type="button" class="wh-btn" onClick={() => setSecretAction("replace")}>Replace</button>
                  <button type="button" class="wh-btn wh-btn-ghost" onClick={() => setSecretAction("remove")}>Remove</button>
                </div>
              </Show>
              <Show
                when={fieldErrors().signingSecret}
                fallback={
                  <p class="wh-hint">
                    {hasSecret()
                      ? "The secret can't be shown again. Replace it to change it."
                      : "Requires a valid GitHub, Notion or Zendesk signature. Stored on the gateway; it can't be shown again."}
                  </p>
                }
              >
                {(message) => <p class="wh-err" role="alert">{message()}</p>}
              </Show>
            </div>
            <div class="wh-field">
              <div class="wh-label-row">
                <span class="wh-label">Setup check</span>
                <span class="wh-opt">Optional</span>
              </div>
              <div class="wh-row2">
                <Select
                  aria-label="Where the check field is"
                  value={checkLocation()}
                  options={CHECK_LOCATIONS}
                  onChange={(value) => {
                    if (value === "none" || value === "header" || value === "payload") setCheckLocation(value);
                  }}
                />
                <input
                  class="wh-input"
                  aria-label="Field name"
                  placeholder="Field name, e.g. verification_token"
                  value={checkField()}
                  disabled={checkLocation() === "none"}
                  aria-invalid={fieldErrors().verification ? "true" : undefined}
                  onInput={(event) => setCheckField(event.currentTarget.value)}
                />
              </div>
              <Show
                when={fieldErrors().verification}
                fallback={
                  <p class="wh-hint">
                    Some services (Notion, Zendesk) send a setup request first. A request with this field gets the setup answer and doesn't start a run.
                  </p>
                }
              >
                {(message) => <p class="wh-err" role="alert">{message()}</p>}
              </Show>
            </div>
            <div class="wh-field" style={{ "margin-bottom": "6px" }}>
              <label for="wh-size">Max payload size</label>
              <div class="wh-suffix" style={{ "max-width": "180px" }}>
                <input
                  class="wh-input"
                  id="wh-size"
                  type="number"
                  min="1"
                  step="any"
                  value={sizeKb()}
                  aria-invalid={fieldErrors().maxPayloadSize ? "true" : undefined}
                  onInput={(event) => setSizeKb(event.currentTarget.value)}
                />
                <span>KB</span>
              </div>
              <Show
                when={fieldErrors().maxPayloadSize}
                fallback={<p class="wh-hint">Larger requests are refused. Default 1024 KB.</p>}
              >
                {(message) => <p class="wh-err" role="alert">{message()}</p>}
              </Show>
            </div>
          </div>
        </Show>
      </div>
      <Show when={formError()}>
        {(message) => <p class="wh-err" role="alert">{message()}</p>}
      </Show>
      <div class="wh-dialog-actions">
        <button type="button" class="wh-btn" disabled={props.saving} onClick={props.onCancel}>Cancel</button>
        <button type="button" class="wh-btn wh-btn-primary" disabled={props.saving} onClick={() => void submit()}>
          {props.webhook ? "Save" : "Add webhook"}
        </button>
      </div>
    </div>
  );
}
