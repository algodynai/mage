import { Icon } from "./ui/Icon";
import { personHue } from "./rooms/personHue";
import { For, Show, createEffect, createMemo, createSignal, createUniqueId, untrack } from "solid-js";
import { UserAvatar } from "./UserAvatar";

const MAX_RESULTS = 50;

/** Searchable user combobox: type part of a name or email, then pick with the mouse or arrow keys + Enter. Enter also calls `onEnter` after a pick. */
export function UserPicker(props: {
  users: { id: string; label: string; detail?: string | null; name?: string | null; image?: string | null }[];
  value: string;
  onChange: (id: string) => void;
  /** Called after Enter picks a user, or on Enter when a user is already picked. */
  onEnter?: () => void;
  disabled?: boolean;
  /** Overrides the search hint, e.g. to say why the picker is disabled. */
  placeholder?: string;
  class?: string;
  /** Draw the match list in the flow below the field so a dialog footer stays visible. */
  inlineList?: boolean;
}) {
  const listId = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [wantsOpen, setOpen] = createSignal(false);
  // Show the list only after the user types: focus alone must not cover the dialog or list every user.
  const open = () => wantsOpen() && query().trim() !== "";
  const [active, setActive] = createSignal(0);
  const matches = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return props.users.filter((user) => user.label.toLowerCase().includes(needle) || (user.detail ?? "").toLowerCase().includes(needle)).slice(0, MAX_RESULTS);
  });
  let pickedLabel = "";
  // The parent clears the value after it adds the user: clear the picked label too, but keep typed text.
  createEffect(() => { if (!props.value && untrack(query) === pickedLabel) setQuery(""); });
  const pick = (user: { id: string; label: string }) => {
    pickedLabel = user.label;
    setQuery(user.label);
    setOpen(false);
    props.onChange(user.id);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const count = matches().length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open()) { setOpen(true); setActive(0); return; }
      if (count) setActive((active() + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
    } else if (event.key === "Enter" && open() && matches()[active()]) {
      event.preventDefault();
      pick(matches()[active()]!);
      props.onEnter?.();
    } else if (event.key === "Enter" && !open() && props.value) {
      event.preventDefault();
      props.onEnter?.();
    } else if (event.key === "Escape" && open()) {
      // Close only the list, not the surrounding modal.
      event.stopPropagation();
      setOpen(false);
    }
  };
  const field = () => <>
    <Icon name="search" class="user-picker__icon" aria-hidden="true" />
    <input type="text" role="combobox" aria-label="Select a user" aria-autocomplete="list" aria-controls={listId}
      aria-expanded={open()} aria-activedescendant={open() && matches()[active()] ? `${listId}-${active()}` : undefined}
      placeholder={props.placeholder ?? "Search by name or email…"} autocomplete="off" value={query()} disabled={props.disabled}
      onInput={(event) => {
        setQuery(event.currentTarget.value);
        setActive(0);
        setOpen(true);
        if (props.value) props.onChange("");
      }}
      onFocus={() => setOpen(true)}
      onClick={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      on:keydown={onKeyDown} />
  </>;
  const list = () => <Show when={open()}>
    <ul id={listId} role="listbox" class={`user-picker__list${props.inlineList ? " user-picker__list--inline" : ""}`}>
      <For each={matches()} fallback={<li class="user-picker__empty">No matching users</li>}>{(user, index) => (
        <li id={`${listId}-${index()}`} role="option" aria-selected={index() === active()} class="user-picker__option" style={{ "--h": String(personHue(user.id)) }}
          onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActive(index())} onClick={() => pick(user)}>
          <UserAvatar class="user-picker__avatar" name={user.name ?? user.label} image={user.image} />
          <span class="user-picker__text">{user.label}<Show when={user.detail}>{(detail) => <> <span class="user-picker__detail">({detail()})</span></>}</Show></span>
        </li>
      )}</For>
    </ul>
  </Show>;
  const styles = <style>{`
        div.user-picker { position: relative; display: flex; align-items: center; box-sizing: border-box; height: 34px; padding: 0; border-radius: var(--r-md); background: var(--field); color: var(--ink); }
        .user-picker__icon { position: absolute; left: 10px; width: 15px; height: 15px; font-size: 15px; color: var(--ink-faint); pointer-events: none; }
        .user-picker input { flex: 1; min-width: 0; height: 100%; padding: 0 10px 0 33px; border: 0; border-radius: inherit; background: transparent; color: inherit; font: 400 14px/20px var(--font); outline: none; }
        .user-picker input::placeholder { color: var(--ink-faint); }
        .user-picker:has(input:disabled) { opacity: 0.6; cursor: not-allowed; }
        .user-picker input:disabled { cursor: not-allowed; }
        .user-picker:focus-within { box-shadow: inset 0 0 0 1px var(--accent-ink); }
        .user-picker__list { position: absolute; z-index: 10; top: calc(100% + 6px); left: 0; right: 0; max-height: 240px; overflow-y: auto; margin: 0; padding: 4px; list-style: none; background: var(--raised); border-radius: var(--r-md); box-shadow: inset 0 0 0 1px var(--line), var(--elev-2); }
        .user-picker__option { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 8px; border-radius: var(--r-sm); font: 400 14px/20px var(--font); color: var(--ink); cursor: pointer; overflow: hidden; }
        .user-picker__text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .user-picker__detail { color: var(--ink-faint); }
        .user-picker__avatar { flex: none; width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; background: oklch(from var(--person-avatar-bg) l c var(--h, 260)); color: oklch(from var(--person-avatar-ink) l c var(--h, 260)); font-size: 10px; font-weight: 600; letter-spacing: .02em; }
        .user-picker__option[aria-selected="true"] { background: var(--selected); }
        .user-picker__empty { padding: 0 8px; height: 36px; display: flex; align-items: center; font: 400 14px/20px var(--font); color: var(--ink-muted); }
        .user-picker__list--inline { position: static; margin-top: 6px; }
      `}</style>;
  if (props.inlineList) return <div class={`user-picker-inline ${props.class ?? ""}`}>
    <div class="user-picker">{field()}</div>
    {list()}
    {styles}
  </div>;
  return <div class={`user-picker ${props.class ?? ""}`}>
    {field()}
    {list()}
    {styles}
  </div>;
}
