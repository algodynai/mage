import { createSignal, createUniqueId, onCleanup, Show, type JSX } from "solid-js";
import { Button } from "./ui/Button";

const COPIED_MS = 1500;

const Check = () => <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3.2L13 4.8" /></svg>;
const CopyIcon = () => <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" /></svg>;
/** Copy button that reads "Copied" for a moment. `ref` lets a page move focus to it. */
export function CopyRedirectButton(props: { text: string; onCopied?: () => void; ref?: (element: HTMLButtonElement) => void }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    try { await navigator.clipboard.writeText(props.text); } catch { return; }
    setCopied(true);
    props.onCopied?.();
    clearTimeout(timer);
    timer = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <button type="button" class="mcp-oauth-copy" ref={props.ref} onClick={() => void copy()}>
      <Show when={copied()} fallback={<><CopyIcon /> Copy</>}><Check /> Copied</Show>
    </button>
  );
}

export type McpOAuthStepProps = {
  platformName: string;
  displayName: string;
  url: string;
  redirectUri: string;
  clientId: string;
  onClientId: (value: string) => void;
  secret: string;
  onSecret: (value: string) => void;
  /** Sign-in in progress: the fields and Change are off. */
  waiting: boolean;
  clientError: boolean;
  redirectError: boolean;
  /** Any other failure text, shown under the last field. */
  message?: string;
  onChange: () => void;
  clientRef?: (element: HTMLInputElement) => void;
  copyRef?: (element: HTMLButtonElement) => void;
};

/** The step for a server that has no dynamic client registration: the user supplies an OAuth app. */
export function McpOAuthStep(props: McpOAuthStepProps): JSX.Element {
  const id = createUniqueId();
  return (
    <>
      <div class="ext-settings-top">
        <div class="ext-settings-title">
          <h3 tabIndex={-1} ref={(element) => queueMicrotask(() => element.focus())}>{props.displayName} needs its own OAuth app</h3>
          <p>It doesn't let {props.platformName} register one by itself. Create one in {props.displayName} and paste its details here.</p>
        </div>
      </div>
      <div class="ext-add-url">
        <code title={props.url}>{props.url}</code>
        <Button size="sm" disabled={props.waiting} onClick={props.onChange}>Change</Button>
      </div>
      <ol class="ext-add-steps">
        <li>
          <p class="ext-add-step">In {props.displayName}, create an OAuth app and add this redirect URL to it.</p>
          <div class="ext-add-redirect">
            <div class="ext-copy-row">
              <input class="ext-config-input" readOnly value={props.redirectUri} aria-label="Redirect URL" aria-invalid={props.redirectError} />
              <CopyRedirectButton text={props.redirectUri} ref={props.copyRef} />
            </div>
            <Show when={props.redirectError}>
              <p class="ext-add-error" role="alert">{props.displayName} refused this redirect URL. Add it to the app's redirect URLs exactly as shown, then try again.</p>
            </Show>
          </div>
        </li>
        <li>
          <p class="ext-add-step">Paste the app's credentials.</p>
          <div class="ext-add-fields">
            <div class="ext-config-field">
              <label class="ext-config-label" for={`${id}-client`}>Client ID</label>
              <input id={`${id}-client`} class="ext-config-input" type="text" ref={props.clientRef} value={props.clientId} disabled={props.waiting}
                autocomplete="off" spellcheck={false} aria-invalid={props.clientError} onInput={(event) => props.onClientId(event.currentTarget.value)} />
              <Show when={props.clientError}>
                <p class="ext-add-error" role="alert">{props.displayName} doesn't recognise this client ID or secret. Copy both again from the app's settings.</p>
              </Show>
            </div>
            <div class="ext-config-field">
              <label class="ext-config-label" for={`${id}-secret`}>Client secret (optional)</label>
              <input id={`${id}-secret`} class="ext-config-input" type="password" value={props.secret} disabled={props.waiting} autocomplete="new-password" spellcheck={false}
                aria-describedby={`${id}-hint`} onInput={(event) => props.onSecret(event.currentTarget.value)} />
              <p id={`${id}-hint`} class="ext-config-hint">Leave it empty if {props.displayName} didn't give you one. It can't be read back after you save.</p>
              <Show when={props.message}>{(message) => <p role="alert" class="ext-add-error">{message()}</p>}</Show>
            </div>
          </div>
        </li>
      </ol>
    </>
  );
}
