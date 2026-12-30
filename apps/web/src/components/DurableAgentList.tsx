/* The sidebar of natural conversations: the one list, with the agents and the rooms as its sources. */
import type { JSX } from "solid-js";
import type { Screen } from "../lib/unread";
import { agentSource } from "./sidebar/agents";
import { roomSource } from "./sidebar/rooms";
import { SidebarList, type SidebarMenuProps } from "./sidebar/SidebarList";

export type { SidebarMenuProps };

export function DurableAgentList(props: {
  selectedId?: string;
  selectedPath: string;
  visible: boolean;
  /** The conversation on the screen. */
  screen: Screen;
  now: number;
  relativeTime: (timestamp: number, now: number) => string;
  Menu: (props: SidebarMenuProps) => JSX.Element;
  dismissMenu: () => void;
  onSelect?: () => void;
  announceFinish: (text: string) => void;
}) {
  return (
    <SidebarList label="Your agents" Menu={props.Menu} dismissMenu={props.dismissMenu}
      // Before the first answer of the gateway, the rooms come before the agents.
      sources={[roomSource(props), agentSource(props)]} />
  );
}
