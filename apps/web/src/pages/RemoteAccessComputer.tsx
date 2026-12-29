import { Match, Show, Switch, batch, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { renderSVG } from "uqr";
import {
  createSignInLink, fetchRemoteAccess, removeHostName, saveHostName, signOutAllDevices,
  type RemoteAccessStatus,
} from "../api/remote-access";
import { SettingsPage } from "../components/settings";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Notice } from "../components/ui/Notice";
import { StatusWord } from "../components/ui/StatusWord";
import { capabilities, configuredPlatformName } from "../lib/capabilities";
import { writeReplyClipboard } from "../lib/clipboard";
import "./RemoteAccess.css";

const READ_MS = 3000;

/** The link that this page made. Its secret lives here only, and leaves with the end of the link. */
type PageLink =
  | { state: "none" }
  | { state: "open"; url: string; expiresAt: string }
  | { state: "used" }
  | { state: "expired"; expiresAt: string };

type Action = "save" | "remove" | "link" | "signOut";

const FAILURES: Record<Action, string> = {
  save: "Could not save the host name. Try again.",
  remove: "Could not remove the host name. Try again.",
  link: "Could not make a QR code. Try again.",
  signOut: "Could not sign out the devices. Try again.",
};

const BAD_HOST_NAME = "Enter a host name, such as macbook-pro.example.ts.net. No port and no path.";

/** One text for the step of a multi-user gateway and for the page of a normal user. */
const SIGN_IN_AS_YOU = "Scan a QR code, or open a link, on the device. It signs in as you, and can then do everything you can do here.";

const clock = (time: string) => new Date(time).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function createRemoteAccessPage() {
  const [status, setStatus] = createSignal<RemoteAccessStatus>();
  const [readFailed, setReadFailed] = createSignal(false);
  /** The reads that have no answer yet. */
  const [reading, setReading] = createSignal(0);
  const [link, setLink] = createSignal<PageLink>({ state: "none" });
  const [busy, setBusy] = createSignal<Partial<Record<Action, boolean>>>({});
  const [errors, setErrors] = createSignal<Partial<Record<Action, string>>>({});
  let expiry: ReturnType<typeof setTimeout> | undefined;
  /** Grows at the start and the end of each action. A read that saw another value is out of date. */
  let change = 0;
  let sent = 0;
  let applied = 0;

  function show(next: PageLink) {
    clearTimeout(expiry);
    if (next.state === "open") {
      const { expiresAt } = next;
      expiry = setTimeout(() => show({ state: "expired", expiresAt }), Date.parse(expiresAt) - Date.now());
    }
    setLink(next);
  }

  /** Takes a new state, and ends the link of the page when that state says so. */
  function apply(next: RemoteAccessStatus) {
    batch(() => {
      setStatus(next);
      setReadFailed(false);
      const mine = link();
      // The read after the end time can still say that a device used the link just before.
      if (mine.state === "expired" && next.link?.expiresAt === mine.expiresAt && next.link.state === "used") show({ state: "used" });
      if (mine.state !== "open") return;
      const newest = next.link;
      if (next.hostName === null || newest?.expiresAt !== mine.expiresAt) show({ state: "none" });
      else if (newest.state === "used") show({ state: "used" });
      else if (newest.state === "expired") {
        // Before its end time, a link ends only by another action.
        show(Date.now() >= Date.parse(mine.expiresAt) ? { state: "expired", expiresAt: mine.expiresAt } : { state: "none" });
      }
    });
  }

  async function read() {
    if (document.visibilityState === "hidden") return;
    const started = change;
    const number = ++sent;
    const current = () => started === change && number > applied;
    setReading((count) => count + 1);
    try {
      const next = await fetchRemoteAccess();
      if (!current()) return;
      applied = number;
      apply(next);
    } catch {
      if (current()) setReadFailed(true);
    } finally {
      setReading((count) => count - 1);
    }
  }

  async function act(action: Action, run: () => Promise<void>) {
    change++;
    if (link().state === "used") show({ state: "none" });
    setBusy((value) => ({ ...value, [action]: true }));
    setErrors((value) => ({ ...value, [action]: undefined }));
    try {
      await run();
    } catch (error) {
      const bad = action === "save" && (error as { status?: number }).status === 400;
      setErrors((value) => ({ ...value, [action]: bad ? BAD_HOST_NAME : FAILURES[action] }));
    } finally {
      change++;
      setBusy((value) => ({ ...value, [action]: false }));
    }
  }

  onMount(() => {
    void read();
    const timer = setInterval(() => void read(), READ_MS);
    const visible = () => void read();
    document.addEventListener("visibilitychange", visible);
    onCleanup(() => {
      clearInterval(timer);
      clearTimeout(expiry);
      document.removeEventListener("visibilitychange", visible);
    });
  });

  return {
    status,
    readFailed,
    reading,
    link,
    busy: (action: Action) => busy()[action] === true,
    error: (action: Action) => errors()[action],
    /** An action that can end the link runs. Another one waits, so that a late answer cannot bring a dead link back. */
    changingLink: () => !!(busy().save || busy().link || busy().remove || busy().signOut),
    retry: () => void read(),
    clearUsed: () => { if (link().state === "used") show({ state: "none" }); },
    save: (hostName: string) => act("save", async () => apply(await saveHostName(hostName))),
    remove: () => act("remove", async () => {
      const next = await removeHostName();
      show({ state: "none" });
      apply(next);
    }),
    createLink: () => act("link", async () => {
      const made = await createSignInLink();
      batch(() => {
        show({ state: "open", ...made });
        setStatus((value) => value && { ...value, link: { state: "open", expiresAt: made.expiresAt } });
      });
    }),
    signOutAll: () => act("signOut", async () => {
      const { devices } = await signOutAllDevices();
      batch(() => {
        show({ state: "none" });
        setStatus((value) => value && { ...value, devices });
      });
    }),
  };
}

type Page = ReturnType<typeof createRemoteAccessPage>;

function ActionError(props: { message?: string }) {
  return <Show when={props.message}><p class="remote-access__error" role="alert">{props.message}</p></Show>;
}

/** A value to copy, in one line, with its action inside the row. */
function CopyRow(props: { value: string; label: string; onCopy: () => void }) {
  return (
    <div class="remote-access__row">
      <code title={props.value}>{props.value}</code>
      <Button size="sm" aria-label={props.label} onClick={() => { props.onCopy(); void writeReplyClipboard({ plain: props.value, html: "" }); }}>Copy</Button>
    </div>
  );
}

function Step(props: { number: number; title: string; help?: string; children: JSX.Element }) {
  return (
    <li class="remote-access__step">
      <span class="remote-access__number" aria-hidden="true">{props.number}</span>
      <div>
        <h2>{props.title}</h2>
        <Show when={props.help}><p class="remote-access__help">{props.help}</p></Show>
        <div class="remote-access__body">{props.children}</div>
      </div>
    </li>
  );
}

function HostName(props: { page: Page; status: RemoteAccessStatus }) {
  const [typed, setTyped] = createSignal("");
  /** True while the form replaces a host name of the config. */
  const [changing, setChanging] = createSignal(false);
  const save = async () => {
    await props.page.save(typed());
    if (!props.page.error("save")) setChanging(false);
  };
  return (
    <Show
      when={!changing() && props.status.hostName}
      fallback={
        <>
          <form
            class="remote-access__add"
            onSubmit={(event) => {
              event.preventDefault();
              if (typed().trim() && !props.page.changingLink()) void save();
            }}
          >
            <input class="setting-input" aria-label="Host name" placeholder="macbook-pro.example.ts.net" autocomplete="off" spellcheck={false}
              aria-invalid={props.page.error("save") === BAD_HOST_NAME ? true : undefined}
              value={typed()} onInput={(event) => setTyped(event.currentTarget.value)} />
            <Button size="md" type="submit" disabled={!typed().trim() || props.page.changingLink()}>Save</Button>
          </form>
          <ActionError message={props.page.error("save")} />
        </>
      }
    >
      {(hostName) => (
        <>
          <div class="remote-access__row">
            <code>{hostName()}</code>
            <Show when={props.status.reachable === false}>
              <StatusWord tone="warn" icon="wifi-off">No answer yet</StatusWord>
            </Show>
            <Show when={props.status.hostNameFrom === "config"} fallback={
              <Button size="sm" aria-label="Remove the host name" disabled={props.page.changingLink()}
                onClick={() => { setTyped(""); void props.page.remove(); }}>Remove</Button>
            }>
              <Button size="sm" aria-label="Change the host name" onClick={() => { setTyped(hostName()); setChanging(true); }}>Change</Button>
            </Show>
          </div>
          <ActionError message={props.page.error("remove")} />
          <Show when={props.status.reachable === false}>
            <p class="remote-access__help remote-access__under">Run the command in step 1, and check that Tailscale is on.</p>
          </Show>
        </>
      )}
    </Show>
  );
}

function SignInLink(props: { page: Page; status: RemoteAccessStatus; alwaysPrimary?: boolean }) {
  const open = () => { const link = props.page.link(); return link.state === "open" ? link : undefined; };
  const expired = () => { const link = props.page.link(); return link.state === "expired" ? link : undefined; };
  const create = () => void props.page.createLink();
  const show = () => (
    <Button size="md" variant={props.alwaysPrimary || (props.status.hostName && !props.status.devices && props.page.link().state === "none") ? "primary" : "secondary"}
      disabled={props.status.hostName === null || props.page.changingLink()} onClick={create}>Show QR code</Button>
  );
  return (
    <>
      <Switch fallback={show()}>
        <Match when={open()}>
          {(link) => (
            <div class="remote-access__link">
              <div class="remote-access__qr" role="img" aria-label="QR code with the sign-in link"
                innerHTML={renderSVG(link().url, { ecc: "M", border: 4, whiteColor: "transparent", blackColor: "currentColor" })} />
              <div>
                <h3>Scan it, or open this link on the device</h3>
                <CopyRow value={link().url} label="Copy the link" onCopy={props.page.clearUsed} />
                <p class="remote-access__help">Works once, until {clock(link().expiresAt)}.<br />A new QR code replaces this one.</p>
                <div class="remote-access__body">
                  <Button size="sm" disabled={props.page.changingLink()} onClick={create}>New QR code</Button>
                </div>
              </div>
            </div>
          )}
        </Match>
        <Match when={expired()}>
          {(link) => (
            <div class="remote-access__link">
              <div class="remote-access__qr remote-access__qr--off"><Icon name="clock" aria-hidden="true" /></div>
              <div>
                <h3>This QR code expired at {clock(link().expiresAt)}</h3>
                <p class="remote-access__help">No device used it.</p>
                <div class="remote-access__body">
                  <Button size="md" variant="primary" disabled={props.page.changingLink()} onClick={create}>New QR code</Button>
                </div>
              </div>
            </div>
          )}
        </Match>
        <Match when={props.page.link().state === "used"}>
          <div class="remote-access__after">{show()}<span role="status">A device just signed in.</span></div>
        </Match>
      </Switch>
      <ActionError message={props.page.error("link")} />
    </>
  );
}

/** The three steps of the one who sets the host name, or screen 06 of a normal user on a multi-user gateway. */
export function RemoteAccessComputer() {
  const page = createRemoteAccessPage();
  const name = () => configuredPlatformName();
  const multiUser = () => capabilities.multiUser;
  return (
    <SettingsPage account title="Remote access"
      lead={multiUser() ? `Use ${name()} on another device, signed in as you.` : `Use ${name()} on another device, with the same agents as here.`}>
      <Show
        when={page.status()}
        fallback={<Show when={page.readFailed()}><Notice onAction={page.retry} busy={page.reading() > 0}>Couldn’t load Remote access.</Notice></Show>}
      >
        {(status) => {
          const address = () => `http://127.0.0.1:${status().uiPort}`;
          const machine = () => multiUser() ? "server" : "computer";
          return (
            <>
              <Show when={status().hostName !== undefined} fallback={
                <section class="remote-access__own">
                  <h2>Sign in another device</h2>
                  <p class="remote-access__help">{SIGN_IN_AS_YOU}</p>
                  <div class="remote-access__body"><SignInLink page={page} status={status()} alwaysPrimary /></div>
                </section>
              }>
                <ol class="remote-access__steps">
                  <Step number={1} title={`Make this ${machine()} reachable`}
                    help={`You need Tailscale on this ${machine()} and on the other device. Run this in Terminal. It prints the host name for step 2.`}>
                    <CopyRow value={`tailscale serve --bg ${address()}`} label="Copy the command" onCopy={page.clearUsed} />
                    <p class="remote-access__help remote-access__under">Another proxy or tunnel works too. Point it to <code>{address()}</code>.</p>
                  </Step>
                  <Step number={2} title={status().hostName ? "Host name" : "Add the host name"}
                    help={status().hostName ? undefined : multiUser()
                      ? `Other devices open ${name()} at this name.`
                      : `Other devices can open ${name()} only at this name. On this computer, localhost always works, with no sign-in.`}>
                    <HostName page={page} status={status()} />
                  </Step>
                  <Step number={3} title="Sign in another device"
                    help={multiUser() ? SIGN_IN_AS_YOU : "Scan a QR code, or open a link, on the device. It can then do everything you can do here: use all your agents, including those of linked gateways, open files and run commands."}>
                    <SignInLink page={page} status={status()} />
                  </Step>
                </ol>
              </Show>
              <Show when={status().hostName !== null}>
                <div class="setting-row remote-access__devices">
                  <div class="setting-row-label">
                    <strong>{status().devices === 0 ? "No device signed in" : `${status().devices} ${status().devices === 1 ? "device" : "devices"} signed in`}</strong>
                    <Show when={status().devices > 0}>
                      <p>Lost a device? Sign out all devices. This {multiUser() ? "browser stays signed in" : "computer keeps working"}.</p>
                    </Show>
                    <ActionError message={page.error("signOut")} />
                  </div>
                  <Show when={status().devices > 0}>
                    <div class="setting-row-control">
                      <Button size="sm" disabled={page.changingLink()} onClick={() => void page.signOutAll()}>Sign out all devices</Button>
                    </div>
                  </Show>
                </div>
              </Show>
            </>
          );
        }}
      </Show>
    </SettingsPage>
  );
}
