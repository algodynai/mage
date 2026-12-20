import { Icon } from "../components/ui/Icon";
import { For, Show, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, useContext } from "solid-js";
import { A, useLocation, useNavigate, useParams } from "@solidjs/router";
import { isPiSdk } from "@mage/shared/types";
import { fetchSkills, fetchSkill, uploadSkill, fetchSkillRecipients, saveSkillShares, deleteSkill, skillPath, skillsPath, skillsCategory, skillsCategoryPath, SkillRequestError, type SkillRow, type SkillShare } from "../api/skills";
import { rawAgentId, type GatewayName } from "../api/gateway";
import { missingGatewayText, useGatewayChoice } from "../lib/gateway-choice";
import { useRequester } from "../lib/requester";
import { showToast } from "../lib/toast";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { DashboardAccessDialog } from "../components/DashboardAccessDialog";
import { SkillImportDialog } from "../components/SkillImportDialog";
import { SkillVersionsDialog } from "../components/SkillVersionsDialog";
import { renderMarkdown } from "../lib/markdown";
import { fetchMainAgentOptions } from "../api/main-agent";
import { fetchAgents } from "../api/agents";
import { startNewChat } from "../api/chat";
import type { Agent } from "../api/types";
import { Modal } from "../components/ui/Modal";
import { findSkillAgent, groupAgentSkills, skillAgentWireId, useSkillsSidebarState, type SkillAddAction } from "../lib/skills-sidebar";
import { SkillAgentAvatar } from "../components/SkillAgentAvatar";
import { createSkillAddMenu } from "../components/SkillAddMenu";
import { PageNavigationContext } from "../api/core";
import { fetchAgentSettings } from "../api/agent-management";
import { ActionMenu } from "../components/ui/ActionMenu";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { Skeleton } from "../components/ui/Skeleton";
import { AgentAvatarFill } from "../components/AgentAvatarFill";
import { PageHeader } from "../components/ui/PageHeader";
import "./SkillsList.css";
import { useSectionGateways } from "../lib/section-gateway";

// Show YAML front matter as a code block, not as Markdown headings.
const skillMarkdown = (text: string) => text.replace(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/, (_match, yaml: string) => "```yaml\n" + yaml + "\n```\n\n");

const CREATE_SKILL_PROMPT = "Help me create a skill. Let's start with you interviewing me to understand what the skill should do.";

/**
 * Skills of the local gateway, or of one linked gateway that the page names in `?gateway=`. A skill ID is opaque and
 * belongs to its gateway. The view below mounts again for each gateway and skill, so every dialog, draft, and attempt
 * belongs to one visit. A gateway that is not configured makes no call and never means Local.
 */
export function Skills() {
  const params = useParams<{ id?: string }>();
  const choice = useGatewayChoice();
  const sidebar = useSkillsSidebarState();
  const gateways = useSectionGateways();
  createEffect(() => gateways.remember("skills", choice.chosen()));
  createEffect(() => sidebar.publishGatewayNames(choice.names()));
  // The router keeps %3A etc. encoded, so the page decodes the ID once. A malformed escape makes no request at all.
  const decoded = createMemo<{ id?: string; malformed?: true }>(() => {
    if (!params.id) return {};
    try { return { id: decodeURIComponent(params.id) }; } catch { return { malformed: true }; }
  });
  const skillId = () => decoded().id;
  const visitKey = createMemo(() => (choice.ready() && !decoded().malformed ? JSON.stringify([choice.gateway() ?? null, skillId() ?? null]) : undefined));
  const missing = () => { const selection = choice.selection(); return selection.state === "missing" ? selection : undefined; };
  const location = useLocation();
  let page!: HTMLElement;
  createEffect(on(() => location.search, () => {
    const scroller = page.closest<HTMLElement>(".left-nav-main") ?? page;
    scroller.scrollTop = 0;
  }, { defer: true }));
  return <main ref={page} class="skills-page" classList={{ "skills-page--list": !params.id }}><div class="skills-shell">
    <Show when={missing()}>{(selection) => <Notice onAction={selection().reason === "failed" ? choice.retry : undefined}>{missingGatewayText(selection())}</Notice>}</Show>
    <Show when={decoded().malformed}><p class="skills-notice skills-notice--error" role="alert">The skill address is not valid.</p></Show>
    <Show when={choice.selection().state === "loading"}><Skeleton /></Show>
    <Show when={visitKey()} keyed>{(_visit) => <SkillsView gateway={choice.gateway()} id={skillId() || undefined} />}</Show>
  </div><style>{SKILLS_STYLES}</style></main>;
}

function SkillsView(props: { gateway?: GatewayName; id?: string }) {
  // One view is one visit: the gateway and the skill are fixed for its life. The requester of that gateway decides
  // what the page offers, and the gateway itself decides what it allows.
  const gateway = props.gateway;
  const skillId = props.id;
  const requester = useRequester(() => gateway);
  const multiUser = () => requester().multiUser;
  let disposed = false;
  onCleanup(() => { disposed = true; });
  const params = { id: skillId };
  const navigate = useNavigate();
  const location = useLocation();
  const sidebar = useSkillsSidebarState();
  const category = createMemo(() => skillsCategory(new URLSearchParams(location.search)));
  const view = () => category().view;
  const agentId = () => { const selected = category(); return selected.view === "agents" ? selected.agent : undefined; };
  const selectedAgent = () => findSkillAgent(agentGroups(), agentId(), gateway);
  const [skills, { refetch: refetchList }] = createResource(() => !params.id, () => fetchSkills(gateway));
  const [detail, { refetch: refetchDetail }] = createResource(() => params.id, (id) => fetchSkill(id, gateway));
  const preparingPage = useContext(PageNavigationContext);
  const listData = () => {
    // Let the shell keep the previous route while it prepares this one. On a
    // direct load, show the list skeleton without suspending the whole page.
    if (skills.state === "pending" && preparingPage?.()) return skills.latest;
    return skills.state === "ready" || skills.state === "refreshing" ? skills.latest : undefined;
  };
  const detailData = () => detail.error ? undefined : detail.latest;
  const agentGroups = createMemo(() => groupAgentSkills(listData()?.agent ?? []));
  const [agents] = createResource(
    () => !skillId || detailData()?.kind === "agent",
    async () => {
      const result = await fetchAgents().catch(() => undefined);
      return Array.isArray(result) ? result : undefined;
    },
  );
  const agentDirectory = () => agents.state === "ready" ? agents.latest : undefined;
  const agentWireId = () => {
    const id = agentId();
    return id && !skillId ? skillAgentWireId(id, gateway) : undefined;
  };
  const agentName = () => selectedAgent()?.name ?? directory().get(agentWireId() ?? "")?.name ?? agentId();
  const title = () => agentName() ?? (view() === "shared" ? "Shared with me" : view() === "agents" ? "Agent skills" : "Your skills");
  const [settings, { refetch: refetchSettings }] = createResource(agentWireId,
    (id) => fetchAgentSettings(rawAgentId(id, gateway), gateway)
      .then((result) => ({ id, skills: result.skills?.agent ?? [] }))
      .catch(() => undefined));
  const workspaceOff = createMemo(() => {
    const current = settings.state === "ready" || settings.state === "refreshing" ? settings.latest : undefined;
    return new Set(current?.id === agentWireId() ? current?.skills.filter((skill) => !skill.enabled).map((skill) => skill.id) : []);
  });
  const description = () => {
    const name = agentName();
    const wireId = agentWireId();
    if (name && wireId) return <>Everything {name} knows: skills in {name}’s workspace, and your skills you turned on for {name}. <A href={`/chat/${encodeURIComponent(wireId)}`} state={{ openPanel: "settings" }}>{name}’s settings</A> turn skills off.</>;
    if (view() === "shared") return "Skills other people shared with you. Turn one on for your agents from its page.";
    if (view() === "agents") return "Skills in each agent’s own workspace. Only that agent uses them.";
    return "Skills you made, uploaded or imported. Turn one on for an agent from its page.";
  };
  createEffect(() => {
    const groups = listData();
    if (groups) sidebar.publishList(gateway, groups);
  });
  createEffect(() => {
    const skill = detailData();
    if (skill) sidebar.publishDetail(gateway, skill);
  });
  createEffect(() => {
    const directory = agentDirectory();
    if (directory) sidebar.publishAgents(directory);
  });
  if (skillId) onCleanup(() => sidebar.clearDetail(gateway, skillId));
  const refetch = () => Promise.all([refetchList(), refetchDetail()]);
  // A read that failed because the peer has no alias gets the upgrade message. Other read failures keep the generic text.
  const readFailure = () => {
    const failure = detail.error ?? skills.error;
    return failure instanceof SkillRequestError && failure.code === "remote_skill_route_unsupported" ? failure.message : undefined;
  };
  // After an uncertain write the remote may hold the change although the answer failed. Every control stays off until a
  // read of the same gateway works, so no later write starts from an old list.
  const [unknown, setUnknown] = createSignal(false);
  const settle = async () => {
    try { await refetch(); } catch { /* The error state of the resources tells the result. */ }
    if (!disposed) setUnknown(Boolean(skills.error || detail.error));
  };
  // Reads the shares of one skill from its own gateway. The share dialog uses it to recover after a failed save.
  const reloadShares = async (id: string): Promise<SkillShare[]> => {
    const list = await fetchSkills(gateway);
    const row = [...list.mine, ...list.sharedWithMe].find((item) => item.id === id);
    if (!row) throw new Error("The skill is not in the list.");
    if (!disposed) void refetch().catch(() => undefined);
    return row.shares ?? [];
  };
  const retry = async () => {
    if (busy()) return;
    setBusy("read");
    if (gateway !== undefined && (!requester().ready || requester().unknown)) requester().retry();
    await Promise.all([settle(), refetchSettings()]);
    if (!disposed) setBusy(undefined);
  };
  onMount(() => {
    let refreshing = false;
    const refresh = () => {
      if (refreshing || disposed || unknown()) return;
      refreshing = true;
      void refetch().catch(() => undefined).finally(() => { refreshing = false; });
    };
    const timer = window.setInterval(refresh, 4_000);
    const focus = () => { refresh(); if (agentWireId()) void refetchSettings(); };
    window.addEventListener("focus", focus);
    onCleanup(() => { window.clearInterval(timer); window.removeEventListener("focus", focus); });
  });
  const [search, setSearch] = createSignal("");
  let searchInput: HTMLInputElement | undefined;
  const clearSearch = () => { setSearch(""); searchInput?.focus(); };
  createEffect(on(() => [view(), agentId()], () => setSearch(""), { defer: true }));
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal<string>();
  const [openActions, setOpenActions] = createSignal<string>();
  const [replacement, setReplacement] = createSignal<{ id: string; files: File[]; folder: boolean }>();
  const [replaceTarget, setReplaceTarget] = createSignal<string>();
  const [choosingReplacement, setChoosingReplacement] = createSignal<SkillRow>();
  const [managing, setManaging] = createSignal<SkillRow>();
  const [importing, setImporting] = createSignal(false);
  const [versions, setVersions] = createSignal<SkillRow>();
  const [deleting, setDeleting] = createSignal<SkillRow>();
  const [createAgents, setCreateAgents] = createSignal<Agent[]>();
  let zipInput: HTMLInputElement | undefined;
  if (skillId) onMount(() => {
    const closeMenus = (event: Event) => {
      const target = event.target as Element;
      if (openActions() && !target.closest?.(".skill-actions")) setOpenActions(undefined);
    };
    document.addEventListener("pointerdown", closeMenus);
    onCleanup(() => document.removeEventListener("pointerdown", closeMenus));
  });
  let folderInput: HTMLInputElement | undefined;
  const rows = (items: SkillRow[] | undefined) => (items ?? []).filter((row) => `${row.name} ${row.description} ${row.ownerName ?? ""} ${row.agentName ?? ""}`.toLowerCase().includes(search().toLowerCase()));
  const upload = async (files: File[], folder: boolean, id?: string) => {
    if (!files.length || busy() || unknown()) return;
    setBusy("upload"); setError("");
    let failed = false;
    try {
      const skill = await uploadSkill(files, folder, id, gateway);
      if (disposed) return;
      setReplacement(undefined);
      showToast(id ? `Skill "${skill.name}" replaced.` : `Skill "${skill.name}" added.`, "success");
      await refetch();
    } catch (cause) {
      if (disposed) return;
      if (cause instanceof SkillRequestError && cause.code === "skill_exists" && cause.skillId) { setReplacement({ id: cause.skillId, files, folder }); setBusy(undefined); return; }
      failed = true;
      const message = cause instanceof Error ? cause.message : "Unable to upload skill.";
      showToast(`Upload failed: ${message}`, "error");
      if (replacement()) setError(message);
    }
    // An aborted or failed upload may still have changed the remote, so the list is read again first.
    if (failed && !disposed) await settle();
    if (!disposed) setBusy(undefined);
  };
  const selected = (event: Event, folder: boolean) => {
    const input = event.currentTarget as HTMLInputElement;
    void upload(Array.from(input.files ?? []), folder, replaceTarget());
    input.value = ""; setReplaceTarget(undefined);
  };
  const createChat = (agentId: string) => {
    startNewChat(agentId);
    navigate(`/chat/${encodeURIComponent(agentId)}`, { state: { draftMessage: CREATE_SKILL_PROMPT } });
  };
  const createSkill = async () => {
    // The chat shortcut starts a local agent. It never applies to a linked gateway.
    if (gateway !== undefined || busy() || unknown()) return;
    const trigger = document.activeElement;
    setBusy("create"); setError("");
    try {
      const options = await fetchMainAgentOptions();
      if (disposed) return;
      const agents = options.agents.filter((agent) => isPiSdk(agent.sdk));
      if (options.preference.accessible && agents.some((agent) => agent.id === options.preference.mainAgentId)) createChat(options.preference.mainAgentId!);
      else {
        setBusy(undefined);
        if (trigger instanceof HTMLElement) trigger.focus();
        setCreateAgents(agents);
      }
    } catch (cause) { if (!disposed) setError(cause instanceof Error ? cause.message : "Unable to load agents."); }
    finally { if (!disposed) setBusy(undefined); }
  };
  const uploadItems: SkillAddAction["items"] = [
    { label: "Upload zip", icon: "file-archive", run: () => { setReplaceTarget(undefined); zipInput?.click(); } },
    { label: "Upload folder", icon: "folder-up", run: () => { setReplaceTarget(undefined); folderInput?.click(); } },
  ];
  const importItem = { label: "Import from Claude or ChatGPT", icon: "download" as const, run: () => setImporting(true) };
  const addItems = gateway === undefined
    ? [{ label: "Create with an agent", icon: "message-square-plus" as const, detail: "It interviews you, then writes the skill", dividerAfter: true, run: () => void createSkill() }, ...uploadItems, importItem]
    : [...uploadItems, importItem];
  const addAction = (): SkillAddAction | undefined => skillId ? undefined : {
    items: addItems,
    disabled: !!busy() || unknown() || !listData(),
    busy: busy() === "upload" || busy() === "create",
  };
  const addMenu = createSkillAddMenu(addAction);
  sidebar.publishVisit(() => ({ gateway, add: skillId ? undefined : addMenu }));
  const owner = (row: SkillRow) => row.kind === "builtin" ? "Built-in" : row.kind === "default" ? "Default" : row.kind === "agent" ? `${row.agentName} workspace` : row.canManage ? "" : row.ownerName;
  const directory = createMemo(() => new Map(agentDirectory()?.map((agent) => [agent.id, agent])));
  const enabledAgents = (row: SkillRow) => row.enabledAgents?.flatMap((id) => {
    const agent = directory().get(skillAgentWireId(id, gateway));
    return agent ? [agent] : [];
  });
  const enabledMetadata = (row: SkillRow) => <Show when={enabledAgents(row)}>{(enabled) =>
    <span class="skill-on-for"><Show when={enabled().length}>
      <span class="skill-faces"><For each={enabled()}>{(agent) => <SkillAgentAvatar id={agent.id} gateway={gateway} />}</For></span>
    </Show><span>{enabled().length ? `On for ${enabled().map((agent) => agent.name).join(", ")}` : "Not on for any agent"}</span></span>
  }</Show>;
  const detailRow = (row: SkillRow) => <li class="skill-row">
    <div class="skill-copy"><p title={row.description}>{row.description}</p><div class="skill-meta"><Show when={owner(row)}><span>{owner(row)}</span></Show><Show when={row.canManage && row.shares?.length}><span class="skill-pill">Shared</span></Show><Show when={row.mode === "read" && row.kind === "user"}><span>Can view</span></Show><Show when={row.mode === "write" && !row.canManage}><span>Can edit</span></Show><Show when={row.disabledByAdmin}><span class="skill-pill skill-pill--warn">Disabled by admin</span></Show></div></div>
    <Show when={row.kind !== "agent" && row.locked}><span class="skill-locked" aria-label="Always on"><Icon name="lock" aria-hidden="true" /> Always on</span></Show>
    <Show when={row.kind === "user" && (row.canWrite || row.canManage)}><details class="skill-actions" open={openActions() === row.id} onClick={(event) => { if ((event.target as HTMLElement).closest("button")) setOpenActions(undefined); }}><summary role="button" aria-label={`Actions for ${row.name}`} aria-expanded={openActions() === row.id} onClick={(event) => { event.preventDefault(); setOpenActions(openActions() === row.id ? undefined : row.id); }}><Icon name="ellipsis" aria-hidden="true" /></summary><div class="skill-action-menu">
    <Show when={row.canManage && multiUser()}><button aria-label={`Share ${row.name}`} disabled={unknown()} onClick={() => setManaging(row)}><Icon name="user-plus" aria-hidden="true" />Share</button></Show>
    <Show when={row.canWrite && row.kind === "user"}><button aria-label={`Update ${row.name}`} disabled={unknown()} onClick={() => setChoosingReplacement(row)}><Icon name="upload" aria-hidden="true" />Update</button></Show>
    <Show when={row.canWrite && row.kind === "user"}><button aria-label={`Versions of ${row.name}`} disabled={unknown()} onClick={() => setVersions(row)}><Icon name="rotate-ccw-clock" aria-hidden="true" />Versions</button></Show>
    <Show when={row.canManage}><button aria-label={`Delete ${row.name}`} disabled={unknown()} onClick={() => { setError(""); setDeleting(row); }}><Icon name="trash" aria-hidden="true" />Delete</button></Show>
    </div></details></Show>
  </li>;
  const [needsRecipients, setNeedsRecipients] = createSignal(false);
  createEffect(() => {
    if (multiUser() && listData()?.mine.some((row) => row.shares?.some((share) => share.kind === "user"))) setNeedsRecipients(true);
  });
  const [recipients] = createResource(
    needsRecipients,
    () => fetchSkillRecipients(gateway).catch(() => undefined),
  );
  const recipientNames = createMemo(() => new Map((recipients.state === "ready" ? recipients.latest : undefined)?.users?.map((user) => [user.id, user.name])));
  const access = (row: SkillRow) => {
    if (!row.canManage) return <span>Shared by {row.ownerName ?? "Unknown owner"} · {row.mode === "write" ? "Can edit" : "Can view"}</span>;
    const shares = row.shares ?? [];
    if (!shares.length) return <span><Icon name="lock" aria-hidden="true" />Private</span>;
    if (shares.some((share) => share.kind === "all")) return <span><Icon name="users" aria-hidden="true" />Shared with everyone</span>;
    const names = shares.map((share) => share.kind === "user" ? recipientNames().get(share.id) : undefined);
    return <span><Icon name="users" aria-hidden="true" />Shared with {names.every(Boolean) ? names.join(", ") : `${shares.length} ${shares.length === 1 ? "person" : "people"}`}</span>;
  };
  const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
  const ListRow = (props: { row: SkillRow; workspace?: boolean }) => {
    const row = () => props.row;
    const off = () => props.workspace && workspaceOff().has(row().id);
    // Polling replaces the row data. Keep item identities so the open menu keeps keyboard focus.
    const share = { label: "Share…", icon: "user-plus" as const, onSelect: () => setManaging(row()) };
    const uploadVersion = { label: "Upload new version", icon: "upload" as const, detail: "Zip or folder with the same name", onSelect: () => setChoosingReplacement(row()) };
    const versionHistory = { label: "Version history", icon: "history" as const, onSelect: () => setVersions(row()) };
    const remove = { label: "Delete", icon: "trash-2" as const, danger: true, onSelect: () => { setError(""); setDeleting(row()); } };
    return <li class="skills-list-row" classList={{ "skill-off": off() }}>
      <div class="skills-list-copy">
        <A href={skillPath(row().id, gateway)} title={row().description}>{row().name}</A>
        <p title={row().description}>{row().description}</p>
        <Show when={!props.workspace}><div class="skills-list-meta">
          {enabledMetadata(row())}
          <Show when={multiUser() && row().kind === "user"}>{access(row())}</Show>
          <Show when={row().updatedAt}>{(date) => <span>Updated {dateFormat.format(new Date(date()))}</span>}</Show>
          <Show when={row().disabledByAdmin}><span class="skills-list-warning">Disabled by admin</span></Show>
        </div></Show>
      </div>
      <Show when={off()}><span class="skill-off-label">Off for {agentName()}</span></Show>
      <Show when={!props.workspace && row().kind === "user" && (row().canWrite || row().canManage)}>
        <ActionMenu label={`More for ${row().name}`} class="skills-row-more" trigger={<Icon name="ellipsis" aria-hidden="true" />}
          fitViewport separateDanger disabled={unknown()} items={[
            ...(row().canManage && multiUser() ? [share] : []),
            ...(row().canWrite ? [uploadVersion, versionHistory] : []),
            ...(row().canManage ? [remove] : []),
          ]} />
      </Show>
    </li>;
  };
  const List = (props: { rows: SkillRow[]; workspace?: boolean }) => {
    const byId = createMemo(() => new Map(props.rows.map((row) => [row.id, row])));
    return <ul class="skills-list-rows"><For each={[...byId().keys()]}>{(id) =>
      <ListRow row={byId().get(id)!} workspace={props.workspace} />
    }</For></ul>;
  };
  const agentLibrary = createMemo(() => {
    const list = listData();
    const id = agentWireId();
    if (!id || !list) return [];
    return [...list.mine, ...list.sharedWithMe].filter((row) =>
      row.enabledAgents?.some((agent) => skillAgentWireId(agent, gateway) === id));
  });
  const categoryRows = createMemo(() => {
    const list = listData();
    if (view() === "yours") return list?.mine ?? [];
    if (view() === "shared") return list?.sharedWithMe ?? [];
    return agentId() ? selectedAgent()?.rows ?? [] : list?.agent ?? [];
  });
  const visibleRows = createMemo(() => rows(categoryRows()));
  const visibleLibrary = createMemo(() => rows(agentLibrary()));
  const visibleAgentGroups = createMemo(() => new Map(groupAgentSkills(visibleRows()).map((group) => [group.id, group])));
  const emptyCategory = () => {
    if (view() === "shared") return <EmptyState title="Nothing shared with you yet">When someone shares a skill with you, it shows here.</EmptyState>;
    if (view() === "agents") return <EmptyState title="No workspace skills">{agentName() ? `${agentName()} has no skills in its workspace yet.` : "None of your agents has skills in its workspace yet."}</EmptyState>;
    return <EmptyState title="No skills yet" icon="book-open" action={gateway === undefined
      ? { label: "Create with an agent", icon: "message-square-plus", onClick: () => void createSkill() }
      : undefined}>
      A skill teaches your agents a job they repeat, like a weekly report or a review checklist. Create one with an agent, or upload one you already have.
    </EmptyState>;
  };
  const formatSize = (size: number) => size < 1024 ? `${size} bytes` : `${(size / 1024).toFixed(1)} KB`;
  return <>
    <Show when={params.id}><A class="skills-back" href={skillsPath(gateway)}><Icon name="arrow-left" aria-hidden="true" /> All skills</A></Show>
    <Show when={params.id} fallback={<PageHeader title={<><Show when={agentId()}>{(id) => <SkillAgentAvatar id={id()} gateway={gateway} />}</Show>{title()}</>}
      lead={description()} actions={<Show when={view() === "yours"}><div class="skills-add-control">
        <Button variant="primary" icon="plus" onClick={(event) => addMenu.toggle(event, "page")} disabled={addMenu.disabled()}
          aria-haspopup="menu" aria-busy={addMenu.busy()} aria-expanded={addMenu.expanded("page")}>Add skill</Button>
      </div></Show>} />}>
      <header class="skills-header"><h1>{detailData()?.name ?? "Skill"}</h1></header>
    </Show>
    {addMenu.menu()}
    <input ref={zipInput} aria-label="Skill zip file" type="file" accept=".zip" hidden onChange={(event) => selected(event, false)} />
    <input ref={(element) => { folderInput = element; element.setAttribute("webkitdirectory", ""); }} aria-label="Skill folder files" type="file" multiple hidden onChange={(event) => selected(event, true)} />
    <Show when={replacement()}>{(item) => <ConfirmDialog title="Replace existing skill" description="Replace the content of your skill? Sharing and enable settings will be kept, and the current content saved in version history." confirmLabel="Replace" error={error()} onCancel={() => setReplacement(undefined)} onConfirm={() => upload(item().files, item().folder, item().id)} />}</Show>
    <Show when={choosingReplacement()}>{(row) => <Modal title={`Update ${row().name}`} onClose={() => setChoosingReplacement(undefined)}><p class="skill-dialog-intro">Upload a new version with the same skill name. Sharing and enable settings stay the same, and the current content goes to version history.</p><div class="skill-dialog-choices"><Button icon="file-archive" onClick={() => { setReplaceTarget(row().id); setChoosingReplacement(undefined); zipInput?.click(); }}>Update from zip</Button><Button icon="folder-open" onClick={() => { setReplaceTarget(row().id); setChoosingReplacement(undefined); folderInput?.click(); }}>Update from folder</Button></div></Modal>}</Show>
    <Show when={managing()}>{(row) => <DashboardAccessDialog dashboard={{ id: row().id, title: row().name, shares: row().shares }} gateway={gateway} loadRecipients={() => fetchSkillRecipients(gateway)} saveShares={(id, shares) => saveSkillShares(id, shares, gateway)} reload={() => reloadShares(row().id)} platformReadOnly note="People with access can turn this skill on for their own agents. Editors can change its content. Only you can share or delete it." onClose={() => setManaging(undefined)} onSaved={async () => { await refetch(); }} />}</Show>
    <Show when={importing()}><SkillImportDialog gateway={gateway} onClose={() => setImporting(false)} /></Show>
    <Show when={createAgents()}>{(eligible) => <Modal title="Create a skill with…" sheet class="skills-create-modal" closeButton
      onClose={() => setCreateAgents(undefined)} footer={<Button onClick={() => setCreateAgents(undefined)}>Cancel</Button>}>
      <p class="skill-dialog-intro">The agent asks what the skill should do, then writes it and saves it to Your skills.</p>
      <div class="skills-create-agents"><For each={eligible()} fallback={<p>No agents with skill support are available. Ask your operator for an agent that supports skills, or upload or import a skill instead.</p>}>{(agent) =>
        <Button variant="ghost" aria-label={agent.name} aria-description={agent.role} onClick={() => createChat(agent.id)}>
          <span class="skills-agent-avatar" aria-hidden="true"><AgentAvatarFill agentId={agent.id} avatar={agent.avatar} /></span>
          <span>{agent.name}<Show when={agent.role}><small>{agent.role}</small></Show></span>
          <Icon name="chevron-right" aria-hidden="true" />
        </Button>
      }</For></div>
    </Modal>}</Show>
    <Show when={versions()}>{(row) => <SkillVersionsDialog skill={row()} gateway={gateway} onClose={() => setVersions(undefined)} onRestored={async () => { await refetch(); }} />}</Show>
    <Show when={deleting()}>{(row) => <ConfirmDialog title="Delete skill" description={`Delete ${row().name}, its saved versions and all shares? This cannot be undone.`} confirmLabel="Delete" danger error={error()} onCancel={() => setDeleting(undefined)} onConfirm={async () => {
      // The open confirmation obeys the unknown state of the page. After a failed delete and a failed read, no click repeats the delete.
      if (unknown()) { setError("The skill list could not be read after the error. Use Retry before you delete again."); return; }
      let failed = false;
      try { await deleteSkill(row().id, gateway); if (disposed) return; setDeleting(undefined); if (params.id) navigate(skillsPath(gateway)); else await refetch(); }
      catch (cause) { failed = true; if (!disposed) setError(cause instanceof Error ? cause.message : "Unable to delete skill."); }
      // The remote can delete before its answer fails. Read the same gateway before another write.
      if (failed && !disposed) await settle();
    }} />}</Show>
    <Show when={!skillId && (skills.error || categoryRows().length || agentLibrary().length)}>
      <div class="skills-search"><Icon name="search" aria-hidden="true" />
        <input ref={searchInput} type="search" aria-label="Search skills" placeholder="Search skills" value={search()} onInput={(event) => setSearch(event.currentTarget.value)} />
        <Show when={search()}><Button variant="ghost" aria-label="Clear search" icon="x" onClick={clearSearch}>{null}</Button></Show>
      </div>
    </Show>
    <Show when={skills.error || detail.error || error() || unknown()}>
      <Notice busy={!!busy()} onAction={() => void retry()}>{error() || readFailure() || (skillId ? "Unable to load skills." : `Couldn’t load skills from ${gateway ?? "this computer"}.`)}</Notice>
    </Show>
    <Show when={skills.state === "pending"}><Skeleton /></Show>
    <Show when={detail.state === "pending"}><p class="skills-notice" role="status">Loading skills…</p></Show>
    <Show when={params.id ? detailData() : undefined}>{(row) => <><section class="skills-section" aria-label="Skill"><ul class="skills-list">{detailRow(row())}</ul></section>
      <section class="skills-section"><header class="skills-section-header"><h2>Instructions</h2><p>The SKILL.md file the agent reads.</p></header><div aria-label="Skill instructions" class="skill-instructions" innerHTML={renderMarkdown(skillMarkdown(row().skillMd), { stripFrontmatter: false })} /></section>
      <section class="skills-section"><header class="skills-section-header"><h2>Files</h2><span class="skills-count">{row().files.length}</span></header><ul class="skills-list skills-files"><For each={row().files}>{(file) => <li><Icon name="file-text" aria-hidden="true" /><span class="skills-file-path">{file.path}</span><small>{formatSize(file.size)}</small></li>}</For></ul></section></>}</Show>
    <Show when={!skillId && listData()}><section class="skills-category" aria-label={title()}>
      <Show when={categoryRows().length || agentLibrary().length} fallback={emptyCategory()}>
        <Show when={visibleRows().length || visibleLibrary().length} fallback={<p class="skills-no-match">
          No skills match “{search()}”. <button class="skills-link-button" onClick={clearSearch}>Clear search</button>
        </p>}>
          <Show when={view() === "agents"} fallback={<List rows={visibleRows()} />}>
            <Show when={agentId()} fallback={<For each={[...visibleAgentGroups().keys()]}>{(id) => {
              const group = () => visibleAgentGroups().get(id)!;
              const cut = () => !search() && group().rows.length > 9;
              return <section class="skills-workspace">
                <h2><SkillAgentAvatar id={id} gateway={gateway} />{group().name}<span>{group().rows.length}</span></h2>
                <List rows={cut() ? group().rows.slice(0, 4) : group().rows} workspace />
                <Show when={cut()}><A class="skills-show-all" href={skillsCategoryPath({ view: "agents", agent: id }, gateway)}>Show all {group().rows.length}</A></Show>
              </section>;
            }}</For>}>
              <Show when={visibleRows().length}><section class="skills-workspace">
                <h2>In {agentName()}’s workspace <span>{visibleRows().length}</span><small>Only {agentName()} uses these</small></h2>
                <List rows={visibleRows()} workspace />
              </section></Show>
              <Show when={visibleLibrary().length}><section class="skills-workspace">
                <h2>Your skills on for {agentName()} <span>{visibleLibrary().length}</span></h2>
                <List rows={visibleLibrary()} />
              </section></Show>
            </Show>
          </Show>
        </Show>
      </Show>
    </section></Show>
  </>;
}

const SKILLS_STYLES = `
      .skills-page { flex: 1; min-width: 0; overflow: auto; padding: 40px 32px 64px; color: var(--ink); }
      .skills-shell { max-width: 960px; margin: 0 auto; }
      .skills-back { display: inline-flex; align-items: center; gap: 8px; margin-bottom: 16px; font-size: 13px; color: var(--ink-muted); text-decoration: none; }
      .skills-back:hover { color: var(--ink); }
      .skills-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; margin-bottom: 24px; }
      .skills-header h1 { margin: 0; font-size: 26px; font-weight: 650; letter-spacing: -0.015em; overflow-wrap: anywhere; }
      .skill-action-menu { position: absolute; z-index: 10; min-width: 220px; padding: 4px; border: 1px solid var(--line-control); border-radius: 10px; background: var(--raised); box-shadow: 0 12px 32px color-mix(in srgb, var(--scrim) 50%, transparent); transform-origin: top right; animation: skills-menu-in 140ms cubic-bezier(0.23, 1, 0.32, 1); }
      .skill-action-menu button { display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 10px; border: 0; border-radius: 6px; background: transparent; color: var(--ink); font: inherit; font-size: 14px; text-align: left; cursor: pointer; }
      .skill-action-menu button .lucide { width: 16px; text-align: center; color: var(--ink-faint); }
      .skill-action-menu button:hover, .skill-action-menu button:focus-visible { background: var(--hover); outline: none; }
      .skill-action-menu button[aria-label^="Delete"], .skill-action-menu button[aria-label^="Delete"] .lucide { color: var(--danger); }
      @keyframes skills-menu-in { from { opacity: 0; transform: scale(0.97); } to { opacity: 1; transform: scale(1); } }
      .skills-section { margin-top: 36px; }
      .skills-section-header { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; margin-bottom: 12px; }
      .skills-section-header h2 { margin: 0; font-size: 16px; font-weight: 600; }
      .skills-section-header p { flex-basis: 100%; margin: 4px 0 0; font-size: 13px; color: var(--ink-muted); }
      .skills-count { padding: 1px 8px; border-radius: 999px; background: var(--hover); color: var(--ink-muted); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .skills-list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line-control); border-radius: 12px; background: var(--surface); }
      .skills-list > li { padding: 14px 16px; border-bottom: 1px solid var(--line); }
      .skills-list > li:last-child { border-bottom: 0; }
      .skills-list > li:first-child { border-radius: 11px 11px 0 0; }
      .skills-list > li:last-child { border-radius: 0 0 11px 11px; }
      .skills-list > li:only-child { border-radius: 11px; }
      .skill-row { display: flex; align-items: center; gap: 16px; transition: background-color 120ms; }
      .skill-row:hover { background: color-mix(in srgb, var(--hover) 40%, transparent); }
      .skill-copy { flex: 1; min-width: 0; }
      .skill-copy p { margin: 3px 0 0; font-size: 13px; line-height: 1.45; color: var(--ink-muted); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .skill-meta:empty { display: none; }
      .skill-dialog-intro { margin: 0; font-size: 14px; line-height: 1.5; color: var(--ink-muted); }
      .skill-dialog-status { margin: 0; font-size: 13px; color: var(--ink-muted); }
      .skill-dialog-link { border: 0; padding: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
      .skill-dialog-steps { margin: 0; padding: 0; list-style: none; counter-reset: step; display: grid; gap: 10px; font-size: 14px; line-height: 1.45; color: var(--ink-muted); }
      .skill-dialog-steps li { counter-increment: step; display: grid; grid-template-columns: 22px 1fr; column-gap: 10px; align-items: start; }
      .skill-dialog-steps strong { font-weight: 600; color: var(--ink); }
      .skill-dialog-steps li::before { content: counter(step); display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--hover); color: var(--ink); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .skill-dialog-start, .skill-dialog-choices { display: flex; flex-wrap: wrap; gap: 8px; }
      .skill-dialog-token { display: grid; gap: 14px; padding: 14px; border: 1px solid var(--line-control); border-radius: 10px; background: var(--canvas); }
      .skill-dialog-notice { display: flex; gap: 8px; align-items: baseline; margin: 0; font-size: 13px; color: var(--ink); }
      .skill-dialog-notice .lucide { color: var(--warning); }
      .skill-dialog-field { display: grid; gap: 6px; }
      .skill-dialog-field-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 32px; font-size: 13px; font-weight: 500; color: var(--ink-muted); }
      .skill-dialog-inline { display: flex; gap: 8px; }
      .skill-dialog-inline .ui-button, .skill-dialog-field-head .ui-button { flex-shrink: 0; white-space: nowrap; }
      .skill-dialog-field textarea, .skill-dialog-field input { width: 100%; min-width: 0; box-sizing: border-box; padding: 9px 10px; border: 1px solid var(--line-control); border-radius: 8px; background: var(--surface); color: var(--ink); font-family: var(--mono); font-size: 12px; line-height: 1.5; resize: vertical; }
      .skill-dialog-field textarea:focus-visible, .skill-dialog-field input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
      .skill-dialog-section { display: grid; gap: 8px; }
      .skill-dialog-section h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--ink); }
      .skill-dialog-list { margin: 0; padding: 0; list-style: none; border: 1px solid var(--line-control); border-radius: 10px; }
      .skill-dialog-list li { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 12px; }
      .skill-dialog-list li + li { border-top: 1px solid var(--line); }
      .skill-dialog-list li > div { display: grid; gap: 2px; min-width: 0; }
      .skill-dialog-list strong { font-size: 14px; font-weight: 500; color: var(--ink); font-variant-numeric: tabular-nums; }
      .skill-dialog-list span { font-size: 12px; color: var(--ink-faint); }
      .skill-dialog-list .ui-button { flex-shrink: 0; padding: 5px 10px; font-size: 12.5px; }
      .skill-dialog-list .ui-button[aria-label^="Revoke"] { color: var(--danger); }
      .skill-dialog-empty { display: grid; justify-items: center; gap: 4px; padding: 24px 16px; border: 1px dashed var(--line-control); border-radius: 10px; text-align: center; }
      .skill-dialog-empty .lucide { margin-bottom: 6px; width: 18px; height: 18px; color: var(--ink-faint); }
      .skill-dialog-empty p { margin: 0; font-size: 14px; font-weight: 500; color: var(--ink); }
      .skill-dialog-empty span { font-size: 13px; color: var(--ink-muted); }
      .skill-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-top: 8px; font-size: 12px; color: var(--ink-faint); }
      .skill-meta > span:not(.skill-pill) + span:not(.skill-pill)::before { content: "·"; margin-right: 10px; }
      .skill-pill { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line-control); color: var(--ink-muted); }
      .skill-pill--warn { border-color: color-mix(in srgb, var(--warning) 40%, transparent); background: color-mix(in srgb, var(--warning) 12%, transparent); color: var(--ink); }
      .skill-locked { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-faint); font-size: 12px; white-space: nowrap; }
      .skill-actions { position: relative; }
      .skill-actions summary { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; cursor: pointer; list-style: none; color: var(--ink-muted); }
      .skill-actions summary::-webkit-details-marker { display: none; }
      .skill-actions summary:hover, .skill-actions[open] summary { background: var(--hover); color: var(--ink); }
      .skill-action-menu { right: 0; top: calc(100% + 4px); min-width: 180px; }
      .skills-page button:focus-visible, .skill-actions summary:focus-visible, .skills-back:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
      .skill-instructions { padding: 24px 28px; border: 1px solid var(--line-control); border-radius: 12px; background: var(--surface); font-size: 14px; line-height: 1.7; overflow-wrap: anywhere; }
      .skill-instructions > * { margin-bottom: 12px; }
      .skill-instructions > :first-child { margin-top: 0; }
      .skill-instructions > :last-child { margin-bottom: 0; }
      .skill-instructions :is(h1, h2, h3, h4, h5, h6) { margin: 28px 0 10px; line-height: 1.3; font-weight: 600; letter-spacing: -0.01em; }
      .skill-instructions h1 { font-size: 22px; }
      .skill-instructions h2 { padding-bottom: 6px; border-bottom: 1px solid var(--line); font-size: 18px; }
      .skill-instructions h3 { font-size: 16px; }
      .skill-instructions :is(h4, h5, h6) { font-size: 14px; }
      .skill-instructions :is(h1, h2, h3, h4, h5, h6) + :is(h2, h3, h4, h5, h6) { margin-top: 12px; }
      .skill-instructions :is(ul, ol) { padding-left: 24px; }
      .skill-instructions li + li, .skill-instructions li > :is(ul, ol) { margin-top: 4px; }
      .skill-instructions li > p { margin-bottom: 4px; }
      .skill-instructions li::marker { color: var(--ink-faint); }
      .skill-instructions a { color: var(--primary); text-underline-offset: 2px; }
      .skill-instructions blockquote { padding-left: 14px; border-left: 3px solid var(--line-control); color: var(--ink-muted); }
      .skill-instructions hr { height: 0; margin: 24px 0; border: 0; border-top: 1px solid var(--line-control); }
      .skill-instructions table { border-collapse: collapse; font-size: 13px; }
      .skill-instructions :is(th, td) { padding: 6px 10px; border: 1px solid var(--line-control); text-align: left; }
      .skill-instructions pre { overflow: auto; margin: 4px 0 16px; padding: 12px 14px; background: var(--sunken); border-radius: 8px; font-size: 13px; line-height: 1.55; }
      .skill-instructions pre, .skill-instructions code { font-family: var(--mono); }
      .skill-instructions :not(pre) > code { padding: 1px 5px; border-radius: 4px; background: var(--hover); font-size: 0.9em; }
      .skill-instructions img { max-width: 100%; }
      .skills-files > li { display: flex; align-items: center; gap: 10px; padding: 10px 16px; font-size: 13px; }
      .skills-files .lucide { color: var(--ink-faint); }
      .skills-file-path { flex: 1; min-width: 0; font-family: var(--mono); overflow-wrap: anywhere; }
      .skills-files small { color: var(--ink-faint); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .skills-notice { margin: 16px 0 0; padding: 12px 16px; border: 1px solid var(--line-control); border-radius: 12px; background: var(--surface); color: var(--ink-muted); font-size: 14px; }
      .skills-notice--error { color: var(--ink); background: color-mix(in srgb, var(--danger) 10%, var(--surface)); }
      .skills-link-button { border: 0; padding: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
      @media (prefers-reduced-motion: reduce) { .skill-action-menu { animation: none; } }
      @media (max-width: 600px) { .skills-page { padding: 64px 16px 48px; } .skills-header { flex-direction: column; gap: 16px; } .skill-row { gap: 10px; } }
    `;

