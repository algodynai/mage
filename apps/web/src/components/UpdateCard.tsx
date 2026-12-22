import { Show, createEffect, createSignal, onMount } from "solid-js";
import { fetchAgents } from "../api";
import {
  cancelAppUpdate,
  closeUpdateCard,
  deferAppUpdate,
  describeWaiting,
  formatMegabytes,
  initDesktopUpdate,
  isUpdateFailurePhase,
  moveAppToApplications,
  openUpdateReleaseNotes,
  restartNowForUpdate,
  startAppUpdate,
  updateCardVisible,
  updateState,
  type UpdateState,
} from "../lib/desktop-update";
import { Button } from "./ui/Button";
import { Icon } from "./ui/Icon";
import "./ui/Loading.css";
import "./UpdateCard.css";

function ReleaseNotesLink() {
  return (
    <button type="button" class="update-card-link" onClick={openUpdateReleaseNotes}>
      What's new
    </button>
  );
}

function CardContent(props: { state: UpdateState; agentName: (id: string) => string }) {
  const s = () => props.state;
  const version = () => s().version ?? s().current;
  const current = () => s().current;

  const progressPct = () => {
    const p = s().progress;
    if (!p || p.total <= 0) return 0;
    return Math.min(100, Math.max(0, (p.done / p.total) * 100));
  };

  return (
    <>
      <Show when={s().phase === "available"}>
        <h2 class="update-card-title">Mage {version()} is available</h2>
        <p class="update-card-text">
          You have {current()}. Mage restarts to finish the update. <ReleaseNotesLink />
        </p>
        <div class="update-card-actions">
          <Button variant="primary" size="md" onClick={() => void startAppUpdate()}>Update and restart</Button>
          <Button variant="secondary" size="md" onClick={() => void deferAppUpdate()}>Later</Button>
        </div>
      </Show>

      <Show when={s().phase === "downloading"}>
        <h2 class="update-card-title">Downloading Mage {version()}</h2>
        <div class="update-card-bar" aria-hidden="true">
          <span class="update-card-bar-fill" style={{ width: `${progressPct()}%` }} />
        </div>
        <p class="update-card-text">
          <Show
            when={(s().progress?.total ?? 0) > 0}
            fallback="Preparing download. Keep working, Mage restarts when it's ready."
          >
            <span class="update-card-num">{formatMegabytes(s().progress!.done)}</span>
            {" of "}
            <span class="update-card-num">{formatMegabytes(s().progress!.total)}</span>
            {" MB. Keep working, Mage restarts when it's ready."}
          </Show>
        </p>
        <div class="update-card-actions">
          <Button variant="secondary" size="md" onClick={() => void cancelAppUpdate()}>Cancel</Button>
        </div>
      </Show>

      <Show when={s().phase === "verifying"}>
        <h2 class="update-card-title"><span class="ui-loading__text">Checking the download…</span></h2>
        <p class="update-card-text">Mage restarts next.</p>
      </Show>

      <Show when={s().phase === "waiting"}>
        {(() => {
          const copy = () => describeWaiting(s().waitingFor, props.agentName);
          return (
            <>
              <h2 class="update-card-title">{copy().title}</h2>
              <p class="update-card-text">{copy().body}</p>
              <div class="update-card-actions">
                <Button variant="secondary" size="md" onClick={() => void restartNowForUpdate()}>Restart now</Button>
                <Button variant="secondary" size="md" onClick={() => void deferAppUpdate()}>Later</Button>
              </div>
            </>
          );
        })()}
      </Show>

      <Show when={s().phase === "updated"}>
        <div class="update-card-head">
          <Icon name="check" class="update-card-icon update-card-icon--ok" aria-hidden="true" />
          <div class="update-card-copy">
            <h2 class="update-card-title">Mage is now {version()}</h2>
            <p class="update-card-text"><ReleaseNotesLink /></p>
          </div>
          <button type="button" class="update-card-close" aria-label="Close" onClick={() => void closeUpdateCard()}>
            <Icon name="x" size={16} aria-hidden="true" />
          </button>
        </div>
      </Show>

      <Show when={s().phase === "downloadFailed"}>
        <div class="update-card-head">
          <Icon name="triangle-alert" class="update-card-icon" aria-hidden="true" />
          <div class="update-card-copy">
            <h2 class="update-card-title">The download stopped</h2>
            <p class="update-card-text">Check your connection. You can keep using {current()}.</p>
          </div>
        </div>
        <div class="update-card-actions">
          <Button variant="primary" size="md" onClick={() => void startAppUpdate()}>Try again</Button>
          <Button variant="secondary" size="md" onClick={() => void deferAppUpdate()}>Later</Button>
        </div>
      </Show>

      <Show when={s().phase === "damaged"}>
        <div class="update-card-head">
          <Icon name="triangle-alert" class="update-card-icon" aria-hidden="true" />
          <div class="update-card-copy">
            <h2 class="update-card-title">The download is damaged</h2>
            <p class="update-card-text">Mage didn't install it. You can keep using {current()}.</p>
          </div>
        </div>
        <div class="update-card-actions">
          <Button variant="primary" size="md" onClick={() => void startAppUpdate()}>Download again</Button>
          <Button variant="secondary" size="md" onClick={() => void deferAppUpdate()}>Later</Button>
        </div>
      </Show>

      <Show when={s().phase === "installFailed"}>
        <div class="update-card-head">
          <Icon name="triangle-alert" class="update-card-icon" aria-hidden="true" />
          <div class="update-card-copy">
            <h2 class="update-card-title">Mage {version()} didn't install</h2>
            <p class="update-card-text">You're back on {current()}. Your chats and settings are unchanged.</p>
          </div>
        </div>
        <div class="update-card-actions">
          <Button variant="primary" size="md" onClick={() => void startAppUpdate()}>Try again</Button>
          <Button variant="secondary" size="md" onClick={() => void deferAppUpdate()}>Later</Button>
        </div>
      </Show>

      <Show when={s().phase === "notInApplications"}>
        <div class="update-card-head">
          <Icon name="triangle-alert" class="update-card-icon" aria-hidden="true" />
          <div class="update-card-copy">
            <h2 class="update-card-title">Move Mage to Applications</h2>
            <p class="update-card-text">Mage can't update from the disk image. Moving it restarts Mage.</p>
          </div>
        </div>
        <div class="update-card-actions">
          <Button variant="primary" size="md" onClick={() => void moveAppToApplications()}>Move and restart</Button>
          <Button variant="secondary" size="md" onClick={() => void deferAppUpdate()}>Later</Button>
        </div>
      </Show>
    </>
  );
}

export function UpdateCard() {
  const [agentNames, setAgentNames] = createSignal<Record<string, string>>({});
  let loadedNames = false;

  onMount(() => {
    initDesktopUpdate();
  });

  createEffect(() => {
    if (updateState()?.phase !== "waiting" || loadedNames) return;
    loadedNames = true;
    void fetchAgents()
      .then((list) => {
        const next: Record<string, string> = {};
        for (const agent of list) next[agent.id] = agent.name;
        setAgentNames(next);
      })
      .catch(() => {
        loadedNames = false;
      });
  });

  const agentName = (id: string) => agentNames()[id] ?? id;

  return (
    <Show when={updateCardVisible() && updateState()}>
      {(state) => (
        <aside
          class="update-card"
          role={isUpdateFailurePhase(state().phase) ? "alert" : "status"}
          aria-live={isUpdateFailurePhase(state().phase) ? "assertive" : "polite"}
        >
          <CardContent state={state()} agentName={agentName} />
        </aside>
      )}
    </Show>
  );
}
