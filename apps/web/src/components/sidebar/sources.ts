/* The kinds of item of the sidebar. The list and the group page get them here. */
import type { Screen } from "../../lib/unread";
import { agentSource } from "./agents";
import { extensionSource } from "./extensions";
import type { SidebarSourceFactory } from "./items";
import { roomSource } from "./rooms";
import { threadSource } from "./threads";

export type SidebarSourceProps = Parameters<typeof agentSource>[0] & Parameters<typeof roomSource>[0] & { screen: Screen };

/** Before the first answer of the gateway, the rooms come before the agents. */
export const sidebarSources = (props: SidebarSourceProps): SidebarSourceFactory[] => [threadSource(props), roomSource(props), extensionSource(props), agentSource(props)];
