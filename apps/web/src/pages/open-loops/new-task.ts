import { createSignal } from "solid-js";
import type { createAgents } from "./agents";
import type { createOpenLoops } from "./list-state";
import { attempt, sendTask, type Recipient, type Sending } from "./reply";

type TaskDraft = Sending & {
  text: string;
  to?: Recipient;
  /** The agent when the text started. A link can end while the user types, and the text must not change its way. */
  agent?: Recipient;
};

/** The New task box of the page. Its text and agent stay while the page is open. */
export function createNewTask(
  agents: ReturnType<typeof createAgents>, state: Pick<ReturnType<typeof createOpenLoops>, "show" | "refresh">,
) {
  const [open, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal<TaskDraft>({ text: "" });
  const patch = (change: Partial<TaskDraft>) => setDraft((current) => ({ ...current, ...change }));
  const agent = () => draft().to ?? (draft().text ? draft().agent : undefined) ?? agents.first();
  return {
    isOpen: open,
    draft,
    agent,
    open: () => {
      if (!open() && agents.failed()) void agents.load();
      setOpen(true);
    },
    close: () => setOpen(false),
    type: (text: string) => patch({ text, agent: agent() }),
    pick: (to: Recipient) => patch({ to, error: undefined }),
    /** True when the task started. The send goes on also when the page goes. */
    send: async () => {
      const { sending, ...current } = draft();
      const text = current.text.trim();
      const to = agent();
      if (sending || !text || !to) return false;
      if (!await attempt(current, patch, to.id, text, (id) => sendTask(to, text, id))) {
        // The open box shows the reason.
        if (!open()) state.show({ text: `Couldn’t send to ${to.name}`, failed: true });
        return false;
      }
      setDraft({ text: "" });
      setOpen(false);
      state.show({ text: `Sent to ${to.name}` });
      void state.refresh();
      return true;
    },
  };
}
