import { Show } from "solid-js";
import { impersonationStatus } from "../ImpersonationBanner";
import { Icon } from "../ui/Icon";
import { closeThreadWithUndo, type ThreadTarget } from "./thread-actions";

/** "Close thread" in the header of an open thread. */
export function CloseThreadButton(props: { thread: ThreadTarget }) {
  return (
    // The gateway refuses a close while an admin views the app as another person.
    <Show when={!impersonationStatus()?.active}>
      <button type="button" class="thread-header-close" title="Close thread"
        onClick={() => void closeThreadWithUndo(props.thread, { fromHeader: true })}>
        <Icon name="check" aria-hidden="true" /><span>Close thread</span>
      </button>
    </Show>
  );
}
