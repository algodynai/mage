import { createSignal } from "solid-js";
import { setOpenLoopRead, type OpenLoop } from "../../api/open-loops";
import type { GatewayName } from "../../api/gateway";
import { refreshAgentActivity } from "../../lib/agent-activity";
import { at } from "./linked";

/** A mark of this page. `until` is set when the gateway has it: the number of the last list read without it. */
type Mark = { read: boolean; text: string; gateway: GatewayName; until?: number };

/**
 * The read state of the waiting loops: what the gateway says, with the marks of this page over it. A mark shows at
 * once, and stays until a list read that started after its save. It counts only for the text that the user saw.
 */
export function createReadMarks(count: (gateway: GatewayName) => number) {
  const [marks, setMarks] = createSignal<ReadonlyMap<string, Mark>>(new Map());
  const saved = new Map<string, Mark>();
  /** The last save of each loop: the next one waits for it, so that the last mark wins. */
  const saves = new Map<string, Promise<void>>();
  const put = (id: string, mark: Mark | undefined) => setMarks((current) => {
    const next = new Map(current);
    if (mark) next.set(id, mark);
    else next.delete(id);
    return next;
  });

  return {
    read: (item: OpenLoop) => {
      const mark = marks().get(item.id);
      return mark?.text === item.text ? mark.read : item.read === true;
    },
    /** A list of a gateway arrived, from the read with this number. */
    listed: (gateway: GatewayName, read: number) => {
      const current = (mark: Mark) => mark.gateway !== gateway || mark.until === undefined || mark.until >= read;
      // A saved mark that the list covers is history: a later failure goes back to the list.
      for (const [id, mark] of saved) if (!current(mark)) saved.delete(id);
      setMarks((marks) => new Map([...marks].filter(([, mark]) => current(mark))));
    },
    /** Rejects when the gateway does not take the mark. The state before it then shows again. */
    save: (item: OpenLoop, read: boolean) => {
      const { id, text, gateway } = item;
      const mark: Mark = { read, text, gateway };
      put(id, mark);
      const save = (saves.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
        try {
          await at(gateway, () => setOpenLoopRead(item, read));
        } catch (error) {
          // A newer mark of this loop stands on its own.
          if (marks().get(id) === mark) put(id, saved.get(id));
          throw error;
        }
        mark.until = count(gateway);
        saved.set(id, mark);
        refreshAgentActivity();
      });
      saves.set(id, save);
      return save;
    },
  };
}
