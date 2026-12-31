import { Navigate } from "@solidjs/router";
import { Show, createSignal, createUniqueId, type Accessor } from "solid-js";
import type { GatewayName } from "../../api/gateway";
import { saveProjectsSettings, type ProjectsSettingsData } from "../../api/projects-settings";
import { PermissionRow, permissionRank, SettingsPage, SettingsSection, type PermissionLevel } from "../../components/settings";
import { Button } from "../../components/ui/Button";
import { Icon } from "../../components/ui/Icon";
import { Modal } from "../../components/ui/Modal";
import { Notice } from "../../components/ui/Notice";
import { Skeleton } from "../../components/ui/Skeleton";
import { createCachedRead } from "../../lib/cached-read";
import { projectsSettingsQuery } from "../../lib/page-reads";
import type { Requester } from "../../lib/requester";
import { adminHref, isPageOff } from "../../lib/settings-nav";
import { AdminGatewayVisit, useAdminGateway } from "./AdminGatewayVisit";
import "./ProjectsSettings.css";

const useLines: Record<PermissionLevel, string> = {
  off: "Nobody can open or start projects. Their files stay where they are.",
  superadmin: "Only superadmins use Projects.",
  admin: "Admins and superadmins use Projects.",
  anyone: "Every approved user can start projects and sees only their own.",
};

const chooseFolderLines: Record<PermissionLevel, string> = {
  off: "Nobody can choose a folder. Each new project gets one in the Projects folder.",
  superadmin: "Only superadmins can look through the folders on this gateway.",
  admin: "Admins and superadmins can look through the folders on this gateway.",
  anyone: "Every approved user can look through the folders on this gateway.",
};

const lower = (a: PermissionLevel, b: PermissionLevel) => permissionRank[a] < permissionRank[b] ? a : b;

export default function ProjectsSettings() {
  const gateway = useAdminGateway();
  return <SettingsPage account title="Projects" lead="Who can use projects on this gateway, and which folders they can reach.">
    <AdminGatewayVisit gateway={gateway} superadmin>
      {(visit) => <SettingsUnlessOff gateway={visit.gateway} requester={visit.requester} />}
    </AdminGatewayVisit>
  </SettingsPage>;
}

/** A gateway with the feature off has its Features page instead. A read of the capabilities that failed sends nobody away. */
function SettingsUnlessOff(props: { gateway: GatewayName; requester: Accessor<Requester> }) {
  const off = () => !props.requester().unknown && isPageOff("projects", props.requester().isExtensionEnabled);
  return <Show when={!off()} fallback={<Navigate href={adminHref("features", props.gateway)} />}>
    <Settings gateway={props.gateway} />
  </Show>;
}

function Settings(props: { gateway: GatewayName }) {
  const settings = createCachedRead(() => projectsSettingsQuery(props.gateway));
  async function save(change: Parameters<typeof saveProjectsSettings>[0]) {
    const saved = await saveProjectsSettings(change, props.gateway);
    settings.mutate(() => saved);
  }
  return <>
    <Show when={settings.loading() && !settings.data()}><Skeleton rows={3} label="Loading" /></Show>
    <Show when={settings.error()}>
      <Notice onAction={() => void settings.refetch()}>Couldn't load project settings.</Notice>
    </Show>
    <Show when={settings.data()}>{(current) => <>
      <SettingsSection title="Permissions">
        <PermissionRow title="Who can use Projects" description="Applies to the Projects page and to New project."
          value={current().use} levelLine={(level) => useLines[level]} save={(use) => save({ use })} />
        <PermissionRow title="Who can choose any folder" description="They can start a project in a folder that already exists, such as a repo."
          value={current().chooseFolder} disabled={current().use === "off"} save={(chooseFolder) => save({ chooseFolder })}
          levelLine={(level) => current().use === "off" ? "Nobody uses Projects now." : chooseFolderLines[lower(level, current().use)]} />
      </SettingsSection>
      <ProjectsFolder settings={current()} choose={(projectsFolder) => save({ projectsFolder })} />
    </>}</Show>
  </>;
}

/** The people who can use Projects and cannot choose a folder, so they depend on the Projects folder. */
function blocked({ use, chooseFolder }: ProjectsSettingsData) {
  if (permissionRank[chooseFolder] >= permissionRank[use]) return undefined;
  if (chooseFolder === "off") return "Everyone";
  if (chooseFolder === "admin") return "Team members";
  return use === "admin" ? "Admins" : "Admins and team members";
}

function ProjectsFolder(props: { settings: ProjectsSettingsData; choose(path: string): Promise<void> }) {
  const noteId = createUniqueId();
  const [choosing, setChoosing] = createSignal(false);
  const short = () => props.settings.projectsFolderShort ?? props.settings.projectsFolder;
  return <SettingsSection title="Projects folder"
    help="People who can’t choose a folder get a new one in here for each project. They can’t reach anything outside it.">
    <Show when={short()} fallback={<>
      <button type="button" class="projects-folder-choose" aria-describedby={noteId} onClick={() => setChoosing(true)}>
        <Icon name="folder" aria-hidden="true" />Choose a folder<Icon name="chevron-right" aria-hidden="true" />
      </button>
      <p id={noteId} class="projects-folder-note" classList={{ "projects-folder-note--warning": !!blocked(props.settings) }} aria-live="polite">
        <Show when={blocked(props.settings)} fallback="Not needed yet. Everyone who uses Projects can choose a folder.">
          {(who) => <><Icon name="triangle-alert" aria-hidden="true" /><span>{who()} can’t start projects until you choose one.</span></>}
        </Show>
      </p>
    </>}>{(folder) => <>
      <button type="button" class="projects-folder-choose projects-folder-chosen" aria-describedby={noteId}
        aria-label={`Change the Projects folder, now ${folder()}`} onClick={() => setChoosing(true)}>
        <Icon name="folder" aria-hidden="true" />
        <span class="projects-folder-names">
          <span class="projects-folder-name">{folder().split("/").filter(Boolean).pop() ?? folder()}</span>
          <span class="projects-folder-path">{folder()}</span>
        </span>
        <span class="projects-folder-change">Change</span>
      </button>
      <p id={noteId} class="projects-folder-note">
        A project called Pricing page, started by Maria, goes in <span class="projects-folder-example">{folder().replace(/\/$/, "")}/maria/pricing-page</span>. If you change the folder, existing projects stay where they are.
      </p>
    </>}</Show>
    <Show when={choosing()}>
      <ProjectsFolderDialog folder={props.settings.projectsFolder} choose={props.choose} onClose={() => setChoosing(false)} />
    </Show>
  </SettingsSection>;
}

function ProjectsFolderDialog(props: { folder?: string; choose(path: string): Promise<void>; onClose(): void }) {
  const id = createUniqueId();
  const [path, setPath] = createSignal(props.folder ?? "");
  const [error, setError] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [input, setInput] = createSignal<HTMLInputElement>();

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (saving() || !path().trim()) return;
    setError("");
    setSaving(true);
    try {
      await props.choose(path().trim());
      props.onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return <Modal sheet title="Choose the Projects folder" initialFocus={input()} onClose={props.onClose} dismissible={!saving()}
    footer={<>
      <Button size="md" disabled={saving()} onClick={props.onClose}>Cancel</Button>
      <Button size="md" variant="primary" type="submit" form={id} disabled={saving() || !path().trim()} loading={saving()}>Use this folder</Button>
    </>}>
    <form id={id} class="projects-folder-form" onSubmit={(event) => void submit(event)}>
      <label for={`${id}-path`}>Folder path</label>
      <input ref={setInput} id={`${id}-path`} class="setting-input" value={path()} disabled={saving()} spellcheck={false} autocapitalize="off"
        onInput={(event) => { setPath(event.currentTarget.value); setError(""); }}
        aria-invalid={!!error() || undefined} aria-describedby={error() ? `${id}-error` : undefined} />
      <Show when={error()}><p id={`${id}-error`} role="alert">{error()}</p></Show>
    </form>
  </Modal>;
}
