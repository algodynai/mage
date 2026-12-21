import { configuredPlatformName } from "../lib/capabilities";
import { For, Match, Show, Switch, createEffect, createResource, createSignal, onMount } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";
import { GatewayLinkInline } from "../components/GatewayLinkFlow";
import { readPendingSetupLink } from "../lib/gateway-link-flow";
import { BrandMark } from "../components/AccessPage";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Loading } from "../components/ui/Loading";
import { ModelAccess } from "./ModelAccess";
import { FirstAgent, clearAgentDraft, readAgentDraft } from "./FirstAgent";
import { saveLocalProfile } from "../api/local-profile";
import { ProfileStep } from "./ProfileStep";
import { useSetup } from "./SetupGate";
import { localReturn } from "./repair";
import { WizardShell } from "./WizardShell";
import type { DesktopSetupState } from "@mage/shared/types";
import { errorText, readModels, type Model } from "./api";

const checkpoint = "mage:desktop-setup-step";
const steps = ["welcome", "profile", "choice", "model", "agent"] as const;
type Step = (typeof steps)[number];

export default function Wizard() {
  const navigate = useNavigate();
  const setup = useSetup();
  const location = useLocation();
  const query = new URLSearchParams(location.search);
  const restart = query.get("restart") === "1";
  const repairStep = query.get("step");
  const returnPath = !restart && localReturn(query.get("return"));
  const savedStep = restart ? "welcome" : repairStep === "model" || repairStep === "agent"
    ? repairStep : sessionStorage.getItem(checkpoint);
  const [resetting, setResetting] = createSignal(restart);
  const [resetFailed, setResetFailed] = createSignal(false);
  const [step, setStep] = createSignal<Step>(steps.find((step) => step === savedStep) ?? "welcome");
  const index = () => steps.indexOf(step());
  createEffect(() => sessionStorage.setItem(checkpoint, step()));
  const resume = savedStep === "choice" && !!readPendingSetupLink();
  const [remote, setRemote] = createSignal(resume);
  const [link, setLink] = createSignal(resume);
  const [models, setModels] = createSignal<Model[]>();
  let modelReadFailed = false;
  const [loaded, { refetch }] = createResource(() => step() === "agent" && models() === undefined, async () => {
    try { return await readModels(); }
    catch (cause) {
      // The first failure has its own slot (Reload models); only a failed reload needs the wizard error line.
      if (modelReadFailed) setError(errorText(cause));
      modelReadFailed = true;
      return [];
    }
  });
  // .latest after the first read: reading loaded() would suspend the whole window.
  const agentModels = () => models() ?? (loaded.state === "ready" || loaded.state === "refreshing" ? loaded.latest : undefined) ?? [];
  const refreshAgentModels = async () => { setModels(await readModels()); };
  const [busy, setBusy] = createSignal(false);
  const [creating, setCreating] = createSignal(false);
  const [error, setError] = createSignal("");
  const [profileError, setProfileError] = createSignal("");
  const [leavingLink, setLeavingLink] = createSignal(false);
  let leaveLink: (() => Promise<boolean>) | undefined;
  const closeLink = async () => {
    if (!leaveLink || leavingLink()) return false;
    setLeavingLink(true);
    try {
      if (!await leaveLink()) return false;
      setLink(false);
      return true;
    } finally { setLeavingLink(false); }
  };

  const resetWizard = async () => {
    setResetting(true);
    setResetFailed(false);
    setError("");
    try {
      await setup.save({ wizardExited: false });
      clearAgentDraft();
      navigate("/setup", { replace: true });
      setResetting(false);
    } catch { setResetFailed(true); }
  };
  onMount(() => { if (restart) void resetWizard(); });

  const exit = async (destination: string, skip = false, update?: Partial<DesktopSetupState>, reportError = true) => {
    if (busy()) return;
    setBusy(true);
    setError("");
    try {
      await setup.save({ wizardExited: true, exitedAt: new Date().toISOString(), ...update, ...(skip ? {
        skipped: [...new Set([...(setup.state()?.skipped ?? []), step()])],
      } : {}) });
      clearAgentDraft();
      sessionStorage.removeItem(checkpoint);
      navigate(destination, { replace: true });
    } catch (cause) {
      if (reportError) setError(errorText(cause));
      throw cause;
    } finally { setBusy(false); }
  };
  const createFirstChat = (agentId: string, sessionId: string, turnId: string) => {
    const firstChat = { agentId, sessionId, turnId };
    // FirstAgent shows this failure in its own line above the button.
    return exit(`/chat/${encodeURIComponent(agentId)}?session=${sessionId}`, false, { firstChat, completed: false }, false);
  };
  const back = () => {
    setError("");
    setProfileError("");
    if (link()) void closeLink();
    else setStep(steps[index() - 1] ?? "welcome");
  };

  const finishProfile = async (save: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    setProfileError("");
    try {
      await save();
      setStep("choice");
    } catch (cause) { setProfileError(errorText(cause)); }
    finally { setBusy(false); }
  };

  const skip = async () => {
    if (step() === "profile") {
      await finishProfile(() => setup.save({ skipped: [...new Set([...(setup.state()?.skipped ?? []), "profile"])] }));
      return;
    }
    if (link() && !await closeLink()) return;
    await exit("/agents", true).catch(() => undefined);
  };

  createEffect(() => {
    step();
    link();
  });

  const footer = () => <>
    <span>
      <Show when={index() > 0}>
        <Button variant="ghost" size="md" disabled={busy() || creating() || leavingLink()} onClick={back}>Back</Button>
      </Show>
    </span>
    <div class="wizard-dots" role="img" aria-label={`Step ${index() + 1} of ${steps.length}`}>
      <For each={steps}>{(_, i) => <span classList={{ current: i() === index() }} />}</For>
    </div>
    <span>
      <Button variant="ghost" size="md" disabled={busy() || creating() || leavingLink()} onClick={() => void skip()}>Skip</Button>
    </span>
  </>;

  const wide = () => step() === "model" || step() === "agent";

  return <WizardShell wide={!resetting() && wide()} footer={!resetting() && step() !== "welcome" ? footer() : undefined}>
    <Show when={!resetting()} fallback={
      <div class="wizard-gate">
        <Show when={resetFailed()} fallback={<Loading label="Resetting setup" />}>
          <p class="wizard-gate-error" role="alert">{configuredPlatformName()} could not refresh the setup state.</p>
          <Button icon="rotate-cw" onClick={() => void resetWizard()}>Retry</Button>
        </Show>
      </div>
    }>
      <Switch>
        <Match when={step() === "welcome"}>
          <div class="wizard-welcome">
            <BrandMark class="wizard-mark" alt="" />
            <h1 class="wizard-welcome-title">All your agents. One app.</h1>
            <p class="wizard-lead">Local agents and remote agents, in one place.</p>
            <Button variant="primary" size="lg" class="wizard-cta" onClick={() => setStep("profile")}>Get started</Button>
          </div>
        </Match>
        <Match when={step() === "profile"}>
          <ProfileStep busy={busy()} error={profileError()} onSave={(name, email) => void finishProfile(() => saveLocalProfile({ name, email }))} />
        </Match>
        <Match when={step() === "choice" && !link()}>
          <h1 class="ui-access__title">Where do your agents run?</h1>
          <div class="wizard-choices" role="group" aria-label="Agent location">
            <button class="wizard-choice" aria-label="Run agents on this Mac" aria-pressed={!remote()} onClick={() => setRemote(false)}>
              <b>Run agents on this Mac</b><span>Agents work on this computer.</span>
            </button>
            <button class="wizard-choice" aria-label={`Connect to a ${configuredPlatformName()} server`} aria-pressed={remote()} onClick={() => setRemote(true)}>
              <b>Connect to a {configuredPlatformName()} server</b><span>Use agents that run on a server.</span>
            </button>
          </div>
          <Button variant="primary" size="lg" class="wizard-cta wizard-choice-continue" onClick={() => remote() ? setLink(true) : setStep("model")}>Continue</Button>
        </Match>
        <Match when={step() === "choice" && link()}>
          <h1 class="ui-access__title">Connect to a {configuredPlatformName()} server</h1>
          <div class="wizard-link">
            <GatewayLinkInline registerLeave={(leave) => { leaveLink = leave; }} onLinked={() => exit("/agents")} />
          </div>
        </Match>
        <Match when={step() === "model"}>
          <h1 class="ui-access__title">Choose a model provider</h1>
          <p class="wizard-lead">Turn on one source or more</p>
          <ModelAccess onContinue={(list) => {
            if (returnPath && repairStep === "model") void exit(returnPath).catch(() => undefined);
            else { setModels(list); setStep("agent"); }
          }} />
        </Match>
        <Match when={step() === "agent"}>
          <Show when={readAgentDraft() || models() !== undefined || agentModels().length} fallback={
            <div class="wizard-gate">
              <Show when={loaded.loading} fallback={
                <Button variant="secondary" size="md" onClick={() => { setError(""); void refetch(); }}>Reload models</Button>
              }>
                <Loading label="Loading models" />
              </Show>
            </div>
          }>
            <h1 class="ui-access__title">Create your first agent.</h1>
            <FirstAgent models={agentModels()} onBusy={setCreating} onCreated={createFirstChat} onAccessChanged={refreshAgentModels} />
          </Show>
        </Match>
      </Switch>
      <Show when={error()}><p class="wizard-error" role="alert"><Icon name="circle-alert" aria-hidden="true" />{error()}</p></Show>
    </Show>
  </WizardShell>;
}
