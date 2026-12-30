import { expect, it } from "vitest";
import { agentLayout, applyAgentLayout } from "./sidebar-arrangement.js";

const arrangement = {
  items: ["room//hall", "group/a", "agent/ada", "plant/basil", "agent/bo", "group/b", "agent/cy", "agent/di"],
  pinned: ["plant/basil", "agent/ada", "group/b", "room//hall", "agent/cy"],
  groups: [
    { id: "a", name: "A", items: ["plant/mint", "agent/bo"] },
    { id: "b", name: "B", items: ["agent/di", "room//den"] },
  ],
};

it("puts a new agent order into the slots of the agents and moves no other item", () => {
  // `bo` is deleted, `new` follows `cy`, and `cy` moves to the front.
  const layout = {
    agentIds: ["cy", "new", "ada", "di"], pinned: ["room//hall", "cy", "new"],
    groups: [{ id: "b", name: "Beds", agentIds: ["new"] }, { id: "c", name: "C", agentIds: ["di"] }],
  };
  const next = applyAgentLayout(arrangement, layout);
  expect(next).toEqual({
    // The removed group `a` leaves its members in the list. `new` had no place, so it follows `cy`.
    items: ["room//hall", "agent/cy", "agent/new", "plant/basil", "group/b", "group/c", "agent/ada", "agent/di"],
    pinned: ["plant/basil", "room//hall", "group/b", "agent/cy", "agent/new"],
    groups: [{ id: "b", name: "Beds", items: ["agent/new", "room//den"] }, { id: "c", name: "C", items: ["agent/di"] }],
  });
  expect(agentLayout(next)).toEqual(layout);
});

it("keeps every item in place when the agent layout did not change", () => {
  expect(applyAgentLayout(arrangement, agentLayout(arrangement))).toEqual(arrangement);
});
