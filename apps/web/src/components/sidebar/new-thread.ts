/* "New thread" of the sidebar: for an agent with continuous sessions, or a room, whose threads are items. */
import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect, untrack, type Accessor } from "solid-js";
import { roomHref } from "../../api/rooms";
import { rawAgentId } from "../../api/gateway";
import type { ThreadOwner } from "../chat/thread-actions";
import { impersonationStatus } from "../ImpersonationBanner";

/**
 * "New thread" asks the page of the agent or room for a draft, in the navigation state. A page change that
 * a page holds back keeps the request with it.
 */
type DraftState = { newThread?: { group?: string } };

/** Opens the page of the agent or room with a draft on it. `onSelect` closes the phone sidebar. */
export function useNewThread(onSelect?: () => void) {
  const navigate = useNavigate();
  const location = useLocation();
  return (owner: ThreadOwner, group?: string) => {
    const page = owner.agentId !== undefined ? `/chat/${encodeURIComponent(owner.agentId)}`
      : roomHref({ id: rawAgentId(owner.roomId, owner.gateway), gateway: owner.gateway });
    // No second history entry for the address on screen.
    const replace = location.pathname + location.search + location.hash === page;
    navigate(page, { replace, state: { newThread: { group } } satisfies DraftState });
    onSelect?.();
  };
}

/** The page side of `useNewThread`: takes a request one time, when `ready` says that it knows its agent or room. */
export function createDraftRequest(ready: Accessor<boolean>, start: (group?: string) => void) {
  const navigate = useNavigate();
  const location = useLocation<DraftState>();
  let taken: DraftState["newThread"];
  createEffect(() => {
    const request = location.state?.newThread;
    if (!request || request === taken || !ready()) return;
    taken = request;
    untrack(() => {
      const state = { ...location.state };
      delete state.newThread;
      // A reload or Back must not open the draft again.
      navigate(location.pathname + location.search + location.hash, { replace: true, scroll: false, state });
      start(request.group);
    });
  });
}

/** The first action of a row menu. The gateway refuses a start while an admin views the app as another person. */
export const newThreadAction = (run: () => void) => impersonationStatus()?.active ? undefined
  : { label: "New thread", icon: "message-square-plus" as const, run };
