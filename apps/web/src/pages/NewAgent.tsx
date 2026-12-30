import { Icon } from "../components/ui/Icon";
import { putAtTopOfGroup } from "../lib/sidebar-arrangement";
import { agentIdFromName } from "@mage/shared/ribbon-avatar-wire";
import { useBeforeLeave, useNavigate, useSearchParams } from "@solidjs/router";
import { Show, createEffect, createMemo, createResource, createSignal, createUniqueId, onCleanup, onMount } from "solid-js";
import { avatarForGateway, createAgent, fetchAgentModels, fetchCreationGateways, type CreationGateway, type ModelChoice } from "../api/agent-management";
import { startNewChat } from "../api/chat";
import { qualifiedAgentId } from "../api/gateway";
import { AgentCraftingScreen, finishCrafting } from "../components/agent-management/AgentCraftingScreen";
import { AvatarField, preventFileNavigation, type AvatarDraft } from "../components/agent-management/AvatarField";
import { ModelField, modelChoiceOf } from "../components/agent-management/ModelField";
import { createDiscardPrompt } from "../components/agent-management/discard";
import { PageToolbar } from "../components/PageToolbar";
import { Button } from "../components/ui/Button";
import { Notice, WarningBox } from "../components/ui/Notice";
import { PageHeader } from "../components/ui/PageHeader";
import { SegmentedControl } from "../components/ui/SegmentedControl";
import { Tooltip } from "../components/ui/Tooltip";
import { defaultModel, resolveModelChoice } from "../desktop-setup/api";
import { capabilities } from "../lib/capabilities";

function createRequestId() {
  // LAN HTTP origins have getRandomValues but may lack randomUUID.
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // UUID version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // UUID variant
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function NewAgent() {
  const navigate = useNavigate();
  // The group page that asked for the agent.
  const [search] = useSearchParams<{ group?: string }>();
  const home = () => search.group ? `/groups/${encodeURIComponent(search.group)}` : "/agents";
  const [gateways] = createResource(fetchCreationGateways);
  const [chosen, setChosen] = createSignal<CreationGateway>();
  const gateway = createMemo(() => chosen() ?? gateways()?.[0]);
  const [chooseFolder, setChooseFolder] = createSignal(false);
  const [folderPath, setFolderPath] = createSignal("");
  const customFolder = () => gateway()?.name && chooseFolder() ? folderPath().trim() : undefined;
  const [models, { refetch: retryModels }] = createResource(gateway, (target) => fetchAgentModels(target.name));
  const [model, setModel] = createSignal<ModelChoice>();
  // A model the person picked counts as a change; the preselected default does not.
  const [modelPicked, setModelPicked] = createSignal(false);
  const modelRows = () => models.error ? [] : models.latest ?? [];
  const gatewayDefault = createMemo(() => defaultModel(modelRows()));
  createEffect(() => {
    if (models.state !== "ready") return;
    const current = model();
    if (current && !resolveModelChoice(models() ?? [], current)) {
      setModel(undefined);
      setModelPicked(false);
    }
    const preselected = gatewayDefault();
    if (!model() && preselected) setModel(modelChoiceOf(preselected));
  });
  const [name, setName] = createSignal("");
  const [role, setRole] = createSignal("");
  const [purpose, setPurpose] = createSignal("");
  const [avatar, setAvatar] = createSignal<AvatarDraft>({});
  const [createdId, setCreatedId] = createSignal<string>();
  const previewId = () => createdId() ?? qualifiedAgentId(customFolder()?.split("/").filter(Boolean).at(-1) || agentIdFromName(name()), gateway()?.name);
  const [saving, setSaving] = createSignal(false);
  const [doneAt, setDoneAt] = createSignal<number>();
  const [error, setError] = createSignal("");
  let finished = false;
  let disposed = false;
  let requestId: string | undefined;
  onCleanup(() => { disposed = true; });

  const dirty = () => !finished && !!(name() || role() || purpose() || avatar().file || avatar().ribbon || chosen() || chooseFolder() || modelPicked());
  const discard = createDiscardPrompt(dirty, "Discard this new agent?", "Nothing has been created yet. What you typed is lost.", "agent-discard-dialog");
  useBeforeLeave((event) => {
    if (saving() && !finished) { event.preventDefault(); return; }
    if (!dirty()) return;
    event.preventDefault();
    discard.request(() => { finished = true; event.retry(true); });
  });
  const leave = () => {
    if (!saving()) discard.request(() => { finished = true; navigate(home()); });
  };
  onMount(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || discard.pending()) return;
      event.preventDefault();
      leave();
    };
    window.addEventListener("keydown", keydown);
    onCleanup(() => window.removeEventListener("keydown", keydown));
  });
  preventFileNavigation();

  const ready = () => !!gateway() && !!name().trim() && !!model() && models.state === "ready" && customFolder() !== "" && !saving();
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const selected = model();
    const destination = gateway();
    if (!selected || !destination || !ready()) return;
    const folder = customFolder();
    if (folder && !folder.startsWith("/") && !folder.startsWith("~")) {
      setError("Enter an absolute folder path or start with ~/.");
      return;
    }
    setDoneAt(undefined);
    setSaving(true);
    setError("");
    try {
      requestId ??= createRequestId();
      const result = await createAgent({
        name: name().trim(), role: role().trim() || undefined, purpose: purpose().trim(),
        requestId, model: selected, avatar: avatarForGateway(avatar().ribbon ?? null, destination.ribbonAvatars, avatar().file), folder,
      }, destination.name, avatar().file);
      if (disposed) return;
      const agentId = qualifiedAgentId(result.id, destination.name);
      setCreatedId(agentId);
      await finishCrafting(setDoneAt);
      if (disposed) return;
      finished = true;
      startNewChat(agentId);
      if (search.group) void putAtTopOfGroup("agent/" + agentId, search.group, name().trim());
      window.dispatchEvent(new Event("chat-projects-changed"));
      navigate(`/chat/${encodeURIComponent(agentId)}`);
    } catch (cause) {
      if (!disposed) setError(cause instanceof Error ? cause.message : "Could not create the agent.");
    } finally {
      if (!disposed) setSaving(false);
    }
  };

  const folderHintId = createUniqueId();
  const descriptionId = createUniqueId();
  const descriptionHintId = createUniqueId();
  const targets = createMemo(() => (gateways() ?? []).map((target) => ({
    value: target.name ?? "", label: target.label, icon: target.name ? "server" as const : "laptop" as const,
  })));
  const pickTarget = (value: string) => {
    const target = gateways()?.find((candidate) => (candidate.name ?? "") === value);
    if (!target) return;
    setChosen(target);
    setError("");
    if (!target.name) {
      setChooseFolder(false);
      setFolderPath("");
    }
  };

  return <main class="new-agent-page">
    <PageToolbar>
      <Tooltip label="Back" placement="bottom">
        <button type="button" class="new-agent-back" aria-label="Back" onClick={() => navigate(home())}>
          <Icon name="arrow-left" aria-hidden="true" />
        </button>
      </Tooltip>
    </PageToolbar>
    <PageHeader title={name().trim() || "New agent"} />
    <Show when={gateways()?.length === 0}>
      <WarningBox icon="lock" role="alert">{capabilities.multiUser
        ? "No connected gateway lets you create agents. Ask a superadmin to change “Who can create and edit agents”."
        : "This gateway doesn’t allow creating agents from this address."}</WarningBox>
    </Show>
    <form class="agent-edit-fields" onSubmit={submit}>
      <Show when={gateways()?.some((target) => target.name !== undefined)}>
        <div class="agent-gateway-target">
          <div class="agent-target-label" aria-hidden="true">Create on</div>
          <SegmentedControl label="Create on" options={targets()} value={gateway()?.name ?? ""} onChange={pickTarget} disabled={saving()} />
          <Show when={gateway()?.name}>
            <div class="agent-folder-option">
              <label class="agent-folder-choice">
                <input type="checkbox" checked={chooseFolder()} disabled={saving()} onChange={(event) => setChooseFolder(event.currentTarget.checked)} />
                <span class="agent-folder-box" aria-hidden="true"><Icon name="check" /></span>
                Choose folder
              </label>
              <Show when={chooseFolder()}>
                <div class="agent-folder-field">
                  <label class="agent-form-field">Agent folder
                    <input name="folder" placeholder="~/agent-name" spellcheck={false} value={folderPath()} disabled={saving()} aria-describedby={folderHintId}
                      onInput={(event) => setFolderPath(event.currentTarget.value)} />
                  </label>
                  <p class="agent-field-note" id={folderHintId}>Start with / or ~/. The folder must be new or empty, inside a folder that already exists.</p>
                </div>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
      <AvatarField value={avatar()} agentId={previewId()} onChange={setAvatar} disabled={saving()} inlineEditor badge />
      <label class="agent-form-field">Name
        <input name="name" required maxLength={60} placeholder="Name your agent" value={name()} disabled={saving()}
          onInput={(event) => setName(event.currentTarget.value)} />
      </label>
      <label class="agent-form-field">
        <span>Role <span class="agent-field-optional">· optional</span></span>
        <input name="role" placeholder="Graphics designer" value={role()} disabled={saving()}
          onInput={(event) => setRole(event.currentTarget.value)} />
      </label>
      <div class="agent-form-field">
        <label for={descriptionId}>Description <span class="agent-field-optional">· optional</span></label>
        <textarea id={descriptionId} name="purpose" maxLength={2000} rows={3} placeholder="Plan trips, compare options, or help with writing." value={purpose()} disabled={saving()}
          aria-describedby={descriptionHintId} onInput={(event) => setPurpose(event.currentTarget.value)} />
        <p class="agent-field-note" id={descriptionHintId}>{name().trim() ? `${name().trim()}’s instructions are written from this.` : "Used to write the agent’s instructions."}</p>
      </div>
      <div class="agent-model-field">
        <ModelField models={modelRows()} value={model()} disabled={models.state !== "ready" || saving()} fieldTrigger defaultModel={gatewayDefault()}
          loading={models.loading && !models.error} local={!!gateway() && !gateway()?.name} onAccessChanged={retryModels}
          onChange={(choice) => { setModelPicked(true); setModel(choice); }} />
        <Show when={models.error}>
          <Notice onAction={() => void retryModels()}>Couldn’t load the models on {gateway()?.name ? gateway()?.label : "this computer"}.</Notice>
        </Show>
      </div>
      <Show when={error()}><Notice>{error()}</Notice></Show>
      <footer class="agent-form-actions">
        <Button onClick={leave} disabled={saving()}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!ready()} loading={saving()} loadingLabel="Creating…">Create agent</Button>
      </footer>
    </form>
    <discard.Dialog />
    <Show when={saving()}>
      <AgentCraftingScreen name={name().trim()} agentId={previewId()} ribbon={avatar().ribbon} file={avatar().file} doneAt={doneAt()} />
    </Show>
  </main>;
}
