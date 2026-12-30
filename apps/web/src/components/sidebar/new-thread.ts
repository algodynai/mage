/* "New thread" of the sidebar: for an agent with continuous sessions, or a room, whose threads are items. */
import { useNavigate } from "@solidjs/router";
import { startThread, type ThreadOwner } from "../chat/thread-actions";
import { impersonationStatus } from "../ImpersonationBanner";

/** Starts a thread and opens it. `onSelect` closes the phone sidebar. */
export function useNewThread(onSelect?: () => void) {
  const navigate = useNavigate();
  return (owner: ThreadOwner, group?: string) => void startThread(owner, {
    group, open: (href) => { navigate(href); onSelect?.(); },
  });
}

/** The first action of a row menu. The gateway refuses a start while an admin views the app as another person. */
export const newThreadAction = (run: () => void) => impersonationStatus()?.active ? undefined
  : { label: "New thread", icon: "message-square-plus" as const, run };
