// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import type { RoomRunStatus } from "@mage/shared/types";
import { expect, it, vi } from "vitest";
import { RoomRunPanel } from "./RoomRunPanel";
import { activityDisclosure } from "../chat/activity-test-utils";

it.each(["feed then 404", "404 alone"])("discards held thinking when a room run ends without a reply (%s)", async (end) => {
  const multiUser = end === "feed then 404";
  const run = { agentId: "pilot", messageId: "r_7", runId: "run-1", startedBy: { id: "local", name: "Morgan" } };
  const requestUrl = "/api/rooms/orchard/feed/messages/r_7";
  const runUrl = "/api/rooms/orchard/agents/pilot/run?runId=run-1";
  const confirmed = "Checked the ledger.";
  const held = "**Unreviewed conclusion**";
  let ended = false;
  const fetch = vi.fn(async (url: string) => {
    if (url === runUrl) return ended ? Response.json({ error: "No active run" }, { status: 404 }) : Response.json({
      runId: run.runId,
      items: [{ id: "m_1", text: "", reasoning: [confirmed], toolCalls: [] }],
      live: { text: "", reasoning: [held], toolCalls: [] },
    });
    if (url === requestUrl) return Response.json({
      id: run.messageId, role: "user", sender: "Morgan", timestamp: Date.now(), text: "@pilot check this",
      mentions: [{ agentId: run.agentId, state: ended ? "ended" : "working" }],
    });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetch);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const root = document.body.appendChild(document.createElement("div"));
  const [roomRuns, setRoomRuns] = createSignal<RoomRunStatus[]>([run]);
  const onBack = vi.fn();
  let dispose: (() => void) | undefined;
  try {
    dispose = render(() => <RoomRunPanel room={{ id: "orchard" }}
      selection={{ agentId: run.agentId, messageId: run.messageId, runId: run.runId, name: "Pilot" }}
      status={{ roomRuns: roomRuns() }} mode="full" onOpenRun={() => {}} owner={true} singleUser={!multiUser} onBack={multiUser ? onBack : undefined} onClose={() => {}} />, root);
    const panel = within(root);
    if (multiUser) {
      fireEvent.click(panel.getByRole("button", { name: "Back to room" }));
      expect(onBack).toHaveBeenCalledOnce();
    } else {
      expect(panel.queryByRole("button", { name: "Back to room" })).toBeNull();
    }
    expect(panel.getByText("Thinking…")).toBeTruthy();
    await vi.advanceTimersByTimeAsync(0);
    expect(Boolean(panel.queryByText("Everyone in this room can see this run."))).toBe(multiUser);
    expect(panel.getByText("Checked the ledger")).toBeTruthy();
    expect(panel.getByText("Unreviewed conclusion…")).toBeTruthy();
    expect(panel.getByText("Unreviewed conclusion")).toBeTruthy();

    ended = true;
    if (end === "feed then 404") {
      setRoomRuns([]);
      expect(panel.queryByText("Unreviewed conclusion")).toBeNull();
      expect(panel.getByText("Checked the ledger")).toBeTruthy();
    }
    await vi.advanceTimersByTimeAsync(3_000);
    expect(panel.getByText("Run ended.")).toBeTruthy();
    expect(panel.queryByText("Unreviewed conclusion")).toBeNull();
    expect(panel.getByText("Checked the ledger")).toBeTruthy();
  } finally {
    dispose?.();
    root.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps the first live Activity closed when the CLI trace arrives in separate groups", async () => {
  const snapshot = Promise.withResolvers<Response>();
  const fetch = vi.fn(async (url: string) => url.endsWith("/run?runId=run-1") ? snapshot.promise : Response.json({
    id: "r_7", role: "user", sender: "Morgan", timestamp: Date.now(), text: "Check the orchard.",
  }));
  vi.stubGlobal("fetch", fetch);
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <RoomRunPanel room={{ id: "orchard" }}
    selection={{ agentId: "pilot", messageId: "r_7", runId: "run-1", name: "Pilot" }}
    status={{}} mode="full" onOpenRun={() => {}} owner singleUser onClose={() => {}} />, root);
  try {
    fireEvent.click(activityDisclosure(root, "Thinking…"));
    snapshot.resolve(Response.json({
      runId: "run-1", items: [], live: { text: "", reasoning: [], toolCalls: [], parts: [
        { type: "thinking", thinking: "I should check the orchard." },
        { type: "text", text: "I will inspect the ledger first.", timestamp: 1 },
        { type: "tool", call: { id: "ledger", name: "read", status: "running", label: "Reading the ledger", isError: false } },
      ] },
    }));
    await waitFor(() => expect(activityDisclosure(root, "Reading the ledger…").parentElement)
      .toHaveProperty("open", false));
  } finally {
    dispose();
    root.remove();
    vi.unstubAllGlobals();
  }
});
