import { ListRow, ListRows, SettingsPage } from "../components/settings";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { StatusWord } from "../components/ui/StatusWord";
import { configuredPlatformName } from "../lib/capabilities";
import { For, Match, Show, Switch, createEffect, createSignal, on, onCleanup } from "solid-js";
import type { GatewayName } from "../api/gateway";
import { fetchRuntimeStatuses, type RuntimeStatus } from "../api/runtime-status";
import { Button } from "../components/ui/Button";
import { adminHref } from "../lib/settings-nav";
import "./LocalClis.css";

const states = {
  "signed-in": { label: "Signed in", icon: "circle-check", tone: "ok" },
  "signed-out": { label: "Signed out", icon: "circle-alert", tone: "bad" },
  installed: { label: "Installed", icon: "circle-dashed", tone: "mute" },
  "not-installed": { label: "Not installed", icon: "circle-x", tone: "mute" },
  unknown: { label: "Status unavailable", icon: "circle-help", tone: "mute" },
} as const;

function LoginCommand(props: { command: string; where: string }) {
  const [copied, setCopied] = createSignal(false);
  let reset: ReturnType<typeof setTimeout>;
  onCleanup(() => clearTimeout(reset));

  async function copy() {
    try {
      await navigator.clipboard.writeText(props.command);
      setCopied(true);
      clearTimeout(reset);
      reset = setTimeout(() => setCopied(false), 1500);
    } catch {
      // The command remains available to select when clipboard access is denied.
    }
  }

  return (
    <div class="local-clis-command">
      <span>Run in Terminal{props.where === "this computer" ? "" : ` on ${props.where}`}, then check again:</span>
      <code>{props.command}</code>
      <Button size="sm" icon={copied() ? "check" : "copy"} onClick={() => void copy()}>
        {copied() ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

function RuntimeRow(props: { runtime: RuntimeStatus; where: string }) {
  const runtime = () => props.runtime;
  const state = () => runtime().state;
  const presentation = () => states[state()];
  const present = () => state() !== "not-installed" && state() !== "unknown";
  const description = () => {
    switch (state()) {
      case "installed": return `Signs in per model provider, so ${configuredPlatformName()} can’t check it.`;
      case "not-installed": return `Not found on ${props.where}. Install ${runtime().displayName}, then check again.`;
      case "unknown": return `${configuredPlatformName()} couldn’t check ${runtime().displayName}. Check again to retry.`;
      default: return undefined;
    }
  };
  return <ListRow
    label={`${runtime().displayName}: ${presentation().label}`}
    name={runtime().displayName}
    logo={runtime().iconDataUri}
    icon={runtime().iconDataUri ? undefined : "terminal"}
    version={present() ? runtime().version : undefined}
    meta={present() && runtime().path ? <code title={runtime().path}>{runtime().path}</code> : undefined}
    description={description()}
    metaFirst
    actions={<StatusWord tone={presentation().tone} icon={presentation().icon}>{presentation().label}</StatusWord>}
    extra={state() === "signed-out" && runtime().loginCommand
      ? <LoginCommand command={runtime().loginCommand!} where={props.where} /> : undefined}
  />;
}

/**
 * The CLI runtimes of one machine. Under Configuration it is this computer ("Local CLIs"). Under Administration
 * it is the server of the gateway that `?gateway` names, or this server on a direct multi-user gateway ("Server CLIs").
 */
export function LocalClis(props: { scope?: "config" | "admin"; gateway?: GatewayName }) {
  const admin = () => props.scope === "admin";
  const gateway = () => props.gateway;
  const title = () => admin() ? "Server CLIs" : "Local CLIs";
  const where = () => admin() ? "the gateway's server" : "this computer";
  const [rows, setRows] = createSignal<RuntimeStatus[] | null>();
  const [loading, setLoading] = createSignal(true);

  async function load(refresh = false) {
    setLoading(true);
    try {
      setRows(await fetchRuntimeStatuses(refresh, gateway()));
    } catch {
      setRows(null);
    } finally {
      setLoading(false);
    }
  }

  createEffect(on(gateway, () => void load()));

  return (
    <SettingsPage surface title={title()}
      lead={`Coding tools on ${where()} that your agents can run on. ${configuredPlatformName()} checks them but never signs in for you.`}
      actions={<Show when={loading() || rows()?.length}>
        <Button size="md" icon="rotate-cw" disabled={loading()} loading={loading()} loadingLabel="Checking…" onClick={() => void load(true)}>
          Check again
        </Button>
      </Show>}>
      <Switch>
        <Match when={loading() && !rows()}>
          <Skeleton rows={4} label={`Checking ${title()}`} />
        </Match>
        <Match when={rows() === null}>
          <Notice onAction={() => void load()}>Couldn’t check the CLIs on {where()}.</Notice>
        </Match>
        <Match when={rows()?.length === 0}>
          <EmptyState title="No CLI runtimes" icon="terminal" action={{ label: "Open Extensions", icon: "blocks", href: admin() ? adminHref("extensions", gateway()) : "/settings/extensions" }}>
            Install one from Extensions, like Claude Code or Codex. {configuredPlatformName()} then finds the CLI on {where()}.
          </EmptyState>
        </Match>
        <Match when={rows()}>
          {(statuses) => (
            <ListRows busy={loading()}>
              <For each={statuses()}>{(runtime) => <RuntimeRow runtime={runtime} where={where()} />}</For>
            </ListRows>
          )}
        </Match>
      </Switch>
    </SettingsPage>
  );
}
