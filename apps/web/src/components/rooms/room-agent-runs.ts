import { onCleanup } from "solid-js";
import { rawAgentId } from "../../api/gateway";
import { subscribeToRealtime } from "../../api/realtime-client";
import { fetchRoomAgentRuns, type RoomRef } from "../../api/rooms";
import { createAgentRunList } from "../chat/agent-conversations";

/** The agent runs of a room, kept current by the live events of the gateway. */
export function createRoomAgentRuns(room: RoomRef) {
  const state = createAgentRunList((signal) => fetchRoomAgentRuns(room, signal));
  function changed() {
    state.revise();
    void state.refresh();
  }
  onCleanup(subscribeToRealtime({
    interests: [{ type: "agent_runs" }],
    onEvent: (event) => {
      if (event.type === "agent_run_changed" && event.roomId && rawAgentId(event.roomId, room.gateway) === room.id) changed();
    },
    onReconnect: changed,
  }));
  return state;
}
