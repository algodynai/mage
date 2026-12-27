import { createSignal, createUniqueId, untrack, type JSX } from "solid-js";
import { FeatureError, featureErrorText, type Features, type FeatureWrite, type LangfuseField, type LangfuseSettings } from "../../api/features";
import { Button } from "../ui/Button";
import { TextAreaField, TextField } from "../ui/Field";
import { Modal } from "../ui/Modal";

type DialogProps = { place: string; save(body: FeatureWrite): Promise<void>; onClose(): void };

/**
 * The frame of a setup dialog. A first setup turns the feature on with its settings; an edit saves the
 * settings only. `read` returns the settings, or nothing when a field is wrong. A failed save keeps the
 * dialog and what the person typed; `refused` can take an error that belongs under a field.
 */
function SetupDialog<S extends object>(props: DialogProps & {
  name: string;
  first: boolean;
  read(): S | undefined;
  refused?: (error: unknown) => boolean;
  initialFocus: () => HTMLElement | undefined;
  children: JSX.Element;
}) {
  const formId = createUniqueId();
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  // The title does not change while the dialog saves.
  const first = untrack(() => props.first);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (saving()) return;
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

  return <Modal sheet closeButton class="features-dialog" title={`${first ? "Set up" : "Edit"} ${props.name}`} error={error()}
    dismissible={!saving()} initialFocus={props.initialFocus} onClose={props.onClose}
    footer={<>
      <Button size="md" disabled={saving()} onClick={props.onClose}>Cancel</Button>
      <Button size="md" variant="primary" type="submit" form={formId} aria-disabled={saving() || undefined}>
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
