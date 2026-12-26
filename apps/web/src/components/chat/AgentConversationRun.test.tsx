// @vitest-environment jsdom
import { render } from "solid-js/web";
import { waitFor } from "@testing-library/dom";
import { expect, it, vi } from "vitest";
import { AgentConversationRun } from "./AgentConversationRun";
import { createAgentRunStack } from "./agent-run-stack";

it.each([
  ["pom", "Laptop", "/api/rooms/launch/agent-runs/ar_1"],
  ["pom@Studio", undefined, "/api/relay/gateways/Studio/api/rooms/launch/agent-runs/ar_1"],
])("reads a room run in the panel of %s from the gateway that hosts the room", async (panelAgent, askedGateway, url) => {
  const fetch = vi.fn(async (_url: string) => Response.json({}, { status: 404 }));
  vi.stubGlobal("fetch", fetch);
  const root = document.body.appendChild(document.createElement("div"));
  const stack = createAgentRunStack({});
  stack.show({ id: "ar_1", agentId: "jony", name: "Jony", callerAgentId: panelAgent, gateway: askedGateway,
    origin: { kind: "room", agentId: "pom", roomId: panelAgent.includes("@") ? "launch@Studio" : "launch", room: "Launch review",
      request: "Check", user: { name: "Thinh" } } });
  const dispose = render(() => <AgentConversationRun state={{ ...stack, agentId: panelAgent, revision: () => 0, refresh: async () => {} }}
    entry={stack.top()!} mode="simple" canStop onClose={() => {}} />, root);
  try {
    await waitFor(() => expect(fetch.mock.calls.map(([called]) => called)).toEqual([url]));
  } finally {
    dispose();
    root.remove();
    vi.unstubAllGlobals();
  }
});
