import { A } from "@solidjs/router";
import { For, Match, Show, Switch, createResource, createSignal, createUniqueId, untrack, type Signal } from "solid-js";
import type { GatewayName } from "../api/gateway";
import { SettingsPage, SettingsSection } from "../components/settings";
import { ActionMenu, type ActionMenuItem } from "../components/ui/ActionMenu";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { Icon } from "../components/ui/Icon";
import { Modal } from "../components/ui/Modal";
import { Notice, WarningBox } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { StatusWord } from "../components/ui/StatusWord";
import { errorText, forgetLink, readAccess, signOutProvider, type Access } from "../desktop-setup/api";
import { ModelSourceIcon } from "../desktop-setup/ModelSourceIcon";
import { ApiKeyFields, createKeyForm, createModelSignIn, type KeyForm, type Question } from "../desktop-setup/model-sign-in";
import { useOptionalSetup } from "../desktop-setup/SetupGate";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import { adminHref } from "../lib/settings-nav";
import "./Providers.css";

const subscriptions = [
  { id: "anthropic", name: "Claude subscription", short: "Claude", mark: "claude", tag: "Experimental" },
  { id: "openai-codex", name: "ChatGPT subscription", short: "ChatGPT", mark: "chatgpt" },
] as const;
type Subscription = (typeof subscriptions)[number];

/** A sign-out or a key removal that waits for a confirmation. */
type Removal = { provider: string; title: string; description: string; confirm: string; danger?: boolean };

function RowMenu(props: { name: string; items: ActionMenuItem[]; disabled: boolean }) {
  return <ActionMenu disabled={props.disabled} label={`More for ${props.name}`} class="settings-row-menu-trigger" fitViewport
    trigger={<Icon name="ellipsis" aria-hidden="true" />} items={props.items} />;
}

/** The owner of `code` keeps a typed code while this form is closed. */
function CodeForm(props: { code: Signal<string>; busy: boolean; onSubmit: (code: string) => void }) {
  return <form class="providers-code" onSubmit={(event) => { event.preventDefault(); props.onSubmit(props.code[0]()); }}>
    <input class="setting-input" aria-label="Sign-in code" placeholder="Paste the sign-in code" autocomplete="off" required
      value={props.code[0]()} onInput={(event) => props.code[1](event.currentTarget.value)} />
    <Button size="lg" type="submit" disabled={props.busy}>Submit code</Button>
  </form>;
}

/** The way out when the browser did not come back: paste the code it shows. */
function CodeEntry(props: { busy: boolean; onSubmit: (code: string) => void }) {
  const [open, setOpen] = createSignal(false);
  const code = createSignal("");
  return <div class="providers-more">
    <button type="button" class="providers-link" aria-expanded={open()} onClick={() => setOpen(!open())}>Browser didn’t return to {configuredPlatformName()}?</button>
    <Show when={open()}><CodeForm code={code} busy={props.busy} onSubmit={props.onSubmit} /></Show>
  </div>;
}

/** A normal link: a browser blocks a window that code opens after a request. */
function SignInLink(props: { name: string; href: string }) {
  return <a class="providers-link providers-open" href={props.href} target="_blank" rel="noopener noreferrer">Open the {props.name} sign-in page</a>;
}

/** The code that the superadmin types on the page of ChatGPT. */
function DeviceCode(props: { code: string }) {
  const [copied, setCopied] = createSignal(false);
  // The code stays on screen to select when the browser refuses the clipboard.
  // A page over plain HTTP has no clipboard at all.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.code);
      setCopied(true);
    } catch { /* The code is on screen. */ }
  };
  return <div class="providers-device">
    <code>{props.code}</code>
    <Button size="sm" onClick={() => void copy()}>{copied() ? "Copied" : "Copy"}</Button>
  </div>;
}

function KeyDialog(props: {
  keys: KeyForm; title: string; picker: boolean; busy: boolean; replacesSignIn: boolean; question?: Question;
  onSubmit: () => void; onConfirm: () => void; onDismiss: () => void; onClose: () => void;
}) {
  const id = createUniqueId();
  return <Modal sheet closeButton class="providers-dialog" title={props.title} onClose={props.onClose}
    footer={<>
      <Button size="md" onClick={props.onClose}>Cancel</Button>
      <Button size="md" variant="primary" type="submit" form={id} disabled={props.busy || !props.keys.provider()}>{props.replacesSignIn ? "Replace sign-in" : "Save key"}</Button>
    </>}>
    <form id={id} class="providers-key-form" onSubmit={(event) => { event.preventDefault(); props.onSubmit(); }}>
      <ApiKeyFields form={props.keys} picker={props.picker} between={<Show when={props.replacesSignIn}>
        <WarningBox>This key replaces your Claude subscription sign-in. {configuredPlatformName()} keeps one login for Anthropic.</WarningBox>
      </Show>} />
      <Show when={props.question}>{(question) => <div role="alertdialog" aria-label="Confirm the replacement">
        <WarningBox actions={<span class="providers-actions">
          <Button size="sm" variant="primary" disabled={props.busy} onClick={props.onConfirm}>Confirm</Button>
          <Button size="sm" onClick={props.onDismiss}>Cancel</Button>
        </span>}>{question().message}</WarningBox>
      </div>}</Show>
    </form>
  </Modal>;
}

/**
 * Settings > Providers: the logins and API keys that run models on this computer, on this multi-user gateway,
 * or on the linked `gateway`. The page keeps one gateway: its owner mounts it again for another one.
 */
export function Providers(props: { gateway?: GatewayName; /** As `capabilities.localClis` of `gateway`. */ localClis?: boolean }) {
  const gateway = untrack(() => props.gateway);
  if (gateway !== undefined) forgetLink(gateway);
  // Only a multi-user gateway can be linked to for this page.
  const shared = () => gateway !== undefined || capabilities.multiUser;
  const serverClis = () => gateway === undefined ? capabilities.localClis : props.localClis;
  let firstRead = true;
  const [access, { refetch }] = createResource(() => readAccess(gateway).then((read) => {
    if (firstRead) { flow.resume(read.attempts); firstRead = false; }
    return read;
  }).catch(() => null));
  const data = () => access.state === "ready" || access.state === "refreshing" ? access.latest : undefined;
  const signedIn = (id: string) => data()?.owned.find((row) => row.providerId === id && row.type === "oauth");

  // The setup models are those of this computer, not of a linked gateway.
  const setup = gateway === undefined ? useOptionalSetup() : undefined;
  /** After each change: read the logins again and refresh the setup models, as the model picker does. */
  const reload = async () => { await Promise.all([refetch(), setup?.refreshModels()]); };
  const [question, setQuestion] = createSignal<Question>();
  const flow = createModelSignIn({
    gateway,
    reload,
    // The page asks only for the terms. A replacement question means the logins changed: show them.
    ask: (next) => { if (next.code === "warning_required") setQuestion(next); else void reload(); },
  });
  const [removal, setRemoval] = createSignal<Removal>();
  const [removalError, setRemovalError] = createSignal("");
  const askRemoval = (next: Removal) => { setRemovalError(""); setRemoval(next); };
  const remove = async (provider: string) => {
    setRemovalError("");
    try {
      await (gateway === undefined ? signOutProvider(provider) : signOutProvider(provider, gateway));
      flow.clearRowErrors(provider);
      await reload();
      setRemoval(undefined);
    } catch (cause) { setRemovalError(errorText(cause)); }
  };
  const hasKey = (id: string) => data()?.owned.some((row) => row.providerId === id && row.type === "api_key") === true;
  // A saved sign-in needs no terms box and no replacement question.
  const signIn = (id: string) => {
    setQuestion(undefined);
    void flow.perform(() => signedIn(id) ? flow.signIn(id, true, true) : flow.signIn(id, false, hasKey(id)));
  };

  /** The key dialog: "Add a key" picks a provider, "Replace key" has only the key field. */
  const [keyDialog, setKeyDialog] = createSignal<{ title: string; replace?: boolean }>();
  const [keyQuestion, setKeyQuestion] = createSignal<Question>();
  const keys = createKeyForm({
    gateway,
    providers: () => data()?.apiKeyProviders ?? [],
    ask: setKeyQuestion,
    withdraw: () => setKeyQuestion(undefined),
    onSaved: () => closeKeys(),
    reload,
  });
  const closeKeys = () => { keys.close(); setKeyDialog(undefined); };
  const replacesSignIn = () => keys.provider() === "anthropic" && !!signedIn("anthropic");

  // While a change runs or its logins are read, the rows still show the old logins.
  const changing = () => flow.busy() || access.loading;
  const savedKey = (saved: Access["owned"][number]) => <section class="providers-row" aria-label={`${saved.name} API key`}>
    <span class="providers-tile"><Icon name="key-round" aria-hidden="true" /></span>
    <div class="providers-text">
      <div class="providers-name"><span>{saved.name}</span></div>
      <Show when={saved.keyHint}><code class="providers-hint">{saved.keyHint}</code></Show>
    </div>
    <div class="providers-end">
      {/* The gateway deletes by provider: an open sign-in can turn this key into a subscription at any time. */}
      <RowMenu name={saved.name} disabled={changing() || flow.attempts().some((row) => row.provider === saved.providerId)} items={[
        { label: "Replace key", icon: "key-round", onSelect: () => {
          keys.start(saved.providerId);
          setKeyDialog({ title: `Replace the ${saved.name} key`, replace: true });
        } },
        { label: "Remove key", icon: "trash-2", danger: true, onSelect: () => askRemoval({
          provider: saved.providerId, title: `Remove the ${saved.name} key?`, confirm: "Remove key", danger: true,
          description: `${shared() ? "This affects everyone on this gateway. Agents that use this key stop until a superadmin adds a key again." : "Agents that use it stop until you add a key again."} ${configuredPlatformName()} doesn’t delete the key at ${saved.name}.`,
        }) },
      ]} />
    </div>
  </section>;
  const savedKeys = () => data()?.owned.filter((row) => row.type === "api_key") ?? [];

  const subscription = (item: Subscription) => {
    const saved = () => signedIn(item.id);
    const expired = () => saved()?.status === "expired";
    const signOut: ActionMenuItem = { label: "Sign out", icon: "log-out", onSelect: () => askRemoval({
      provider: item.id, title: `Sign out of ${item.short}?`, confirm: "Sign out",
      description: shared()
        ? `This affects everyone on this gateway. Agents that use the ${item.name} stop until a superadmin signs in again, or until their model changes.`
        : `Agents that use your ${item.name} stop until you sign in again or pick another model.`,
    }) };
    const again: ActionMenuItem = { label: "Sign in again", icon: "rotate-cw", onSelect: () => signIn(item.id) };
    const attempt = () => flow.attempts().find((row) => row.provider === item.id);
    const asked = () => question()?.row === item.id ? question() : undefined;
    const error = () => flow.rowError(item.id);
    // The status line already says "Sign-in failed".
    const reason = () => error()?.replace(/^Sign-in failed\.\s*/, "");
    const failed = () => !attempt() && !!error();
    // A multi-user gateway opens no browser: the row waits for the link, and for Claude also for the code field.
    const ready = () => !shared() || !!attempt()?.userCode || (!!attempt()?.authUrl && attempt()?.state === "waiting-code");
    return <section class="providers-row" classList={{ "providers-row--wide": !!attempt() || failed() || expired() }} aria-label={item.name}>
      <span class="providers-tile providers-tile--brand"><ModelSourceIcon source={item.mark} /></span>
      <div class="providers-text">
        <div class="providers-name"><span>{item.name}</span><Show when={"tag" in item && item.tag}>{(tag) => <span class="providers-tag">{tag()}</span>}</Show></div>
        <Switch fallback={<StatusWord tone="mute">Not signed in</StatusWord>}>
          <Match when={attempt()}>
            <span class="providers-waiting" role="status"><span class="providers-spin" aria-hidden="true" />{ready() ? "Finish the sign-in in your browser" : `Connecting to ${item.short}…`}</span>
          </Match>
          <Match when={failed()}>
            <span role="alert"><StatusWord tone="bad" icon="circle-alert">Sign-in failed</StatusWord></span>
            <p class="providers-why">{reason()}</p>
          </Match>
          <Match when={expired()}>
            <StatusWord tone="bad" icon="circle-alert">Sign-in expired</StatusWord>
            <p class="providers-why">Agents can’t use {item.short} until you sign in again.</p>
          </Match>
          <Match when={saved()}><StatusWord tone="ok" icon="circle-check">Signed in</StatusWord></Match>
        </Switch>
      </div>
      <div class="providers-end">
        <Switch fallback={<Button size="md" disabled={flow.busy()} onClick={() => signIn(item.id)}>Sign in</Button>}>
          <Match when={attempt()}>{(active) => <Button size="md" disabled={flow.busy()} onClick={() => void flow.perform(async () => { await flow.cancel(active()); })}>Cancel</Button>}</Match>
          <Match when={asked()}><></></Match>
          <Match when={failed()}><Button size="md" variant="primary" disabled={flow.busy()} onClick={() => signIn(item.id)}>Try again</Button></Match>
          <Match when={expired()}><Button size="md" variant="primary" disabled={flow.busy()} onClick={() => signIn(item.id)}>Sign in again</Button></Match>
          <Match when={saved()}><></></Match>
        </Switch>
        <Show when={saved() && !attempt()}><RowMenu name={item.name} disabled={changing()} items={expired() || failed() ? [signOut] : [again, signOut]} /></Show>
      </div>
      <Show when={attempt()?.state === "waiting-code" && ready() && attempt()!.handle} keyed>
        {(_handle) => {
          const submit = (code: string) => void flow.perform(async () => { await flow.answer(attempt()!, code); });
          const code = createSignal("");
          return <Show when={shared()} fallback={<CodeEntry busy={flow.busy()} onSubmit={submit} />}>
            <div class="providers-more">
              <SignInLink name={item.short} href={attempt()!.authUrl!} />
              <p class="providers-why">Sign in, copy the code that {item.short} shows, and paste it here.</p>
              <CodeForm code={code} busy={flow.busy()} onSubmit={submit} />
            </div>
          </Show>;
        }}
      </Show>
      <Show when={attempt()?.userCode} keyed>
        {(userCode) => <div class="providers-more">
          <SignInLink name={item.short} href={attempt()!.authUrl!} />
          <p class="providers-why">Enter this code on that page:</p>
          <DeviceCode code={userCode} />
          <p class="providers-why providers-help">Does ChatGPT refuse the code? Turn on device code sign-in in the ChatGPT security settings, or ask the admin of your ChatGPT workspace.</p>
        </div>}
      </Show>
      <Show when={attempt() && error()}><p class="providers-more providers-error" role="alert">{error()}</p></Show>
      <Show when={asked()}>{(asked) => <div class="providers-more providers-terms" role="alertdialog" aria-label="Before you sign in to Claude">
        <Icon name="triangle-alert" aria-hidden="true" />
        <div>
          <p>{asked().message}</p>
          <Show when={hasKey(item.id)}><p>This sign-in replaces your Anthropic API key. {configuredPlatformName()} keeps one login for Anthropic.</p></Show>
        </div>
        <div class="providers-actions">
          <Button size="md" variant="primary" onClick={() => { const accept = asked().accept; setQuestion(undefined); void flow.perform(accept); }}>Sign in anyway</Button>
          <Button size="md" onClick={() => setQuestion(undefined)}>Cancel</Button>
        </div>
      </div>}</Show>
    </section>;
  };

  return <SettingsPage surface title="Providers"
    lead={`The logins and API keys ${configuredPlatformName()} uses to run models on this ${shared() ? "gateway" : "computer"}.`}>
    <Switch fallback={<Skeleton rows={3} label="Loading your logins" />}>
      <Match when={access.state === "ready" && !access.latest}>
        <Notice onAction={() => void refetch()}>Couldn’t read your logins.</Notice>
      </Match>
      <Match when={data()}>
        <SettingsSection title="Subscriptions">
          <Show when={shared()}>
            <WarningBox>A personal subscription shared by a team reaches its limits faster, and the provider can limit or close the account. For a team, use API keys.</WarningBox>
          </Show>
          <For each={subscriptions}>{subscription}</For>
        </SettingsSection>
        <SettingsSection title="API keys" right={<Button size="sm" icon="plus" onClick={() => { keys.start(); setKeyDialog({ title: "Add a key" }); }}>Add a key</Button>}>
          <For each={savedKeys()} fallback={<p class="providers-none">No keys saved.</p>}>{savedKey}</For>
        </SettingsSection>
        <p class="providers-also">Claude Code, Codex and other CLIs keep their own logins.<Switch>
          <Match when={!shared()}> See them in <A href="/settings/local-clis">Local CLIs</A>.</Match>
          <Match when={serverClis()}> See them in <A href={adminHref("server-clis", gateway)}>Server CLIs</A>.</Match>
        </Switch></p>
      </Match>
    </Switch>
    <Show when={keyDialog()} keyed>{(open) => <KeyDialog keys={keys} picker={!open.replace} busy={flow.busy()}
      title={open.title} replacesSignIn={!open.replace && replacesSignIn()} question={keyQuestion()}
      onSubmit={() => void flow.perform(() => keys.submit(open.replace || replacesSignIn()))}
      onConfirm={() => { const accept = keyQuestion()!.accept; setKeyQuestion(undefined); void flow.perform(accept); }}
      onDismiss={() => setKeyQuestion(undefined)} onClose={closeKeys} />}</Show>
    <Show when={removal()} keyed>{(ask) => <ConfirmDialog sheet class="providers-confirm" title={ask.title} description={ask.description}
      confirmLabel={ask.confirm} danger={ask.danger} error={removalError()} onCancel={() => setRemoval(undefined)} onConfirm={() => remove(ask.provider)} />}</Show>
  </SettingsPage>;
}
