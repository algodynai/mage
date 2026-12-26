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
