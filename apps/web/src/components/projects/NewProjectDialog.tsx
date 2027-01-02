/* New → New project. One dialog for the New menu and for Add on a group page. */
import { createResource, createSignal, createUniqueId, For, Show } from "solid-js";
import type { LeadModel } from "@mage/shared/types";
import { createProject, fetchNewProject, NoAnswer, Refused } from "../../api/new-project";
import { fetchFolderListing } from "../../api/folders";
import { qualifiedAgentId, type GatewayName } from "../../api/gateway";
import { knownAgents, loadAgents } from "../../lib/agent-list";
import { gatewayAgents } from "../../lib/room-agents";
import { RoomAgentAvatar } from "../rooms/RoomAgentAvatar";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { Select } from "../ui/Select";
import { FolderBox, folderName } from "./Folder";
import { FolderPicker } from "./FolderPicker";
import { LeadModelFields } from "./LeadModelFields";
import "./NewProjectDialog.css";

const LEAD = "project-lead";

export function NewProjectDialog(props: {
  /** This computer (`undefined`) comes first. The list does not change while the dialog is open. */
  gateways: GatewayName[];
  onClose(): void;
  onCreate(agentId: string, threadId: string): Promise<void>;
}) {
  const id = createUniqueId();
  const [name, setName] = createSignal("");
  const [picked, setPicked] = createSignal<{ gateway: GatewayName } | undefined>(props.gateways.length > 1 ? undefined : { gateway: props.gateways[0] });
  const [chosenLead, setChosenLead] = createSignal<string>();
  /** What the person set for the Lead. Empty, the project follows the Lead. */
  const [leadModel, setLeadModel] = createSignal<LeadModel>({});
  const [error, setError] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [nameInput, setNameInput] = createSignal<HTMLInputElement>();
  /** Each gateway keeps its own folder, so a folder never goes to another one. */
  const [folders, setFolders] = createSignal(new Map<GatewayName, string>());
  const [choosing, setChoosing] = createSignal(false);
  const gatewayName = () => picked()?.gateway ?? "Mage";

  // The source is a new object at each choice, so a late answer of another gateway is ignored.
  const [answer, { refetch }] = createResource(picked, async ({ gateway }) => {
    try {
      const options = await fetchNewProject(gateway);
      return { gateway, options };
    } catch (reason) {
      return { gateway, problem: reason instanceof NoAnswer ? { away: true as const } : {
        away: false as const,
        text: reason instanceof Refused && reason.message ? reason.message : `You can't start a project on ${gateway ?? "this computer"}.`,
      } };
    }
  });
  function pick(gateway: GatewayName) {
    setPicked({ gateway });
    setChosenLead(undefined);
    setLeadModel({});
    setError("");
  }
  // The faces only. Read after the options, because that read can set up Project Lead. The form does not wait.
  const [agents] = createResource(() => answer.latest?.options, () => loadAgents().catch(() => knownAgents() ?? []));
  const faces = () => agents.latest ?? knownAgents() ?? [];
  const current = () => answer.loading || answer()?.gateway !== picked()?.gateway ? undefined : answer();
  const options = () => current()?.options;
  /** Before a gateway is picked, the field shows the default, as the mockup does. */
  const offeredLeads = () => picked() ? options()?.leads ?? [] : [{ id: LEAD, name: "Project Lead" }];
  const leads = () => offeredLeads().map(({ id: raw, name: label }) => {
    const known = gatewayAgents(picked()?.gateway, faces()).find((agent) => agent.id === raw);
    const wireId = qualifiedAgentId(raw, picked()?.gateway);
    return { value: raw, label, icon: <RoomAgentAvatar agent={{ wireId, avatar: known?.avatar }} size={22} /> };
  });
  const lead = () => {
    const offered = offeredLeads();
    return offered.find((item) => item.id === chosenLead())?.id ?? offered.find((item) => item.id === LEAD)?.id;
  };
  /** Another Lead starts with its own setting. */
  function chooseLead(next: string) {
    if (next !== lead()) setLeadModel({});
    setChosenLead(next);
  }
  const folder = () => picked() && folders().get(picked()!.gateway);
  function setFolder(path: string | undefined) {
    const next = new Map(folders());
    if (path === undefined) next.delete(picked()!.gateway);
    else next.set(picked()!.gateway, path);
    setFolders(next);
    if (path !== undefined && !name().trim()) setName(folderName(path).slice(0, 120));
  }
  // The line below the chosen folder. While it loads, after an error and with a problem, there is none.
  const chosenFolder = () => options()?.chooseFolder && folder() ? { gateway: picked()!.gateway, path: folder()! } : undefined;
  const [facts] = createResource(chosenFolder, async ({ gateway, path }) =>
    ({ gateway, path, listing: await fetchFolderListing(gateway, "/api/projects/folders", path, AbortSignal.timeout(15_000)).catch(() => undefined) }));
  function folderLine() {
    const answer = facts.loading ? undefined : facts();
    const listing = answer && answer.gateway === picked()?.gateway && answer.path === folder() ? answer.listing : undefined;
    if (!listing || listing.problem) return "";
    if (!listing.found) return "New folder. Mage makes it with the project.";
    if (listing.project) return `${listing.project} works in this folder too.`;
    if (listing.git) return listing.git.branch ? `Git repo, on ${listing.git.branch}.` : "Git repo.";
    return "Not a Git repo, so workers can’t open PRs from here.";
  }
  const linked = () => props.gateways.length > 1 || props.gateways[0] !== undefined;
  const folderLabel = () => !linked() || !picked() ? "Folder" : `Folder on ${picked()!.gateway ?? "this computer"}`;
  const ready = () => !!name().trim() && !!picked() && !!lead() && !saving();

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const target = picked();
    const chosen = lead();
    if (!ready() || !target || !chosen) return;
    setSaving(true);
    setError("");
    try {
      const project = await createProject(target.gateway, {
        title: name().trim(), lead: chosen, ...(options()?.chooseFolder && folder() && { folder: folder() }),
        // An older gateway refuses a create with an unknown field.
        ...(Object.keys(leadModel()).length && { leadModel: leadModel() }),
      });
      await props.onCreate(qualifiedAgentId(project.leadAgentId, target.gateway), project.threadId);
    } catch (reason) {
      setError(reason instanceof NoAnswer ? `${gatewayName()} did not answer. The project can still appear in the sidebar.`
        : reason instanceof Refused && reason.message ? reason.message : `${gatewayName()} could not create the project.`);
      setSaving(false);
    }
  }

  // Back from the picker on a touch screen, the folder box takes the focus. A focused name field opens the keyboard.
  let form: HTMLFormElement | undefined;
  let chose = false;
  const firstField = () => chose && window.matchMedia?.("(pointer: coarse)").matches ? form?.querySelector<HTMLElement>(".projects-folder-choose") ?? undefined : nameInput();

  // The form is away while the picker is open, so Escape closes only that one. The values stay here.
  return <Show when={!choosing()} fallback={
    <FolderPicker gateway={picked()!.gateway} endpoint="/api/projects/folders" title="Choose a folder" folder={folder()} optional
      choose={setFolder} onClose={() => setChoosing(false)} />
  }><Modal sheet title="New project" class="new-project-dialog" initialFocus={firstField} onClose={props.onClose}
    dismissible={!saving()} footer={<>
      <Button size="lg" disabled={saving()} onClick={props.onClose}>Cancel</Button>
      <Button size="lg" variant="primary" type="submit" form={id} disabled={!ready()} loading={saving()}>Create project</Button>
    </>}>
    <form ref={form} id={id} class="np" onSubmit={(event) => void submit(event)}>
      <Show when={error()}><p role="alert" class="np-error">{error()}</p></Show>
      <div>
        <label class="np-label" for={`${id}-name`}>Name</label>
        <input ref={setNameInput} data-1p-ignore id={`${id}-name`} class="np-input" maxLength={120} value={name()} disabled={saving()}
          autocomplete="off" onInput={(event) => setName(event.currentTarget.value)} />
        <Show when={options()?.chooseFolder === false}>
          <p class="np-help">The project gets its own folder for its files.</p>
        </Show>
      </div>
      <Show when={linked()}>
        <fieldset class="np-field">
          <legend class="np-label">Gateway</legend>
          <div class="np-gateways">
            <For each={props.gateways}>{(gateway) => <label class="np-gateway">
              <input type="radio" name={`${id}-gateway`} checked={!!picked() && picked()!.gateway === gateway} disabled={saving()}
                onChange={() => pick(gateway)} />
              <Icon name={gateway === undefined ? "laptop" : "server"} aria-hidden="true" />
              <span>{gateway ?? "This computer"}</span>
              <Icon name="check" class="np-check" aria-hidden="true" />
            </label>}</For>
          </div>
          <Show when={picked()}>{(chosen) => <p class="np-help">
            The project {chosen().gateway === undefined ? "pauses" : "keeps running"} when this computer sleeps.
          </p>}</Show>
        </fieldset>
      </Show>
      <Show when={current()?.problem} fallback={<>
        <Show when={!picked() || options()?.chooseFolder}>
          <div>
            <span class="np-label">{folderLabel()} <i>(optional)</i></span>
            <div class="np-folder">
              <FolderBox folder={folder()} changeLabel={`Change folder, now ${folder()}`} describedBy={`${id}-folder`}
                disabled={!picked() || saving()} onChoose={() => { chose = true; setChoosing(true); }} />
              <Show when={folder()}>
                <button type="button" class="np-remove" aria-label="Remove folder" disabled={saving()} onClick={() => setFolder(undefined)}>
                  <Icon name="x" aria-hidden="true" />
                </button>
              </Show>
            </div>
            <p id={`${id}-folder`} class="np-help">
              {folder() ? folderLine() : picked() ? "The code or documents the workers will use. Leave it empty if there are none." : "Pick a gateway first."}
            </p>
          </div>
        </Show>
        <div>
          <span class="np-label">Who leads it</span>
          <Show when={!answer.loading || !picked()} fallback={<p class="np-loading" role="status">Loading…</p>}>
            <Show when={!options() || options()!.leads.length} fallback={
              <p class="np-help">No agent can lead your project yet. Ask a superadmin for help.</p>
            }>
              <Select aria-label="Who leads it" options={leads()} value={lead()} onChange={chooseLead}
                disabled={!options() || saving()} placeholder="Choose a lead" />
            </Show>
          </Show>
        </div>
        <Show when={options() && lead()}>
          <LeadModelFields gateway={picked()!.gateway} lead={lead()!} leadName={offeredLeads().find((item) => item.id === lead())!.name}
            value={leadModel()} disabled={saving()} onChange={setLeadModel} />
        </Show>
      </>}>{(problem) => <div class="np-problem" role="alert">
        <Show when={problem().away} fallback={<p>{(problem() as { text: string }).text}</p>}>
          <p>{gatewayName()} isn't answering. Check that it's awake and online.</p>
          <Button onClick={() => void refetch()}>Try again</Button>
        </Show>
      </div>}</Show>
    </form>
  </Modal></Show>;
}
