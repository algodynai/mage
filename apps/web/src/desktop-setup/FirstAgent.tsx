import { agentIdFromName, ribbonAvatarSchema, type RibbonAvatar } from "@mage/shared/ribbon-avatar";
import { defaultRibbonAvatar, ribbonAvatarUrl } from "../lib/ribbon-avatar";
import { RibbonAvatarDialog } from "../components/agent-management/RibbonAvatarDialog";
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import { AgentCraftingScreen, finishCrafting } from "../components/agent-management/AgentCraftingScreen";
import { ManagedModelPicker } from "./ManagedModelPicker";
import { Button } from "../components/ui/Button";
import { TextField } from "../components/ui/Field";
import { Icon } from "../components/ui/Icon";
import { avatarForGateway, UnsupportedRibbonAvatar, type ModelChoice } from "../api/agent-management";
import { capabilities } from "../lib/capabilities";
import { defaultModel, errorText, modelKey, request, resolveModelChoice, type Model } from "./api";

const names = ["Jarvis", "Samantha", "MageBot", "AI Chief of Staff"];
const randomName = () => names[Math.floor(Math.random() * names.length)];
const suggestions = [
  ["Inbox helper", "Sort my inbox and draft my replies."],
  ["Research partner", "Compare options and summarize your findings."],
  ["Writing partner", "Draft and edit my writing."],
  ["Daily planner", "Plan my day and track my tasks."],
  ["Coding helper", "Help me write and review code."],
  ["Learning coach", "Explain new topics and help me practice."],
];

type Draft = { sessionId?: string; turnId?: string; requestId: string; name: string; purpose: string; avatar: RibbonAvatar | number | null; model: ModelChoice };

const draftKey = "mage:desktop-setup-draft";
export const clearAgentDraft = () => sessionStorage.removeItem(draftKey);
export function readAgentDraft(): Draft | undefined {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey) ?? "null") as Draft | null;
    if (draft && typeof draft.requestId === "string" && typeof draft.name === "string" &&
      typeof draft.purpose === "string" && (ribbonAvatarSchema.nullable().safeParse(draft.avatar).success ||
        (typeof draft.avatar === "number" && Number.isInteger(draft.avatar) && draft.avatar >= 1 && draft.avatar <= 10)) &&
      typeof draft.model?.provider === "string" && typeof draft.model.model === "string") return draft;
  } catch { return undefined; }
}

export function FirstAgent(props: { models: Model[]; onCreated: (id: string, sessionId: string, turnId: string) => Promise<void>; onBusy: (busy: boolean) => void; onAccessChanged: () => unknown }) {
  const saved = readAgentDraft();
  const [name, setName] = createSignal(saved?.name ?? randomName());
  const [purpose, setPurpose] = createSignal(saved?.purpose ?? "");
  const [avatar, setAvatar] = createSignal(typeof saved?.avatar === "object" ? saved.avatar : null);
  const [customizing, setCustomizing] = createSignal(false);
  const [createdId, setCreatedId] = createSignal<string>();
  const previewId = () => createdId() ?? agentIdFromName(name());
  const initialModel = saved ? resolveModelChoice(props.models, saved.model) : defaultModel(props.models);
  const [selected, setSelected] = createSignal(initialModel ? modelKey(initialModel) : "");
  const [creating, setCreating] = createSignal<Draft>();
  const [doneAt, setDoneAt] = createSignal<number>();
  const [error, setError] = createSignal("");
  const [retry, setRetry] = createSignal<Draft | undefined>(saved);
  const model = createMemo(() => props.models.find((row) => modelKey(row) === selected()));
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const change = () => { setRetry(undefined); setError(""); };
  const create = async (draft: Draft) => {
    if (creating()) return;
    props.onBusy(true);
    setError("");
    setRetry(undefined);
    setDoneAt(undefined);
    setCreating(draft);
    try {
      const sessionId = draft.sessionId ?? crypto.randomUUID();
      const turnId = draft.turnId ?? crypto.randomUUID();
      draft = { ...draft, sessionId, turnId };
      sessionStorage.setItem(draftKey, JSON.stringify(draft));
      const result = await request<{ id: string }>("agents", "POST", { requestId: draft.requestId, name: draft.name, purpose: draft.purpose, avatar: avatarForGateway(draft.avatar, capabilities.ribbonAvatars), model: draft.model });
      if (disposed) return;
      setCreatedId(result.id);
      await finishCrafting(setDoneAt);
      if (!disposed) await props.onCreated(result.id, sessionId, turnId);
    } catch (cause) {
      if (!disposed) { setError(cause instanceof UnsupportedRibbonAvatar ? cause.message : errorText(cause)); setRetry(draft); }
    } finally {
      if (!disposed) { setCreating(undefined); props.onBusy(false); }
    }
  };
  return <form class="wizard-agent" onSubmit={(event) => {
    event.preventDefault();
    const draft = retry();
    if (draft) { void create(draft); return; }
    const option = model();
    if (!option) return;
    const chosenName = name().trim() || randomName();
    setName(chosenName);
    void create({ requestId: crypto.randomUUID(), name: chosenName, purpose: purpose(), avatar: avatar(), model: { provider: option.provider, model: option.model, source: option.source, runtime: option.runtime } });
  }}>
    <div class="wizard-agent-grid">
      <div class="wizard-preview">
        <img src={ribbonAvatarUrl(avatar() ?? defaultRibbonAvatar(previewId()))} alt="Avatar preview" />
        <strong>{name().trim()}</strong>
        <p title={purpose()}>{purpose()}</p>
        <Button type="button" size="sm" variant="secondary" disabled={!!creating()} onClick={() => setCustomizing(true)}>Customize avatar</Button>
        <Show when={customizing()}>
          <RibbonAvatarDialog value={avatar()} defaultAvatar={defaultRibbonAvatar(previewId())}
            onClose={() => setCustomizing(false)} onSave={(choice) => { change(); setAvatar(choice); setCustomizing(false); }} />
        </Show>
      </div>
      <div class="wizard-fields">
        <TextField variant="access" label="Name" maxlength={60} aria-required="true" value={name()} disabled={!!creating()}
          onInput={(event) => { change(); setName(event.currentTarget.value); }} />
        <div>
          <TextField variant="access" label="Purpose" maxlength={280} value={purpose()} placeholder="Plan trips, compare options, or help with everyday work." disabled={!!creating()}
            onInput={(event) => { change(); setPurpose(event.currentTarget.value); }} />
          <div class="wizard-suggestions" role="group" aria-label="Purpose suggestions"><For each={suggestions}>{([title, text]) =>
            <Button type="button" size="sm" variant="secondary" aria-pressed={purpose() === text} disabled={!!creating()} onClick={() => { change(); setPurpose(text); }}>{title}</Button>
          }</For></div>
        </div>
        <ManagedModelPicker local models={props.models} selected={model()} unavailable={retry()?.model} disabled={!!creating()} onAccessChanged={props.onAccessChanged}
          onSelect={(value) => { change(); setSelected(value); }} />
      </div>
    </div>
    <Show when={error()}>
      {(message) => <p class="wizard-agent-error" role="alert"><Icon name="triangle-alert" aria-hidden="true" />{message()}{" "}<button type="button" class="wizard-retry" disabled={!!creating()} onClick={() => { const draft = retry(); if (draft) void create(draft); }}>Try again</button></p>}
    </Show>
    <Show when={creating()}>{(draft) => <AgentCraftingScreen name={draft().name} agentId={previewId()} ribbon={avatar() ?? undefined} doneAt={doneAt()} />}</Show>
    <Button variant="primary" size="xl" class="wizard-cta" type="submit" disabled={(!retry() && !model()) || !!creating()}>{retry() ? "Retry" : "Create agent"}</Button>
  </form>;
}
