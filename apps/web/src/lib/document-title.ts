import { platformName } from "@mage/shared/branding";
import { createSignal } from "solid-js";
import { stripBase } from "./path";

/**
 * The name of the extension item whose chat page is open. It titles the browser tab in place of the agent.
 * A link to a thread starts empty, so the tab names no agent before the chat page knows what the thread is.
 */
export const [chatItemTitle, setChatItemTitle] = createSignal<string | undefined>(
  new URLSearchParams(globalThis.location?.search).has("thread") ? "" : undefined);

const sectionRoutes: Array<[RegExp, string]> = [
  [/^\/open-loops$/, "Open loops"],
  [/^\/agents$/, "Agents"],
  [/^\/agent-conversations(?:\/[^/]+)?$/, "Agent Conversations"],
  [/^\/rooms\/[^/]+(?:\/[^/]+)?$/, "Rooms"],
  [/^\/dashboards(?:\/.*)?$/, "Dashboards"],
  [/^\/skills(?:\/.*)?$/, "Skills"],
  [/^\/settings\/(?:admin\/)?skills$/, "Skills"],
  [/^\/teams$/, "Teams"],
  [/^\/settings\/admin\/teams$/, "Teams"],
  [/^\/settings\/admin\/users$/, "Users"],
  [/^\/settings\/general$/, "Account settings"],
  [/^\/settings\/(?:admin\/)?features$/, "Features"],
  [/^\/settings\/(?:admin\/)?agent-conversations$/, "Agent Conversations"],
  [/^\/settings\/admin\/projects$/, "Projects"],
  [/^\/login$/, "Sign in"],
];

export function buildTitle(segments: (string | undefined | null)[], brandingName?: string | null): string {
  return [
    ...segments
      .filter((segment): segment is string => Boolean(segment?.trim()))
      .map((segment) => segment.trim()),
    platformName({ name: brandingName }),
  ].join(" — ");
}

export function sectionForPath(pathname: string): string | undefined {
  const path = stripBase(pathname);
  return sectionRoutes.find(([pattern]) => pattern.test(path))?.[1];
}

export function documentTitle(options: {
  pathname: string;
  brandingName?: string | null;
  agentName?: string | null;
  devPrefix?: string;
  roomName?: string;
}): string {
  const path = stripBase(options.pathname);
  const agentName = /^\/chat\/[^/]+(?:\/[^/]+)?$/.test(path)
    ? options.agentName
    : undefined;
  const title = buildTitle([
    agentName,
    options.roomName,
    sectionForPath(path),
  ], options.brandingName);
  const devPrefix = import.meta.env.VITE_MAGE_DEV === "true"
    ? `[DEV :${import.meta.env.VITE_MAGE_UI_PORT ?? "?"}] ` : "";
  return `${options.devPrefix ?? devPrefix}${title}`;
}
