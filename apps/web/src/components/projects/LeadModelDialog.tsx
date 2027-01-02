/* Model & thinking of an open project. The change applies from the next message. */
import { createSignal } from "solid-js";
import type { LeadModel } from "@mage/shared/types";
import type { GatewayName } from "../../api/gateway";
import { changeLeadModel, Refused } from "../../api/new-project";
import { modelKey } from "../../desktop-setup/api";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { LeadModelFields } from "./LeadModelFields";

const same = (a: LeadModel, b: LeadModel) =>
  a.thinking === b.thinking && (a.model && modelKey(a.model)) === (b.model && modelKey(b.model));

export function LeadModelDialog(props: {
  gateway: GatewayName;
  lead: string;
  leadName: string;
  projectId: string;
  /** The setting at the open. A later change of another tab does not move the fields: the last save wins. */
  saved?: LeadModel;
  onClose(): void;
  onSaved(): void;
}) {
  const saved = props.saved ?? {};
  const [choice, setChoice] = createSignal<LeadModel>(saved);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal("");
  async function save() {
    const next = choice();
    setSaving(true);
    setError("");
    try {
      await changeLeadModel(props.gateway, props.projectId, Object.keys(next).length ? next : null);
      props.onSaved();
    } catch (reason) {
      setError(reason instanceof Refused && reason.message ? reason.message : `${props.gateway ?? "Mage"} did not answer. Try again.`);
      setSaving(false);
    }
  }
  return <Modal sheet title="Model & thinking" class="lead-model-dialog" onClose={props.onClose}
    dismissible={!saving()} error={error()} footer={<>
    <Button size="lg" disabled={saving()} onClick={props.onClose}>Cancel</Button>
    <Button size="lg" variant="primary" disabled={saving() || same(choice(), saved)} loading={saving()} onClick={() => void save()}>Save</Button>
  </>}>
    <p class="lead-model-lede">Applies from the next message.</p>
    <LeadModelFields gateway={props.gateway} lead={props.lead} leadName={props.leadName} value={choice()} disabled={saving()} onChange={setChoice} />
  </Modal>;
}
