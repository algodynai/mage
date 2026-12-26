import { createSignal } from "solid-js";
import type { AgentRun, AgentRunDetail } from "@mage/shared/types";
import type { RoomRef } from "../../api/rooms";
import type { TraceDisclosures } from "./TraceView";

/** One run on the stack, with what Back must restore. */
export type OpenAgentRun = {
  run: Pick<AgentRun, "id" | "agentId" | "name" | "avatar" | "gateway"> & Partial<Pick<AgentRun, "conversationId" | "callerAgentId">> & {
    origin?: AgentRun["origin"];
    /** Set when the run opens from a room pill, which has no origin. */
    room?: RoomRef;
  };
  disclosures: TraceDisclosures;
  scrollTop: number;
  detail?: AgentRunDetail;
  /** The run whose row gets the focus when this run shows again. */
  returnTo?: string;
};

/** The open runs, one on top of the other. `list` is the list below the stack and gets the run to focus. */
export function createAgentRunStack(list: { returnTo?: string }) {
  const [stack, setStack] = createSignal<OpenAgentRun[]>([]);
  const entry = (run: OpenAgentRun["run"]): OpenAgentRun => ({ run, disclosures: new Map(), scrollTop: 0 });
  return {
    top: () => stack().at(-1),
    parent: () => stack().at(-2),
    /** Replaces the stack: one run, or the list. */
    show(run?: OpenAgentRun["run"]) {
      if (run) list.returnTo = run.id;
      else if (!stack().length) return;
      setStack(run ? [entry(run)] : []);
    },
    /** Puts a run on top of the list or of the open run. */
    push(run: OpenAgentRun["run"]) {
      const current = stack().at(-1);
      if (current) current.returnTo = run.id;
      else list.returnTo = run.id;
      setStack([...stack(), entry(run)]);
    },
    back() { setStack(stack().slice(0, -1)); },
  };
}

export type AgentRunStack = ReturnType<typeof createAgentRunStack>;
