import { A, useSearchParams } from "@solidjs/router";
import { Match, Show, Switch, createResource, createSignal } from "solid-js";
import type { GatewayLinkConsentView } from "@mage/shared";
import { AccessPage } from "../components/AccessPage";
import { Button } from "../components/ui/Button";
import { Icon, type IconName } from "../components/ui/Icon";
import { Notice, WarningBox } from "../components/ui/Notice";
import {
  GatewayLinkApiError,
  approveGatewayLink,
  denyGatewayLink,
  describeGatewayLinkError,
  fetchGatewayLinkConsent,
  openLocalCallback,
} from "../api/gateway-link";
import { capabilities, configuredPlatformName } from "../lib/capabilities";

const errorText = (cause: unknown): string =>
  cause instanceof GatewayLinkApiError ? cause.message : describeGatewayLinkError("request_failed");

type SettledStatus = Exclude<GatewayLinkConsentView["status"], "pending">;

const STATUS: Record<SettledStatus, { text: string; icon?: IconName; ok?: boolean }> = {
  approved: {
    icon: "check",
    ok: true,
    text: "You approved this link request. The gateway on your computer finishes the link.",
  },
  expired: {
    icon: "clock",
    text: "This link request has expired. Start again from your gateway.",
  },
  used: {
    icon: "clock",
    text: "This link request was already used. Start again from your gateway.",
  },
  denied: { text: "You refused this link request." },
};

function DeviceListLink() {
  return <A href="/settings/linked-devices">Manage linked devices</A>;
}

function SettledStatusLine(props: { status: SettledStatus }) {
  const entry = () => STATUS[props.status];
  return (
    <>
      <p
        class="ui-access__lead"
        role="status"
        classList={{
          "ui-access__lead--icon": Boolean(entry().icon),
          "ui-access__lead--ok": entry().ok === true,
        }}
      >
        <Show when={entry().icon}>{(icon) => <Icon name={icon()} aria-hidden="true" />}</Show>
        {entry().text}
      </p>
      <p class="ui-access__meta">
        <DeviceListLink />
      </p>
    </>
  );
}

/**
 * Consent page of the remote. A local gateway sends the browser here with `?request=<id>`. The page shows who asks and
 * what the key can do, and it never approves by itself. After an answer, the page opens the callback address that the
 * remote returns, which belongs to the local gateway on this computer.
 */
export function GatewayLink() {
  const [params] = useSearchParams();
  const requestId = () => (typeof params.request === "string" && params.request.length > 0 ? params.request : undefined);
  // A gateway with no multi-user sign-in, or an address with no request, reads nothing.
  const [consent] = createResource(
    () => (capabilities.multiUser ? requestId() : undefined),
    (id) => fetchGatewayLinkConsent(id),
  );
  const [busy, setBusy] = createSignal(false);
  const [answered, setAnswered] = createSignal<"approve" | "deny">();
  const [error, setError] = createSignal<string>();

  const answer = async (view: GatewayLinkConsentView, action: "approve" | "deny") => {
    setBusy(true);
    setError(undefined);
    try {
      const redirectUrl = await (action === "approve" ? approveGatewayLink : denyGatewayLink)(view.requestId, view.nonce);
      setAnswered(action);
      openLocalCallback(redirectUrl);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  };

  return (
    <AccessPage title="Link a device">
      <Switch>
        <Match when={!capabilities.multiUser}>
          <p class="ui-access__lead" role="alert">
            Device links need a gateway with sign-in for several users. This gateway has none.
          </p>
        </Match>
        <Match when={!requestId()}>
          <p class="ui-access__lead" role="alert">
            This page needs a link request. Start the link from the {configuredPlatformName()} app on your computer.
          </p>
        </Match>
        <Match when={consent.loading}>
          <p class="ui-access__lead ui-access__lead--icon" role="status">
            <span class="ui-access-spinner" aria-hidden="true" />
            Loading the link request…
          </p>
        </Match>
        <Match when={consent.error}>
          <Notice>{errorText(consent.error)}</Notice>
        </Match>
        <Match when={consent()}>
          {(view) => (
            <Show
              when={view().status === "pending"}
              fallback={<SettledStatusLine status={view().status as SettledStatus} />}
            >
              <p class="ui-access__lead">
                A device called <b>{view().deviceLabel}</b> asks to connect to{" "}
                <b>{window.location.origin}</b> as <b>{view().account.email ?? view().account.name}</b>.
              </p>
              <p class="ui-access__body">
                If you approve, the device gets the full access of your account on this gateway. It can use every
                agent that you can use. Approve only a request that you started yourself.
              </p>
              <Show when={view().replaces}>
                {(replaced) => (
                  <Notice tone="neutral" role="note">
                    This replaces your link for {replaced().deviceLabel}. The old key stops working.
                  </Notice>
                )}
              </Show>
              <Show when={view().sameDeviceLinks.length > 0}>
                <WarningBox icon="circle-alert" role="note">
                  You already have a link for {view().deviceLabel}. If you linked this device before and lost its key,
                  revoke that link in <A href="/settings/linked-devices">Linked devices</A> first. Then approve this
                  request.
                </WarningBox>
              </Show>
              <Show when={view().replaceConflict}>
                <Notice>{describeGatewayLinkError("replace_not_allowed")}</Notice>
              </Show>
              <Show
                when={!answered()}
                fallback={
                  <p class="ui-access__lead" role="status">
                    Returning to the gateway on your computer…
                  </p>
                }
              >
                <div class="ui-access__actions">
                  <Button
                    variant="primary"
                    size="lg"
                    disabled={busy() || view().replaceConflict}
                    onClick={() => void answer(view(), "approve")}
                  >
                    Approve
                  </Button>
                  <Button
                    variant="secondary"
                    size="lg"
                    disabled={busy()}
                    onClick={() => void answer(view(), "deny")}
                  >
                    Refuse
                  </Button>
                </div>
              </Show>
              <Show when={error()}>{(message) => <Notice>{message()}</Notice>}</Show>
              <p class="ui-access__meta">
                The request expires at{" "}
                {new Date(view().expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. ·{" "}
                <DeviceListLink />
              </p>
            </Show>
          )}
        </Match>
      </Switch>
    </AccessPage>
  );
}
