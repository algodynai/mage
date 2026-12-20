import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { fetchSkillVersions, restoreSkillVersion, type SkillRow } from "../api/skills";
import type { GatewayName } from "../api/gateway";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { formatSkillDate } from "../lib/skill-page";
import "./RoomDialog.css";
import "./SkillVersionsDialog.css";

/**
 * The dialog belongs to one skill of one gateway. It reads both once, and the page mounts a new dialog for each
 * skill and visit. A restore that ends after the dialog closed changes nothing and refreshes nothing.
 */
export function SkillVersionsDialog(props: { skill: SkillRow; gateway?: GatewayName; onClose: () => void; onRestored: () => Promise<void> }) {
  const skillId = props.skill.id;
  const gateway = props.gateway;
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const [versions, { refetch }] = createResource(() => skillId, (id) => fetchSkillVersions(id, gateway));
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  // After an uncertain restore the remote may hold the new content although the answer failed. The restore buttons stay off
  // until a read of the same skill and gateway works, so no click repeats a restore against a stale list.
  const [unknown, setUnknown] = createSignal(false);
  // Each write has its own attempt number. A recovery of an older attempt changes nothing.
  let attempt = 0;
  const settle = async (mine: number) => {
    try { await refetch(); } catch { /* The error state of the resource tells the result. */ }
    if (disposed || mine !== attempt) return false;
    setUnknown(Boolean(versions.error));
    if (!versions.error) { try { await props.onRestored(); } catch { /* The page shows its own read error. */ } }
    return true;
  };
  const restore = async (versionId: string) => {
    if (unknown()) return;
    const mine = ++attempt;
    setBusy(true); setError("");
    let failed = false;
    try {
      await restoreSkillVersion(skillId, versionId, gateway);
      if (disposed || mine !== attempt) return;
      await refetch();
      if (!disposed && mine === attempt) await props.onRestored();
    }
    catch (cause) { failed = true; if (!disposed && mine === attempt) setError(cause instanceof Error ? cause.message : "Unable to restore version."); }
    if (failed && !disposed && mine === attempt) await settle(mine);
    if (!disposed && mine === attempt) setBusy(false);
  };
  const retryRead = async () => {
    const mine = ++attempt;
    setBusy(true);
    await settle(mine);
    if (!disposed && mine === attempt) setBusy(false);
  };
  const list = () => versions.error ? [] : versions()?.versions ?? [];
  const updated = () => formatSkillDate(props.skill.updatedAt);
  return <Modal title={`Versions of ${props.skill.name}`} class="room-dialog skill-versions-dialog" closeButton
    onClose={props.onClose} dismissible={!busy()} error={error()}
    footer={<Button aria-label="Close versions" disabled={busy()} onClick={props.onClose}>Close</Button>}>
    <p class="skill-versions-note">Restoring a version makes it the current one. The current content is kept as a version too.</p>
    <Show when={versions.loading}><p class="skill-dialog-status" role="status">Loading versions…</p></Show>
    <Show when={versions.error}><p class="skill-dialog-status" role="alert">Unable to load versions. <button type="button" class="skill-dialog-link" onClick={() => void retryRead()}>Retry</button></p></Show>
    <Show when={!versions.loading && !versions.error}>
      <div class="skill-versions">
        <div class="skill-version skill-version--current">
          <div class="skill-version__head"><strong>Version {list().length + 1}</strong><span class="skill-version__current">Current</span></div>
          <Show when={updated()}>{(date) => <span class="skill-version__date">{date()}</span>}</Show>
        </div>
        <For each={list()}>{(version, index) => {
          const number = () => list().length - index();
          return <div class="skill-version">
            <div class="skill-version__head"><strong>Version {number()}</strong></div>
            <span class="skill-version__date">{formatSkillDate(version.createdAt)}</span>
            <Button class="skill-version__restore" size="sm" disabled={busy() || unknown()} aria-label={`Restore version ${number()}`} onClick={() => void restore(version.id)}>Restore</Button>
          </div>;
        }}</For>
      </div>
    </Show>
  </Modal>;
}
