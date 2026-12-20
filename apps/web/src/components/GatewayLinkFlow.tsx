import { createUniqueId, Show } from "solid-js";
import type { LinkAttemptView } from "../api/relay-link";
import { attemptMessage, createGatewayLinkFlow, type LinkFlow } from "../lib/gateway-link-flow";
import { capabilities } from "../lib/capabilities";
import { Button } from "./ui/Button";
import { TextField } from "./ui/Field";
import { Icon } from "./ui/Icon";
import { Notice } from "./ui/Notice";
import "./GatewayLinkFlow.css";

/** The message and owner page link of a finished attempt. */
export function GatewayLinkResult(props: { view: LinkAttemptView }) {
  const linked = () => props.view.status === "linked";
  return <Notice role={linked() ? "status" : "alert"} tone={linked() ? "neutral" : "danger"}
    icon={linked() ? "circle-check" : "triangle-alert"}>
    {attemptMessage(props.view)}
    <Show when={props.view.ownerPageUrl}>
      {(url) => <> <a class="gateway-link-owner" href={url()} target="_blank" rel="noopener noreferrer">Open the linked devices page on the remote gateway</a></>}
    </Show>
  </Notice>;
}

/** The body of a link attempt: the form, or the waiting state once the gateway opened its sign-in page. */
export function GatewayLinkBody(props: {
  flow: LinkFlow;
  waiting: boolean;
  variant: "dialog" | "inline";
  onCancel: () => void;
  formId?: string;
  addressInput?: (input: HTMLInputElement) => void;
}) {
  const fallbackId = createUniqueId();
  const accentId = () => props.formId ?? fallbackId;
  const host = () => props.flow.host();
  return <>
    <Show when={props.waiting} fallback={
      <form id={accentId()} class="gateway-link-form" onSubmit={(event) => { event.preventDefault(); void props.flow.submit(); }}>
        <p class="gateway-link-lead">Mage opens the gateway’s sign-in page in your browser. Approve this computer there, and its agents show up here.</p>
        <div class="gateway-link-field">
          <TextField label="Gateway address" ref={props.addressInput} type="text" autocomplete="off" placeholder="https://mage.example.com"
            value={props.flow.remote()} onInput={(event) => props.flow.setRemote(event.currentTarget.value)} required />
        </div>
        <div class="gateway-link-field">
          <TextField label={<>Name <span class="gateway-link-optional">· optional</span></>} type="text" autocomplete="off"
            help="How it shows in the sidebar. Defaults to the address’s host name."
            value={props.flow.name()} onInput={(event) => props.flow.setName(event.currentTarget.value)} />
        </div>
        <Show when={props.variant === "inline"}>
          <div class="gateway-link-actions">
            <Button size="md" variant="primary" type="submit" disabled={props.flow.submitDisabled()}>Continue in browser</Button>
          </div>
        </Show>
      </form>
    }>
      <Show when={!props.flow.leaving()} fallback={<p role="status">Wait for the gateway to cancel the link.</p>}>
        <div class="gateway-link-waiting">
          <span class="gateway-link-waiting-tile"><Icon name="loader" aria-hidden="true" /></span>
          <div class="gateway-link-waiting-text">
            <b>{host() ? `Waiting for your approval on ${host()}` : "Waiting for your approval"}</b>
            <p>Sign in on the page that opened in your browser and approve this computer.</p>
            <Show when={props.flow.pending()?.consentUrl}>
              {(url) => <a href={url()} target="_blank" rel="noopener noreferrer">Open the sign-in page again<Icon name="external-link" aria-hidden="true" /></a>}
            </Show>
            <Show when={props.flow.paused()}>
              <div class="gateway-link-waiting-resume">
                <Button size="sm" disabled={props.flow.busy() || props.flow.leaving()} onClick={() => props.flow.resume()}>Resume status checks</Button>
              </div>
            </Show>
          </div>
        </div>
        <Show when={props.variant === "inline"}>
          <div class="gateway-link-actions">
            <Button size="md" disabled={props.flow.busy() || props.flow.leaving()} onClick={props.onCancel}>Cancel</Button>
          </div>
        </Show>
      </Show>
    </Show>
    <Show when={props.variant === "inline" && !props.waiting && props.flow.leaving()}>
      <p role="status">Wait for the gateway to cancel the link.</p>
    </Show>
  </>;
}

/** The wizard's inline "Connect to a Mage server" step: one shared flow, rendered in the wizard stage. */
export function GatewayLinkInline(props: {
  onLinked?: () => Promise<void>;
  registerLeave?: (leave: () => Promise<boolean>) => void;
}) {
  const flow = createGatewayLinkFlow({ persistPending: true, onLinked: props.onLinked, registerLeave: props.registerLeave });
  return <div class="gateway-link-inline">
    <Show when={capabilities.relayLink?.available === true}
      fallback={<p role="alert">Linking a new gateway needs this gateway to listen on 127.0.0.1 with linked gateways turned on. Saved links keep working.</p>}>
      <GatewayLinkBody flow={flow} waiting={flow.pending() !== undefined} variant="inline" onCancel={() => void flow.cancel()} />
      <Show when={flow.result()}>{(view) => <GatewayLinkResult view={view()} />}</Show>
      <Show when={flow.notice()}>{(text) => <Notice role="status" tone="neutral" icon="info">{text()}</Notice>}</Show>
      <Show when={flow.error()}>{(text) => <p role="alert">{text()}</p>}</Show>
      <Show when={flow.result()?.status === "linked" && flow.error()}>
        <Button size="sm" onClick={() => flow.retryLinked()}>Retry</Button>
      </Show>
    </Show>
  </div>;
}
