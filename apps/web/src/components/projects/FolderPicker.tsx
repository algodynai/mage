/* The folder picker: recent folders, Home and the drives of one gateway. The New project form and the Projects settings page share it. */
import { untrack, batch, createEffect, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import { fetchFolderListing, fetchFolderSearch, fetchFoldersStart, type Folder, type FolderListing, type FoldersEndpoint } from "../../api/folders";
import type { GatewayName } from "../../api/gateway";
import { NoAnswer, Refused } from "../../api/new-project";
import { capabilities } from "../../lib/capabilities";
import { relativeTime } from "../../lib/relative-time";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { Modal } from "../ui/Modal";
import { folderName } from "./Folder";
import "./FolderPicker.css";

type Row = Folder & { name: string; sub?: string; meta?: string; go?: true; hit?: string };
type Group = { heading?: string; rows: Row[] };
/** What one request gives the list. */
type View = {
  /** The last level of the way. `null` is the start. */
  folder: string | null;
  groups: Group[];
  /** The folder of the "Use" and "New folder" buttons. */
  use?: string;
  note?: { title?: string; text?: string };
  /** The note has a "Try again" button. */
  retry?: boolean;
  /** The gateway did not answer, so no folder stays on the screen. */
  away?: boolean;
  /** A folder that the typed path names and that does not exist. */
  create?: { path: string };
  cut?: string;
};

/** A touch screen or a phone. The field gets no focus there, so the keyboard does not open by itself. */
const isTouch = () => !!window.matchMedia?.("(pointer: coarse), (max-width: 760px)").matches;

const LISTING_CUT = "Only the first 1,000 folders show. Search by name to find another one.";
const SEARCH_CUT = "The search stopped early. Type more of the name, or the full path.";

const placeName = (path: string) => path === "~" ? "Home" : path === "/" ? "/" : folderName(path);
const childPath = (folder: string, name: string) => `${folder === "/" ? "" : folder}/${name}`;
const under = (path: string, folder: string) => path === folder || path.startsWith(childPath(folder, ""));

const isTypedPath = (query: string) => /^['"]?[~/]/.test(query);
/** The parts of a typed or pasted path. `dir` is empty when the path has no parent. */
function typedPath(query: string) {
  const raw = query.replace(/^['"]|['"]$/g, "");
  const slash = raw.length > 1 && raw.endsWith("/");
  const path = slash ? raw.replace(/\/+$/, "") || "/" : raw;
  const cut = path.lastIndexOf("/");
  return { path, slash, part: path.slice(cut + 1), dir: cut > 0 ? path.slice(0, cut) : cut === 0 && path !== "/" ? "/" : "" };
}

/** The number of letters to change to make `a` from `b`. */
function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

export function FolderPicker(props: {
  gateway: GatewayName;
  endpoint: FoldersEndpoint;
  title: string;
  /** The chosen folder. */
  folder?: string;
  /** The person can also leave the folder empty. */
  optional?: boolean;
  choose(path: string): void | Promise<void>;
  onClose(): void;
}) {
  const id = createUniqueId();
  /** The open folder. `null` is the start with Recent and Browse. */
  const chosen = props.folder?.replace(/(?<=.)\/+$/, "");
  const parentOf = (path: string) => typedPath(path).dir || null;
  const [at, setAt] = createSignal<string | null>(chosen ? parentOf(chosen) : null);
  const [query, setQuery] = createSignal("");
  /** The name in the New folder field, or `null` while the field is closed. */
  const [naming, setNaming] = createSignal<string | null>(null);
  const [nameError, setNameError] = createSignal("");
  const [places, setPlaces] = createSignal<Folder[]>([]);
  const [view, setView] = createSignal<View>();
  const [highlight, setHighlight] = createSignal(0);
  /** The folder that gets the highlight when the next list comes. */
  let highlightPath: string | undefined;
  let field!: HTMLInputElement;
  let back: HTMLButtonElement | undefined;
  const [initialFocus, setInitialFocus] = createSignal<HTMLElement>();
  /** The text and the folder of the list on the screen. A key acts only on a list that fits them. */
  const [loadedFor, setLoadedFor] = createSignal("");
  const [attempt, setAttempt] = createSignal(0);
  /** The folders that showed a permission problem while the picker is open. */
  const [locked, setLocked] = createSignal<string[]>([]);
  const [saving, setSaving] = createSignal(false);
  const [refusal, setRefusal] = createSignal("");
  const requestKey = () => JSON.stringify([query().trim(), at()]);
  const typed = () => query().trim();

  createEffect(() => {
    const text = typed();
    const folder = at();
    attempt();
    const controller = new AbortController();
    const run = () => {
      setView(undefined);
      void load(text, folder, controller.signal).catch((reason: unknown) => failed(reason, folder)).then((next) => {
        if (controller.signal.aborted) return;
        const index = next.groups.flatMap((group) => group.rows).findIndex((row) => row.path === highlightPath);
        highlightPath = undefined;
        batch(() => {
          setView(next);
          if (next.away) setPlaces([]);
          setHighlight(Math.max(index, 0));
          setLoadedFor(JSON.stringify([text, folder]));
        });
      });
    };
    // A short pause in the typing starts the request. The old list stays until then.
    const timer = text ? setTimeout(run, 200) : undefined;
    if (!text) run();
    onCleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  });

  async function load(text: string, folder: string | null, signal: AbortSignal): Promise<View> {
    const listing = (path: string) => fetchFolderListing(props.gateway, props.endpoint, path, signal);
    if (!text && folder === null) return startView(signal);
    // The drives come with the start. A picker that opens below it must know them too: nobody chooses a drive.
    const drives = untrack(places).length ? undefined
      : fetchFoldersStart(props.gateway, props.endpoint, signal).then((answer) => setPlaces(answer.places));
    const next = !text ? listing(folder!).then(listingView)
      : !isTypedPath(text) ? searchView(text, folder, signal) : pathView(text, listing);
    return (await Promise.all([next, drives]))[0];
  }

  highlightPath = chosen;

  function failed(reason: unknown, folder: string | null): View {
    if (reason instanceof NoAnswer) {
      return { folder: null, groups: [], away: true, retry: true, note: {
        title: `${props.gateway ?? "Mage"} isn’t answering.`,
        text: `Check that it’s awake and online.${props.optional ? " You can also go back and leave the folder empty." : ""}`,
      } };
    }
    const refused = reason instanceof Refused && reason.status === 403;
    return { folder, groups: [], retry: !refused, note: { title: refused ? "You can’t choose folders on this gateway." : "Couldn’t load the folders." } };
  }

  function problemView(answer: FolderListing): View {
    const name = placeName(answer.path);
    if (answer.problem !== "timeout") setLocked((paths) => [...paths, answer.path]);
    const note = answer.problem === "macos" ? {
      title: `macOS won’t let Mage look in ${name}.`,
      text: `To allow it, open System Settings on ${props.gateway ?? "this computer"}, then Privacy & Security, then Files & Folders.`,
    } : answer.problem === "permission" ? { title: `Mage has no permission to look in ${name}.` } : { title: `${name} isn’t answering.` };
    return { folder: answer.path, groups: [], note, retry: answer.problem === "timeout" };
  }

  async function startView(signal: AbortSignal): Promise<View> {
    const answer = await fetchFoldersStart(props.gateway, props.endpoint, signal);
    setPlaces(answer.places);
    return { folder: null, groups: [
      { heading: "Recent", rows: answer.recent.map((item) => ({
        ...item, name: folderName(item.path), sub: item.path,
        meta: [item.by, relativeTime(Date.parse(item.at), Date.now())].filter(Boolean).join(", "),
      })) },
      { heading: "Browse", rows: answer.places.map((item) => ({ ...item, name: placeName(item.path), go: true as const })) },
    ].filter((group) => group.rows.length) };
  }

  const openRow = (item: Folder): Row => ({ ...item, name: folderName(item.path), go: true });
  const listingView = (answer: FolderListing): View => answer.problem ? problemView(answer) : ({
    folder: answer.path, use: answer.path, groups: [{ rows: answer.folders.map(openRow) }],
    ...(!answer.folders.length && { note: { text: "No folders in here." } }),
    ...(answer.cut && { cut: LISTING_CUT }),
  });

  async function searchView(text: string, folder: string | null, signal: AbortSignal): Promise<View> {
    const answer = await fetchFolderSearch(props.gateway, props.endpoint, text, folder ?? undefined, signal);
    const found: Row[] = answer.folders.map((item) => ({ ...item, name: folderName(item.path), sub: item.path, hit: text }));
    const inside = (row: Row) => folder !== null && row.path !== folder && under(row.path, folder);
    const groups = folder === null ? [{ rows: found }] : [
      { heading: `In ${placeName(folder)}`, rows: found.filter(inside) },
      { heading: `Elsewhere on ${props.gateway ?? (capabilities.multiUser ? "this gateway" : "this computer")}`, rows: found.filter((row) => !inside(row)) },
    ];
    return {
      folder, groups: groups.filter((group) => group.rows.length),
      ...(!found.length && { note: { title: `No folder name contains “${text}”.`, text: "Try a shorter word, or type the full path." } }),
      ...(answer.cut && { cut: SEARCH_CUT }),
    };
  }

  async function pathView(text: string, listing: (path: string) => Promise<FolderListing>): Promise<View> {
    const { path, slash, part, dir } = typedPath(text);
    const nothing: View = { folder: null, groups: [], note: { title: `Nothing at ${path}.`, text: "Start with ~ for your home folder." } };
    let whole: FolderListing | undefined;
    if (slash || isTop(path)) {
      whole = await listing(path);
      if (whole.found) return listingView(whole);
    }
    if (!dir) return nothing;
    const parent = await listing(dir);
    if (parent.problem) return problemView(parent);
    if (!parent.found) return nothing;
    const start = part.toLowerCase();
    const matches = parent.folders.map(openRow).filter((row) => row.name.toLowerCase().startsWith(start));
    const exact = matches.find((row) => row.name === part);
    // A hidden folder, or one after the cut, is in no list. The gateway knows if it exists.
    if (!exact) whole ??= await listing(path);
    if (whole?.problem) return problemView(whole);
    const found = exact?.path ?? (whole?.found ? whole.path : undefined);
    const use = found && !exact?.blocked && !locked().includes(found) ? found : undefined;
    const shared = { folder: parent.path, use, ...(parent.cut && { cut: LISTING_CUT }) };
    if (matches.length || found) return { ...shared, groups: [{ rows: matches.map((row) => ({ ...row, hit: part })) }] };
    const near = parent.folders.map(openRow).filter((row) => distance(row.name.toLowerCase(), start) <= 2)
      .map((row) => ({ ...row, sub: row.path }));
    return {
      ...shared, groups: near.length ? [{ heading: "Did you mean", rows: near }] : [],
      note: { title: `There’s no “${part}” in ${placeName(parent.path)}.` },
      ...(!part.includes(":") && { create: { path: childPath(parent.path, part) } }),
    };
  }

  const gatewayName = () => props.gateway ?? (capabilities.multiUser ? "This gateway" : "This computer");
  const gatewayIcon = (): IconName => props.gateway !== undefined || capabilities.multiUser ? "server" : "laptop";
  /** Home, a drive and `/`. A person cannot choose one. */
  const isTop = (path: string) => path === "~" || path === "/" || places().some((place) => place.path === path);

  /** The last level of the way. It is known before the answer comes. */
  const folderShown = () => {
    const shown = view();
    if (shown) return shown.folder;
    if (!isTypedPath(typed())) return at();
    const { path, slash, dir } = typedPath(typed());
    return slash || isTop(path) ? path : dir || null;
  };
  /** Each level from the place that holds the folder. */
  const way = () => {
    const path = folderShown();
    if (path === null) return [];
    const place = places().find((item) => under(path, item.path))?.path ?? (path.startsWith("~") ? "~" : "/");
    const levels = [{ path: place, name: placeName(place) }];
    for (const name of path.slice(place.length).split("/").filter(Boolean)) levels.push({ path: childPath(levels.at(-1)!.path, name), name });
    return levels;
  };
  const rows = () => view()?.groups.flatMap((group) => group.rows) ?? [];
  const icon = (row: Row): IconName => row.blocked || locked().includes(row.path) ? "folder-lock" : row.path === "~" ? "house" : places().some((place) => place.path === row.path) ? "hard-drive"
    : row.git ? "folder-git-2" : "folder";

  function write(text: string) {
    setNaming(null);
    setQuery(text);
  }
  /** A typed path stays a typed path when a row opens. */
  function open(path: string | null) {
    setRefusal("");
    batch(() => {
      write(path !== null && isTypedPath(typed()) ? childPath(path, "") : "");
      setAt(path);
    });
    if (!isTouch()) field.focus();
  }
  function goUp() {
    const path = at()!;
    highlightPath = path;
    open(places().some((place) => place.path === path) ? null : parentOf(path));
  }
  function move(step: number) {
    const count = rows().length;
    if (!count) return;
    setHighlight((highlight() + step + count) % count);
    document.getElementById(`${id}-row-${highlight()}`)?.scrollIntoView?.({ block: "nearest" });
  }
  function keyDown(event: KeyboardEvent) {
    if (event.isComposing) return;
    const { key } = event;
    const row = loadedFor() === requestKey() ? rows()[highlight()] : undefined;
    const usable = loadedFor() === requestKey() ? current() : undefined;
    const path = isTypedPath(typed());
    if (key === "ArrowDown" || key === "ArrowUp") move(key === "ArrowDown" ? 1 : -1);
    else if (key === "Enter") {
      if ((event.metaKey || event.ctrlKey || path) && usable && !isTop(usable)) use(usable);
      else if (row) activate(row);
    } else if (key === "Tab" && !event.shiftKey && path && row?.go && !typed().endsWith("/")) open(row.path);
    else if (key === "ArrowRight" && row?.go && field.selectionStart === field.value.length) open(row.path);
    else if ((key === "Backspace" || key === "ArrowLeft") && !query() && at() !== null) goUp();
    else return;
    event.preventDefault();
    // Else the dialog moves the focus on Tab.
    event.stopPropagation();
  }
  /* Escape goes in steps. This runs before the dialog, which would close at each Escape. */
  function escape(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (naming() !== null) setNaming(null);
    else if (query()) write("");
    else if (saving()) return;
    else return props.onClose();
    field.focus();
  }
  window.addEventListener("keydown", escape, true);
  onCleanup(() => window.removeEventListener("keydown", escape, true));
  onMount(() => setInitialFocus(isTouch() ? back : field));
  /** A choice can be refused, which shows above the buttons. The picker stays while it saves. */
  async function use(path: string) {
    if (saving()) return;
    setSaving(true);
    setRefusal("");
    try {
      await props.choose(path);
      props.onClose();
    } catch (cause) {
      setRefusal(cause instanceof Error ? cause.message : "Couldn't save. Try again.");
      setSaving(false);
    }
  }
  // A folder with a problem cannot be used from the list. It opens and shows why.
  const activate = (row: Row) => row.go || row.blocked || locked().includes(row.path) ? open(row.path) : use(row.path);
  const current = () => view()?.use;
  function startNaming() {
    const folder = current()!;
    open(folder);
    setNameError("");
    setNaming("");
  }
  /** Each change of the name field, and the end of the picker, makes an older check of a name stale. */
  let nameEdit = 0;
  createEffect(() => {
    naming();
    nameEdit++;
  });
  onCleanup(() => { nameEdit++; });
  async function createFolder() {
    const folder = current();
    const name = naming()?.trim() ?? "";
    if (!folder) return;
    const problem = !name ? "Type a name." : /[/:]/.test(name) || name === "." || name === ".." ? "A folder name can’t contain / or :"
      : rows().some((row) => row.name.toLowerCase() === name.toLowerCase()) ? `${placeName(folder)} already has a folder called “${name}”.` : "";
    setNameError(problem);
    if (problem) return;
    const path = childPath(folder, name);
    // Home shows as `~` in the list of the folder above it. Only the gateway knows its name.
    // Home can also be after the cut.
    if (view()?.cut || rows().some((row) => row.path === "~")) {
      const edit = nameEdit;
      const answer = await fetchFolderListing(props.gateway, props.endpoint, path, AbortSignal.timeout(15_000)).catch(() => undefined);
      // The person can cancel, change the name or close the picker during the check.
      if (edit !== nameEdit) return;
      if (!answer || isTop(answer.path)) return setNameError(`${placeName(folder)} already has a folder called “${name}”.`);
    }
    use(path);
  }
  /** The name with the found part in bold. */
  const marked = (row: Row) => {
    const from = row.hit ? row.name.toLowerCase().indexOf(row.hit.toLowerCase()) : -1;
    if (from < 0) return row.name;
    const to = from + row.hit!.length;
    return <>{row.name.slice(0, from)}<b>{row.name.slice(from, to)}</b>{row.name.slice(to)}</>;
  };

  return <Modal sheet title={props.title} class="folder-picker" initialFocus={initialFocus} onClose={props.onClose} dismissible={!saving()}
    footer={<>
      <Show when={refusal()}><p class="fp-error" role="alert">{refusal()}</p></Show>
      <Show when={current() && naming() === null}>
        <Button size="lg" class="fp-new" onClick={startNaming}><Icon name="folder-plus" aria-hidden="true" />New folder</Button>
      </Show>
      <span class="fp-space" />
      <Show when={current() && isTop(current()!)}><span class="fp-hint">Pick a folder inside</span></Show>
      <Button size="lg" ref={back} disabled={saving()} onClick={() => naming() === null ? props.onClose() : setNaming(null)}>{naming() === null ? "Back" : "Cancel"}</Button>
      <Show when={current() && !isTop(current()!) && naming() === null}>
        <Button size="lg" variant="primary" class="fp-use" loading={saving()} disabled={saving()} onClick={() => use(current()!)}><span>Use “{placeName(current()!)}”</span></Button>
      </Show>
    </>}>
    <div class="fp-field">
      <Icon name="search" aria-hidden="true" />
      <input ref={field} role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-autocomplete="list" aria-label="Search folders or type a path"
        placeholder="Search, or type a path" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false}
        value={query()} onInput={(event) => write(event.currentTarget.value)} on:keydown={keyDown}
        aria-activedescendant={rows().length ? `${id}-row-${highlight()}` : undefined} />
      <Show when={query()}>
        <button type="button" aria-label="Clear" onClick={() => { write(""); field.focus(); }}><Icon name="x" aria-hidden="true" /></button>
      </Show>
    </div>
    <Show when={!view()?.away}><nav class="fp-way" aria-label="Location">
      <button type="button" aria-current={folderShown() === null ? "location" : undefined} onClick={() => open(null)}>
        <Icon name={gatewayIcon()} aria-hidden="true" />{gatewayName()}
      </button>
      <For each={way()}>{(level) => <>
        <Icon name="chevron-right" aria-hidden="true" />
        <button type="button" aria-current={level.path === folderShown() ? "location" : undefined} onClick={() => open(level.path)}>{level.name}</button>
      </>}</For>
    </nav></Show>
    <div class="fp-list">
      <Show when={naming() !== null}>
        <div class="fp-naming">
          <Icon name="folder-plus" aria-hidden="true" />
          <input ref={(input) => queueMicrotask(() => input.focus())} aria-label="New folder name" placeholder="Folder name" value={naming() ?? ""}
            autocomplete="off" spellcheck={false} onInput={(event) => setNaming(event.currentTarget.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); createFolder(); } }} />
          <Button size="md" onClick={createFolder}>Create</Button>
          <Show when={nameError()}><span role="alert">{nameError()}</span></Show>
        </div>
      </Show>
      <Show when={!view()}>
        <div class="fp-slow" role="status" aria-label="Loading folders">
          <For each={[120, 86, 150, 104, 132]}>{(width) => <div><i /><i style={{ width: `${width}px` }} /></div>}</For>
        </div>
      </Show>
      <div id={`${id}-list`} role="listbox" aria-label="Folders">
        <For each={view()?.groups}>{(group) => <div role={group.heading ? "group" : "presentation"} aria-label={group.heading}>
          <Show when={group.heading}><h3 aria-hidden="true">{group.heading}</h3></Show>
          <For each={group.rows}>{(row) => <div role="option" class="fp-row" id={`${id}-row-${rows().indexOf(row)}`} aria-selected={rows().indexOf(row) === highlight()}
            classList={{ "fp-row--two": !!row.sub }} onClick={() => activate(row)} onMouseDown={(event) => event.preventDefault()}
            onPointerMove={(event) => { if (event.pointerType === "mouse") setHighlight(rows().indexOf(row)); }}>
            <Icon name={icon(row)} aria-hidden="true" />
            <span class="fp-names"><span class="fp-name">{marked(row)}</span><Show when={row.sub}><span class="fp-path">{row.sub}</span></Show></span>
            <span class="fp-meta">{row.meta ?? (row.git ? "Git repo" : "")}<Show when={row.go}><Icon name="chevron-right" aria-hidden="true" /></Show></span>
          </div>}</For>
        </div>}</For>
      </div>
      <Show when={naming() === null && view()?.note}>{(note) => <div class="fp-note">
        <Show when={note().title}><b>{note().title}</b></Show>
        <Show when={note().text}><p>{note().text}</p></Show>
        <Show when={view()?.create}>{(create) =>
          <Button size="lg" onClick={() => use(create().path)}><Icon name="folder-plus" aria-hidden="true" />Create it</Button>}</Show>
        <Show when={view()?.retry}><Button size="lg" onClick={() => setAttempt(attempt() + 1)}>Try again</Button></Show>
      </div>}</Show>
      <Show when={view()?.cut}><p class="fp-note">{view()!.cut}</p></Show>
    </div>
  </Modal>;
}
