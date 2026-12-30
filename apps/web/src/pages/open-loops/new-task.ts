import { createSignal, onCleanup } from "solid-js";
import { createChatAttachmentRuntime } from "../../lib/chat-runtime";
import type { createAgents } from "./agents";
import type { createOpenLoops } from "./list-state";
import { attempt, sendTask, type Recipient, type Sending } from "./reply";

type TaskDraft = Sending & {
  text: string;
  to?: Recipient;
  /** The agent when the text started. A link can end while the user types, and the text must not change its way. */
  agent?: Recipient;
};

/** The New task box of the page. Its text, files and agent stay while the page is open. */
export function createNewTask(
  agents: ReturnType<typeof createAgents>, state: Pick<ReturnType<typeof createOpenLoops>, "show" | "refresh">,
) {
  const [open, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal<TaskDraft>({ text: "" });
  const patch = (change: Partial<TaskDraft>) => setDraft((current) => ({ ...current, ...change }));
  const files = createChatAttachmentRuntime();
  onCleanup(files.clearFiles);
  const started = () => draft().text || files.pendingFiles().length;
  const agent = () => draft().to ?? (started() ? draft().agent : undefined) ?? agents.first();
  return {
    isOpen: open,
    draft,
    files,
    agent,
    open: () => {
      if (!open() && agents.failed()) void agents.load();
      setOpen(true);
    },
    close: () => setOpen(false),
    type: (text: string) => patch({ text, agent: agent() }),
    attach: (added: FileList) => {
      const to = agent();
      files.attachFiles(added);
      patch({ agent: to });
    },
    pick: (to: Recipient) => patch({ to, error: undefined }),
    /** True when the task started. The send goes on also when the page goes. */
    send: async () => {
      const { sending, ...current } = draft();
      const text = current.text.trim();
      const to = agent();
      const pending = files.pendingFiles();
      if (sending || (!text && !pending.length) || !to) return false;
      files.setUploadingFiles(true);
      files.setUploadError("");
      const sent = await attempt(current, patch, to.id, text, (id) => sendTask(to, text, id, pending),
        pending.map(({ id }) => id));
      files.setUploadingFiles(false);
      // A refused drop told to wait for this send.
      files.setUploadError("");
      if (!sent) {
        // The open box shows the reason.
        if (!open()) state.show({ text: `Couldn’t send to ${to.name}`, failed: true });
        return false;
      }
      files.clearFiles();
      setDraft({ text: "" });
      setOpen(false);
      state.show({ text: `Sent to ${to.name}` });
      void state.refresh();
      return true;
    },
  };
}
