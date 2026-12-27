import { createComputed, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, Show, untrack } from "solid-js";
import { normalizeMcpServerUrl } from "@mage/shared/mcp-url";
import { fetchMcpStatus, type McpServerStatus } from "../api/connections";
import { gatewayKey, type GatewayName } from "../api/gateway";
import { OAuthClientRequiredError, fetchMcpOAuthStatus, type McpOAuthStatus } from "../api/mcp-oauth-client";
import { addMcpServer, mcpDisplayName, type McpScope, type McpServerList } from "../api/mcp-servers";
import { createOAuthPopupFlow, type OAuthVerdict } from "../lib/oauth-popup-flow";
import { readOAuthResult } from "../lib/oauth-return";
import { McpOAuthStep } from "./McpOAuthApp";
import { Button } from "./ui/Button";
import { WarningBox } from "./ui/Notice";
import { SegmentedControl } from "./ui/SegmentedControl";
import { configuredPlatformName } from "../lib/capabilities";
import { ToastNotification, type ToastVariant } from "./ui/Toast";
import { reportToastBottom } from "../lib/toast";
import "../pages/ExtensionSettings.css";
import "./AddCustomExtension.css";

const DUPLICATE_MCP_MESSAGE = "This MCP server has already been added.";
/** MCP extensions before 0.3.0 answer with this text and cannot ask for an OAuth app. Released versions do not change. */
const OUTDATED_MCP_PREFIX = "OAuth server does not support dynamic client registration";

/**
 * Adds an MCP server to an agent. It is the add view of the Extensions panel while `open`. It stays mounted
 * when the list shows, so that a sign-in of an added server can finish there.
 */
export function AddCustomExtension(props: {
  agentId: string | undefined;
  agentName: string;
  gateway: GatewayName;
  singleUser: boolean;
  user?: { id: string };
  list?: McpServerList;
  open: boolean;
  /** The list is on screen: a waiting or failed sign-in shows under it. */
  listShown: boolean;
  onClose: () => void;
  /** Opens the catalog of this gateway. Absent when this person cannot open it. */
  onOpenCatalog?: () => void;
  /** Typed values that a close of the view drops. */
  onDirtyChange: (dirty: boolean) => void;
  reload: () => Promise<boolean>;
  onConnected?: (name: string) => void;
  popup?: boolean;
}) {
  const urlId = createUniqueId();
  const urlErrorId = createUniqueId();
  const addOpen = () => props.open;
  const closeView = () => props.onClose();
  const [mcpUrl, setMcpUrl] = createSignal("");
  const [pickedScope, setMcpScope] = createSignal<McpScope>();
  const mcpScope = (): McpScope => !props.user || (props.popup && props.singleUser) ? "team" : pickedScope() ?? "personal";
  const [mcpError, setMcpError] = createSignal<string>();
  const mcpOutdated = () => mcpError()?.startsWith(OUTDATED_MCP_PREFIX) ?? false;
  const gatewayLabel = () => props.gateway ?? "this gateway";
  const oauthResult = props.popup ? undefined : readOAuthResult();
  const [mcpAddedToast, setMcpAddedToast] = createSignal<{ message: string; variant: ToastVariant } | undefined>(oauthResult
    ? { message: oauthResult.status === "connected" ? "Connected" : oauthResult.error ?? "Connection failed.", variant: oauthResult.status === "connected" ? "success" : "error" }
    : undefined);
  const [mcpBusy, setMcpBusy] = createSignal(false);
  // After an uncertain add error the list read failed too. Another add stays off until a read works.
  const [mcpListUnknown, setMcpListUnknown] = createSignal(false);
  // A list read after a Cancel or an error also keeps the view busy, but it is no add and no sign-in.
  const [listReading, setListReading] = createSignal(false);
  // The identity of the add view: gateway and runnable agent. Each change starts a new generation, so a late
  // answer of an older add changes no dialog, toast, or list, and refreshes no other target.
  const addIdentity = createMemo(() => {
    const id = props.agentId;
    return id === undefined ? undefined : gatewayKey(props.gateway, id);
  });
  let addGeneration = 0;
  createComputed(() => {
    void addIdentity();
    addGeneration++;
    setMcpBusy(false);
    setMcpListUnknown(false);
    setListReading(false);
    setMcpScope(undefined);
    setMcpError(undefined);
    // Untracked: the close reads the open view, and only a new target resets.
    untrack(closeView);
    setMcpUrl("");
  });

  const addFlow = createOAuthPopupFlow();
  // A new agent or gateway ends the sign-in of the old one.
  createEffect(() => {
    void addIdentity();
    addFlow.cancel();
  });
  const addFlowBusy = () => addFlow.state().phase === "preparing" || addFlow.state().phase === "waiting";
  const addFlowFailure = () => {
    const current = addFlow.state();
    // A failed add already shows its own error in the view, and so does the OAuth app step.
    return current.phase === "failed" && current.reason !== "start_failed" && !oauthStep() ? current.message : undefined;
  };

  // A server without dynamic client registration: the view asks for the OAuth app of the user.
  type OAuthStepState = { displayName: string; iconUrl?: string; url: string; redirectUri: string };
  const [oauthStep, setOauthStep] = createSignal<OAuthStepState>();
  const [oauthClientId, setOauthClientId] = createSignal("");
  const [oauthSecret, setOauthSecret] = createSignal("");
  let oauthAppUrl: string | undefined;
  let urlInput: HTMLInputElement | undefined;
  let clientInput: HTMLInputElement | undefined;
  let copyButton: HTMLButtonElement | undefined;
  // The typed values live only while the view is open.
  createComputed(() => {
    if (addOpen()) return;
    setMcpUrl("");
    setOauthStep(undefined);
    setOauthClientId("");
    setOauthSecret("");
    oauthAppUrl = undefined;
  });
  const oauthFailure = () => {
    const current = addFlow.state();
    return current.phase === "failed" ? current : undefined;
  };
  const oauthFieldError = (kind: "client" | "redirect") => {
    const failure = oauthFailure();
    return failure?.reason === "attempt_failed" && failure.detail === kind;
  };
  const oauthMessage = () => {
    const failure = oauthFailure();
    if (!failure) return undefined;
    if (failure.reason !== "attempt_failed") return failure.message;
    return failure.detail === "client" || failure.detail === "redirect" ? undefined : "Sign-in failed. Check the client ID, secret and redirect URL, then try again.";
  };
  // The focused control goes away when a sign-in ends, so the focus moves to the field to change.
  createEffect(() => {
    const failure = oauthFailure();
    if (!failure) return;
    queueMicrotask(() => (failure.detail === "redirect" ? copyButton : clientInput)?.focus());
  });

  // One add attempt has its own record. It ends on Cancel, on replacement by a newer attempt, on a new target,
  // and when the page closes. Every effect of the attempt checks the record first. A cancelled fetch or popup
  // does not prove that the server stopped, so a cancelled submitted add needs a list read before another add.
  // `refused`: the server needs its own OAuth app, so nothing was added.
  type AddAttempt = { gen: number; key: string; submitted: boolean; state: "pending" | "added" | "failed" | "refused"; step?: OAuthStepState };
  let activeAttempt: AddAttempt | undefined;
  const attemptLive = (attempt: AddAttempt) => activeAttempt === attempt && attempt.gen === addGeneration && addIdentity() === attempt.key;
  const targetLive = (attempt: AddAttempt) => attempt.gen === addGeneration && addIdentity() === attempt.key;
  // The busy state belongs to the newest attempt. An older attempt never frees it.
  const release = (attempt: AddAttempt) => { if (targetLive(attempt) && (activeAttempt === attempt || activeAttempt === undefined)) setMcpBusy(false); };

  // Reads the list of the exact target again and keeps another add off while the state is unknown.
  const settleList = async (live: () => boolean) => {
    if (!live()) return;
    const read = await props.reload().catch(() => false);
    if (live()) setMcpListUnknown(!read);
  };
  /** The read that the view waits for. */
  const readList = async (live: () => boolean) => {
    setListReading(true);
    await settleList(live);
    if (live()) setListReading(false);
  };
  const retryListRead = async () => {
    const mine = addGeneration;
    const key = addIdentity();
    setMcpBusy(true);
    const live = () => addGeneration === mine && addIdentity() === key;
    await readList(live);
    if (live()) setMcpBusy(false);
  };

  /** Ends the active attempt. A submitted add that has no answer yet is uncertain, so the list of its target is read first. */
  const endAttempt = (recover: boolean) => {
    const attempt = activeAttempt;
    if (!attempt) return;
    activeAttempt = undefined;
    addFlow.cancel();
    if (!targetLive(attempt)) return;
    if (attempt.state !== "pending") return;
    if (recover && attempt.submitted) {
      void readList(() => targetLive(attempt)).then(() => { if (targetLive(attempt) && activeAttempt === undefined) setMcpBusy(false); });
    } else if (!attempt.submitted) {
      setMcpBusy(false);
    }
  };
  const cancelAdd = () => endAttempt(true);
  /** The answer of an ended attempt changes no view. The add may still have changed the server, so the list of its target is read again. */
  const lateAnswer = (attempt: AddAttempt) => {
    if (targetLive(attempt)) void settleList(() => targetLive(attempt));
  };
  // A closed panel ends the attempt but keeps the target, so a late answer still reads the list.
  onCleanup(() => { activeAttempt = undefined; });
  createEffect(on(addOpen, (open, was) => {
    if (open) setMcpError(undefined);
    // Back does what Cancel does. A server that is already added keeps its sign-in.
    else if (was && activeAttempt?.state === "pending") endAttempt(true);
    // A new view starts with no error from an earlier try.
    if ((open || was) && addFlow.state().phase === "failed") addFlow.cancel();
  }));
  createEffect(() => {
    if (!addOpen()) return;
    props.onDirtyChange((!mcpBusy() || listReading()) && [mcpUrl(), oauthClientId(), oauthSecret()].some((value) => value !== ""));
  });

  /**
   * The click opens the popup first. The add result can already hold the
   * authorization URL, and the page opens it directly: no second grant starts.
   */
  const addWithPopup = (attempt: AddAttempt, targetId: string, host: GatewayName, href: string, run: { onAdded: (result: Awaited<ReturnType<typeof addMcpServer>>) => void; onFailed: (cause: unknown) => void; done: () => Promise<void> }) => {
    const scope = mcpScope();
    let addedName: string | undefined;
    let firstRead = true;
    const stateOf = (statuses: McpServerStatus[]) => statuses.find((item) => item.name === addedName)?.state;
    void addFlow.begin<McpServerStatus[]>({
      // The server does not exist before the add, so the first snapshot is empty and needs no request.
      read: async (signal) => {
        if (firstRead) { firstRead = false; return []; }
        return fetchMcpStatus(targetId, scope, host, signal);
      },
      start: async () => {
        attempt.submitted = true;
        try {
          const result = await addMcpServer(targetId, href, scope, undefined, host);
          if (!attemptLive(attempt)) { lateAnswer(attempt); return undefined; }
          addedName = result.server.name;
          run.onAdded(result);
          return result.authorizationUrl;
        } catch (cause) {
          if (!attemptLive(attempt)) lateAnswer(attempt);
          run.onFailed(cause);
          throw cause;
        }
      },
      // The add call can run longer than the default deadline: the remote discovers the server first.
      startTimeoutMs: 50_000,
      verdict: (_before, now): OAuthVerdict => (stateOf(now) === "connected" ? "connected" : "pending"),
      canProve: () => true,
      onConnected: async () => {
        if (!attemptLive(attempt)) return;
        await props.reload();
        if (attemptLive(attempt) && addedName) props.onConnected?.(addedName);
      },
    }).then(run.done);
  };

  /** Sign in with the OAuth app the user typed. Nothing is saved before the sign-in succeeds. */
  const connectOAuthApp = (event: SubmitEvent) => {
    event.preventDefault();
    const step = oauthStep();
    const targetId = props.agentId;
    const key = addIdentity();
    const clientId = oauthClientId().trim();
    if (!step || props.list?.canConfigureTeam === false || addFlowBusy() || mcpListUnknown() || !targetId || !key || clientId === "") return;
    if (activeAttempt) { activeAttempt = undefined; addFlow.cancel(); }
    const attempt: AddAttempt = { gen: addGeneration, key, submitted: false, state: "pending" };
    activeAttempt = attempt;
    setMcpBusy(true);
    setMcpError(undefined);
    const scope = mcpScope();
    const host = props.gateway;
    const secret = oauthSecret();
    const wanted = normalizeMcpServerUrl(step.url);
    const sameServer = (url: string) => normalizeMcpServerUrl(url) === wanted;
    const failureAt = (status: McpOAuthStatus) => status.failedAttempts.find((item) => sameServer(item.url));
    let addedName: string | undefined;
    void addFlow.begin<McpOAuthStatus>({
      read: (signal) => fetchMcpOAuthStatus(targetId, scope, host, signal),
      start: async () => {
        attempt.submitted = true;
        try {
          const result = await addMcpServer(targetId, step.url, scope, undefined, host, { clientId, ...(secret === "" ? {} : { clientSecret: secret }) });
          if (!attemptLive(attempt)) { lateAnswer(attempt); return undefined; }
          addedName = result.server.name;
          return result.authorizationUrl;
        } catch (cause) {
          if (!attemptLive(attempt)) lateAnswer(attempt);
          throw cause;
        }
      },
      startTimeoutMs: 50_000,
      // A newer failure of this URL wins over a connected status: an older grant can survive a failed attempt.
      verdict: (before, now): OAuthVerdict => {
        const failed = failureAt(now);
        if (failed && failed.at !== failureAt(before)?.at) return { failed: failed.kind };
        return now.servers.some((server) => server.name === addedName && server.url !== undefined && sameServer(server.url) && server.state === "connected") ? "connected" : "pending";
      },
      canProve: () => true,
      onConnected: async () => {
        if (!attemptLive(attempt)) return;
        attempt.state = "added";
        closeView();
        setMcpAddedToast({ message: `Added ${step.displayName}.`, variant: "success" });
        release(attempt);
      },
    }).then(async () => {
      if (!attemptLive(attempt)) return;
      if (attempt.state !== "added") release(attempt);
    });
  };

  const addCustomExtension = async (event: SubmitEvent) => {
    event.preventDefault();
    const targetId = props.agentId;
    const key = addIdentity();
    // No resolved target means no add: a lookup that failed must not fall back to a local call.
    if (props.list?.canConfigureTeam === false || mcpBusy() || mcpListUnknown() || !targetId || !key) return;
    let url: URL;
    try {
      url = new URL(mcpUrl().trim());
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
    } catch {
      setMcpError("Enter an HTTP or HTTPS server URL.");
      return;
    }
    const sameUrl = (candidate: string) => candidate.replace(/\/+$/, "") === url.href.replace(/\/+$/, "");
    if (props.list?.servers.some((server) => {
      if (!server.url) return false;
      try { return sameUrl(new URL(server.url).href); } catch { return false; }
    })) {
      setMcpAddedToast({ message: DUPLICATE_MCP_MESSAGE, variant: "warning" });
      return;
    }
    // A newer attempt replaces the older one. The older one is certain here: its add already answered.
    if (activeAttempt) { activeAttempt = undefined; addFlow.cancel(); }
    const attempt: AddAttempt = { gen: addGeneration, key, submitted: false, state: "pending" };
    activeAttempt = attempt;
    setMcpBusy(true);
    setMcpError(undefined);
    const host = props.gateway;
    const run = {
      onAdded: (result: Awaited<ReturnType<typeof addMcpServer>>) => {
        attempt.state = "added";
        closeView();
        setMcpAddedToast({ message: `Added ${mcpDisplayName(result.server.name, result.server.title)}.`, variant: "success" });
        // The add answered, so the view is free again. A remote sign-in may still wait.
        release(attempt);
      },
      onFailed: (cause: unknown) => {
        if (!attemptLive(attempt)) return;
        if (cause instanceof OAuthClientRequiredError) {
          // Nothing was added: the same view asks for the OAuth app.
          attempt.state = "refused";
          if (oauthAppUrl !== undefined && !sameUrl(oauthAppUrl)) { setOauthClientId(""); setOauthSecret(""); }
          oauthAppUrl = url.href;
          attempt.step = { displayName: cause.displayName ?? mcpDisplayName(cause.name), iconUrl: cause.iconUrl, url: url.href, redirectUri: cause.redirectUri };
          return;
        }
        attempt.state = "failed";
        const message = cause instanceof Error ? cause.message : "Failed to add MCP server.";
        if (message === DUPLICATE_MCP_MESSAGE) setMcpAddedToast({ message, variant: "warning" });
        else setMcpError(message);
      },
      // The remote can add before its answer fails, so the list of this target must settle before another add.
      done: async () => {
        // An ended attempt frees nothing: its recovery read owns the busy state.
        if (!attemptLive(attempt)) return;
        // The step is not a failed sign-in: it opens after the flow is reset, with no error and no waiting.
        if (attempt.state === "refused") {
          addFlow.cancel();
          setOauthStep(attempt.step);
        }
        if (attempt.state === "failed" || (attempt.submitted && attempt.state === "pending")) await readList(() => targetLive(attempt));
        if (attempt.state !== "added") release(attempt);
      },
    };
    if (props.popup || host !== undefined) {
      addWithPopup(attempt, targetId, host, url.href, run);
      return;
    }
    try {
      attempt.submitted = true;
      const result = await addMcpServer(targetId, url.href, mcpScope(), window.location.pathname + window.location.search + window.location.hash);
      if (attemptLive(attempt)) {
        run.onAdded(result);
        if (result.authorizationUrl) window.location.assign(result.authorizationUrl);
      } else lateAnswer(attempt);
    } catch (cause) {
      if (attemptLive(attempt)) run.onFailed(cause);
      else lateAnswer(attempt);
    }
    await run.done();
  };

  const listUnread = () => (
    <Show when={mcpListUnknown()}>
      <p role="alert" class="ext-add-error">The server list could not be read after the error, and the server may exist. Read the list before you add again. <button type="button" class="ext-add-link" disabled={mcpBusy()} onClick={() => void retryListRead()}>Read list</button></p>
    </Show>
  );
  const waitingLine = () => <span class="ext-settings-saved" role="status">Finish the sign-in in the new window.</span>;

  const addView = () => (
    <form class="ext-settings ext-add" noValidate onSubmit={(event) => { if (oauthStep()) connectOAuthApp(event); else void addCustomExtension(event); }}>
      <div class="ext-settings-scroll">
        <Show when={oauthStep()} fallback={<>
          <div class="ext-settings-top">
            <div class="ext-settings-title">
              <h3>Add custom extension</h3>
              <p>Connect {props.agentName} to an MCP server.</p>
            </div>
          </div>
          <div class="ext-add-fields">
            <div class="ext-config-field">
              <label class="ext-config-label" for={urlId}>MCP server URL</label>
              <input id={urlId} class="ext-config-input" type="url" placeholder="https://example.com/mcp" autocomplete="off" spellcheck={false}
                ref={(element) => { urlInput = element; queueMicrotask(() => element.focus()); }}
                value={mcpUrl()} onInput={(event) => setMcpUrl(event.currentTarget.value)}
                aria-invalid={!!mcpError() && !mcpOutdated()} aria-describedby={mcpError() && !mcpOutdated() ? urlErrorId : undefined} />
              <Show when={!mcpOutdated() && mcpError()}>{(message) => <p id={urlErrorId} role="alert" class="ext-add-error">{message()}</p>}</Show>
              <Show when={mcpOutdated()}>
                <WarningBox role="alert" class="ext-add-outdated">
                  <strong>Update the MCP extension on {gatewayLabel()}</strong>
                  <span>This server needs a client ID, and the MCP extension on {gatewayLabel()} is too old to ask for one. Version 0.3.0 or later is needed.</span>
                  <Show when={props.onOpenCatalog} fallback={<span>Ask an admin of {gatewayLabel()} to update it.</span>}>
                    <button type="button" class="ext-add-link" onClick={() => props.onOpenCatalog?.()}>Open Extensions</button>
                  </Show>
                </WarningBox>
              </Show>
            </div>
            <Show when={!props.singleUser}>
              <div class="ext-config-field">
                <span class="ext-config-label" aria-hidden="true">Who connects</span>
                <SegmentedControl label="Who connects" value={mcpScope()}
                  options={[{ value: "personal", label: "Just me", disabled: !props.user }, { value: "team", label: "Whole team" }]}
                  onChange={setMcpScope} />
              </div>
            </Show>
            <Show when={addFlowFailure()}>{(message) => <p role="alert" class="ext-add-error">{message()}</p>}</Show>
            {listUnread()}
          </div>
        </>}>
          {(step) => <>
            <McpOAuthStep
              platformName={configuredPlatformName()} displayName={step().displayName} url={step().url} redirectUri={step().redirectUri}
              clientId={oauthClientId()} onClientId={setOauthClientId} secret={oauthSecret()} onSecret={setOauthSecret}
              waiting={addFlowBusy()} clientError={oauthFieldError("client")} redirectError={oauthFieldError("redirect")}
              message={oauthMessage()}
              onChange={() => { addFlow.cancel(); setOauthStep(undefined); }}
              clientRef={(element) => { clientInput = element; }} copyRef={(element) => { copyButton = element; }}
            />
            {listUnread()}
          </>}
        </Show>
      </div>
      <div class="ext-settings-footer">
        <div>
          <Show when={oauthStep()} fallback={
            <Button type="submit" size="md" variant="primary" disabled={mcpBusy() || mcpListUnknown()}
              onClick={() => urlInput?.focus()}>{mcpBusy() ? "Adding…" : "Add and connect"}</Button>
          }>
            <Show when={addFlowBusy()} fallback={
              <Button type="submit" size="md" variant="primary" disabled={mcpBusy() || mcpListUnknown() || oauthClientId().trim() === ""}>Save and connect</Button>
            }>
              {waitingLine()}
              <Button size="md" ref={(element: HTMLButtonElement) => queueMicrotask(() => element.focus())}
                onClick={() => { cancelAdd(); queueMicrotask(() => clientInput?.focus()); }}>Cancel</Button>
            </Show>
          </Show>
        </div>
      </div>
    </form>
  );

  return <>
    <Show when={addOpen() && props.agentId && props.list?.canConfigureTeam !== false}>{addView()}</Show>
    <Show when={props.listShown && (addFlowBusy() || addFlowFailure())}>
      <div class="ext-settings-footer">
        <div>
          <Show when={addFlowBusy()} fallback={<p role="alert" class="ext-add-error ext-settings-saved">{addFlowFailure()}</p>}>
            {waitingLine()}
            <Button size="md" onClick={cancelAdd}>Cancel</Button>
          </Show>
        </div>
      </div>
    </Show>
    <Show when={mcpAddedToast()}>
      {(toast) => {
        const key = Symbol("mcp-added-toast");
        return (
          <ToastNotification
            message={toast().message}
            variant={toast().variant}
            onBottomChange={(bottom) => reportToastBottom(key, bottom)}
            onClose={() => {
              reportToastBottom(key, 0);
              setMcpAddedToast(undefined);
            }}
          />
        );
      }}
    </Show>
  </>;
}
