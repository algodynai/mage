/* What the one list of the sidebar knows about an item. The list has no code for a kind of item. */
import type { JSX } from "solid-js";
import type { IconName } from "../ui/Icon";

export type SidebarFace = "hash" | { icon: IconName } | { avatar: () => JSX.Element };

export type SidebarAction = { label: string; icon?: IconName; danger?: boolean; disabled?: boolean; note?: string; run: () => void };

/** The fields are read where they show, so a getter keeps its row current. */
/** What only the ⌘K palette needs. An item without it is not a result. */
export type SidebarPalettePart = {
  /** The time of its last message. Absent without a message. */
  at?: number;
  /** The agent or room of a thread. */
  owner?: string;
  /** A main chat: it has the large face, and its name matches come first. */
  main?: boolean;
};

export type SidebarItem = {
  readonly key: string;
  readonly name: string;
  readonly face: SidebarFace;
  /** The face of its tile and of the group page, with a small badge. A spinner takes the place of the badge. */
  readonly big?: { face: SidebarFace; badge: IconName };
  /** What the item is, in a word or two. The group page shows it. */
  readonly about?: string;
  /** Its last message, for the group page. Absent when the message is not known. */
  readonly preview?: string;
  readonly href: string;
  /** The second line. An item with it has a row of two lines. */
  readonly line?: () => JSX.Element;
  readonly time?: { at: number; label: string };
  readonly gateway?: string;
  readonly palette?: SidebarPalettePart;
  readonly unread: boolean;
  /** A question of the item waits for the person. Such an item is also `unread`, so it has the dot. */
  readonly needsYou?: boolean;
  readonly working: boolean;
  /** The unread state for its group, when the row holds its own one back. */
  readonly news?: boolean;
  /** What a screen reader hears after the name, about the work and the news. */
  readonly status?: string;
  /** The text of a pinned tile on hover. */
  readonly tooltip?: string;
  /** The page of this item is open. */
  readonly selected: boolean;
  /** The end of a run: the spinner fades out, then the line and the dot come in. */
  readonly phase?: "closing" | "released";
  /** The action at the top of its menu, with a line below it. */
  readonly first?: SidebarAction;
  readonly actions?: SidebarAction[];
  rename?: (name: string) => void;
  /** The label of the name field. "Room name" when it is absent. */
  readonly renameLabel?: string;
  /** The longest name. 200 characters when it is absent. */
  readonly nameLimit?: number;
  onClick?: (event: MouseEvent) => void;
  /** The pointer or the focus is on the row. `now` is false for a pointer that can pass by. */
  onIntent?: (now: boolean) => void;
  onIntentEnd?: () => void;
  /** Content that takes the place of the row for a time. */
  readonly replacement?: () => JSX.Element;
  /** Content under the row. */
  readonly footnote?: () => JSX.Element;
};

export type SidebarEntry = {
  label: string;
  icon: IconName;
  order: number;
  href?: string;
  run?: () => void;
  /** A question with its answers, under a title. An entry with them has no `href` and no `run`. */
  title?: string;
  /** The placeholder of a field that filters the choices by name. No field without it. */
  search?: string;
  /** Read at the click, so a getter gives the choices of that moment. */
  choices?: SidebarChoice[];
};

/** A choice opens `href`, or else it calls `run`. */
export type SidebarChoice = { label: string; face?: SidebarFace; gateway?: string; href?: string; run?: () => void };

/** The items of one kind. */
export type SidebarSource = {
  /** The keys of the items that show, in their order before the arrangement places them. */
  keys: () => string[];
  item: (key: string) => SidebarItem | undefined;
  /** True after the first read of the items ended. A source without it has its items at once. */
  loaded?: () => boolean;
  /** The load state, at the top of the list. A group page passes its group. */
  notice?: (group?: string) => JSX.Element;
  /** The entries of the New menu. From the Add menu of a group page, the new item goes to that group. */
  entries?: (group?: string) => SidebarEntry[];
  /** The text for a group whose items the source holds back. Undefined for a key that it does not hold back. */
  heldBack?: (key: string) => string | undefined;
  /** Dialogs. */
  overlay?: () => JSX.Element;
};

/** What the list does for a source. */
export type SidebarHost = {
  root: () => HTMLElement;
  /** A save of the arrangement runs. */
  saving: () => boolean;
  /** No move and no read while an item goes away. */
  lock: (locked: boolean) => void;
  /** Animates the rows of an item out. Gives the next or previous key that `accept` takes. */
  leave: (key: string, accept: (key: string) => boolean, gone: (neighbour?: string) => void) => void;
  /** For an item that is gone for good. */
  forget: (key: string) => void;
  focus: (key: string) => void;
  announce: (message: string) => void;
  dismissMenu: () => void;
  refresh: () => void;
};

export type SidebarSourceFactory = (host: SidebarHost) => SidebarSource;
