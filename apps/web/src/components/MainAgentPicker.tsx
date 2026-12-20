import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount } from "solid-js";
import type { Agent } from "../api/types";
import { saveMainAgentPreference } from "../api/main-agent";
import { fetchAgentSessions } from "../api/chat";
import { showToast } from "../lib/toast";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { AgentAvatarFill } from "./AgentAvatarFill";
import { Icon } from "./ui/Icon";

function Avatar(props: { agent: Agent }) {
  return <AgentAvatarFill avatar={props.agent.avatar} agentId={props.agent.id} />;
}

export function MainAgentPicker(props: {
  agents: Agent[];
  initialAgentId?: string;
  recordDismissal?: boolean;
  beforePick?: (proceed: () => void) => void;
  onPick: (agent: Agent) => void;
  onClose: () => void;
}) {
  const [focusedId, setFocusedId] = createSignal(props.initialAgentId ?? props.agents[0].id);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  const [sessions] = createResource(() => !props.initialAgentId, () => fetchAgentSessions().catch(() => ({ items: [] })));
  let interacted = false;
  createEffect(() => {
    if (props.initialAgentId || interacted) return;
    const recent = sessions()?.items
      .filter((session) => props.agents.some((agent) => agent.id === session.agentId))
      .sort((a, b) => b.lastActivity - a.lastActivity)[0];
    if (recent) setFocusedId(recent.agentId);
  });
  createEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    onCleanup(() => { document.body.style.overflow = overflow; });
  });
  const index = createMemo(() => Math.max(0, props.agents.findIndex((agent) => agent.id === focusedId())));
  const focused = () => props.agents[index()];
  // Signed distance from the focused agent, wrapping around when there are more than two agents.
  const slotOffset = (slot: number) => {
    const count = props.agents.length;
    if (count <= 2) return slot - index();
    const forward = (slot - index() + count) % count;
    return forward > count / 2 ? forward - count : forward;
  };
  let confirmButton: HTMLButtonElement | undefined;
  onMount(() => {
    const frame = requestAnimationFrame(() => confirmButton?.focus());
    onCleanup(() => cancelAnimationFrame(frame));
  });
  const focus = (agent: Agent) => { if (!saving()) { interacted = true; setFocusedId(agent.id); } };
  const move = (offset: number) => focus(props.agents[(index() + offset + props.agents.length) % props.agents.length]);

  const dismiss = async () => {
    if (saving()) return;
    setSaving(true);
    setError("");
    try {
      if (props.recordDismissal !== false) {
        await saveMainAgentPreference({ pickerDismissedAt: new Date().toISOString() });
      }
      props.onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save your preference. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const saveChoice = async (agent: Agent) => {
    if (saving()) return;
    setSaving(true);
    setError("");
    try {
      await saveMainAgentPreference({ mainAgentId: agent.id });
      showToast(`${agent.name} is your main agent`, "success");
      props.onPick(agent);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save your main agent. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const choose = () => {
    const agent = focused();
    const proceed = () => void saveChoice(agent);
    if (props.beforePick) props.beforePick(proceed);
    else proceed();
  };

  return (
    <div class="main-agent-picker" onKeyDown={(event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}>
      <Modal
        title="Pick your main agent"
        sheet
        class="main-agent-modal"
        onClose={() => void dismiss()}
        dismissible={false}
        closeButton
        closeLabel="Close main agent picker"
        closeEnabled={!saving()}
        initialFocus={confirmButton}
        error={error()}
        footer={<>
          <Button ref={confirmButton} variant="primary" size="md" loading={saving()} loadingLabel="Saving…" disabled={saving()} onClick={() => void choose()}>Make {focused().name} my main agent</Button>
          <button type="button" class="main-agent-later" onClick={() => void dismiss()} disabled={saving()}>I’ll decide later</button>
        </>}
      >
        <p class="main-agent-intro">Which agent do you talk to the most?</p>
        <p class="main-agent-intro main-agent-reassurance">Just a preference. Every agent stays available, and you can change it anytime.</p>
        <div class="main-agent-carousel">
          <div class="main-agent-stage">
            <For each={props.agents}>{(agent, i) => {
              const offset = () => slotOffset(i());
              const depth = () => Math.min(Math.abs(offset()), 3);
              let last: number | undefined;
              const style = () => {
                const current = offset();
                const jump = last !== undefined && Math.abs(current - last) > 2;
                last = current;
                return { "--x": `calc(${Math.sign(current)} * var(--step-${depth()}))`, transition: jump ? "none" : undefined };
              };
              return (
                <button type="button" class="main-agent-slot" data-depth={depth()} style={style()}
                  aria-label={offset() === 0 ? `${agent.name}, selected` : `Focus ${agent.name}`}
                  aria-hidden={depth() > 2 ? "true" : undefined}
                  tabIndex={depth() === 1 ? undefined : -1}
                  onClick={() => focus(agent)} disabled={saving()}>
                  <span class="main-agent-avatar"><Avatar agent={agent} /></span>
                </button>
              );
            }}</For>
          </div>
          <div class="main-agent-focus" aria-live="polite" aria-atomic="true">
            <Show when={focused()} keyed>{(agent) => (
              <div class="main-agent-copy">
                <h3>{agent.name}</h3>
                <p classList={{ "main-agent-role": !!agent.role?.trim() }}>{agent.role?.trim() || agent.description || "Ready when you are."}</p>
              </div>
            )}</Show>
          </div>
          <div class="main-agent-navigation">
            <button type="button" aria-label="Previous agent" onClick={() => move(-1)} disabled={saving()}><Icon name="chevron-left" aria-hidden="true" /></button>
            <span>{index() + 1} of {props.agents.length}</span>
            <button type="button" aria-label="Next agent" onClick={() => move(1)} disabled={saving()}><Icon name="chevron-right" aria-hidden="true" /></button>
          </div>
        </div>
      </Modal>
      <style>{`
        .main-agent-picker .ui-modal.main-agent-modal { overflow: hidden; }
        @media (min-width: 761px) { .main-agent-picker .ui-modal.main-agent-modal { width: min(440px, 100%); } }
        .main-agent-picker .main-agent-intro { margin: 0; color: var(--ink-muted); font: 400 14px/21px var(--font); }
        .main-agent-picker .main-agent-reassurance { margin-top: 4px; color: var(--ink-faint); font-size: 13px; }
        .main-agent-carousel { padding: 6px 0 4px; text-align: center; }
        .main-agent-stage { --avatar: 112px; --step-0: 0px; --step-1: 104px; --step-2: 170px; --step-3: 220px; --ease-slide: cubic-bezier(.22,1,.36,1); position: relative; height: var(--avatar); margin: 18px 0 14px; overflow: hidden; }
        .main-agent-slot { position: absolute; left: 50%; top: 0; width: var(--avatar); height: var(--avatar); margin-left: calc(var(--avatar) / -2); padding: 0; border: 0; border-radius: 50%; background: transparent; cursor: pointer; transform: translateX(var(--x)); transition: transform 560ms var(--ease-slide), opacity 420ms var(--ease-slide); will-change: transform; }
        .main-agent-avatar { display: grid; place-items: center; width: 100%; height: 100%; border-radius: 50%; overflow: hidden; background: var(--sunken); color: var(--ink); font-size: calc(var(--avatar) * .5); font-weight: 600; transition: transform 560ms var(--ease-slide), opacity 420ms var(--ease-slide); }
        .main-agent-avatar img { width: 100%; height: 100%; object-fit: cover; }
        .main-agent-slot[data-depth="0"] { z-index: 3; cursor: default; }
        .main-agent-slot[data-depth="1"] { z-index: 2; }
        .main-agent-slot[data-depth="1"] .main-agent-avatar { transform: scale(.5); opacity: .55; }
        .main-agent-slot[data-depth="1"]:hover .main-agent-avatar { opacity: .85; }
        .main-agent-slot[data-depth="2"] { z-index: 1; pointer-events: none; }
        .main-agent-slot[data-depth="2"] .main-agent-avatar { transform: scale(.32); opacity: .3; }
        .main-agent-slot[data-depth="3"] { opacity: 0; pointer-events: none; }
        .main-agent-slot[data-depth="3"] .main-agent-avatar { transform: scale(.2); }
        .main-agent-focus { min-width: 0; }
        .main-agent-copy { animation: main-agent-copy 360ms var(--ease-slide, ease-out); }
        .main-agent-focus h3 { margin: 0; font: 600 17px/24px var(--font); overflow-wrap: anywhere; }
        .main-agent-focus p { margin: 2px 0 0; min-height: 20px; color: var(--ink-muted); font: 400 14px/20px var(--font); }
        .main-agent-copy > .main-agent-role { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .main-agent-navigation { display: inline-flex; align-items: center; gap: 8px; margin-top: 12px; color: var(--ink-faint); font: 400 12px/16px var(--font); font-variant-numeric: tabular-nums; }
        .main-agent-navigation button { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--r-md); background: transparent; color: var(--ink-muted); cursor: pointer; }
        .main-agent-navigation button:hover:not(:disabled) { background: var(--hover); color: var(--ink); }
        .main-agent-navigation .lucide { width: 16px; height: 16px; }
        .main-agent-picker .ui-modal__footer { display: flex; flex-direction: column; align-items: stretch; gap: 8px; }
        .main-agent-picker .ui-modal__footer .ui-button { justify-content: center; width: 100%; height: 36px; }
        .main-agent-later { align-self: center; height: 32px; padding: 0 8px; border: 0; border-radius: var(--r-md); background: transparent; color: var(--ink-muted); font: 500 13px/18px var(--font); cursor: pointer; }
        .main-agent-later:hover:not(:disabled) { background: var(--hover); color: var(--ink); }
        .main-agent-picker button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
        .main-agent-picker button:disabled { cursor: wait; opacity: .5; }
        @keyframes main-agent-copy { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
        @media (max-width: 760px) {
          .main-agent-stage { --step-1: 96px; }
          .main-agent-slot[data-depth="2"], .main-agent-slot[data-depth="3"] { display: none; }
        }
        @media (prefers-reduced-motion: reduce) { .main-agent-copy { animation: none; } .main-agent-slot, .main-agent-avatar { transition: none; } }
      `}</style>
    </div>
  );
}
