import { expect, it } from "vitest";
import { suffixAgentIds } from "./remote.js";

it("suffixes every agent ID of a remote agent run detail", () => {
  const detail = {
    agentId: "pom", callerAgentId: "lead", waitingFor: [{ agentId: "sam" }], origin: { agentId: "lead" },
    steps: { items: [{ agentId: "x" }], live: null },
  };

  expect(suffixAgentIds(detail, "Mac-Studio")).toEqual({
    agentId: "pom@Mac-Studio", callerAgentId: "lead@Mac-Studio", waitingFor: [{ agentId: "sam@Mac-Studio" }],
    origin: { agentId: "lead@Mac-Studio" }, steps: { items: [{ agentId: "x@Mac-Studio" }], live: null },
  });
});

it("suffixes the askable agents of a linked gateway and keeps its instructions", () => {
  const body = {
    agents: [{ id: "gordon", name: "Gordon", avatar: "/api/agents/gordon/avatar" }, { id: "lode", name: "Lode" }],
    instructions: "<available_agents>\n- gordon: Gordon\n</available_agents>",
  };

  expect(suffixAgentIds(body, "Mac-Studio")).toEqual({
    agents: [
      { id: "gordon@Mac-Studio", name: "Gordon", avatar: "/api/agents/gordon%40Mac-Studio/avatar", gateway: "Mac-Studio" },
      { id: "lode@Mac-Studio", name: "Lode", gateway: "Mac-Studio" },
    ],
    instructions: "<available_agents>\n- gordon: Gordon\n</available_agents>",
  });
});
