import { describe, expect, it } from "vitest";
import { addGroup, keepLeftOut, moveGroup, orderedGroups, reorder } from "./arrangement";

describe("sidebar arrangement changes", () => {
  it("moves the items on screen in their own slots, and other keys keep their places", () => {
    const next = reorder({
      items: ["agent/ada", "thread//agent/ada/t1", "agent/bo", "recipe/soup", "agent/cy"],
      pinned: [], groups: [],
    }, ["agent/cy", "agent/ada", "agent/bo"], "agent/cy");
    expect(next.items).toEqual(["agent/cy", "thread//agent/ada/t1", "agent/ada", "recipe/soup", "agent/bo"]);
  });

  it("gives a place only to the moved key without one, and to the keys beside its drop", () => {
    const next = reorder({ items: ["agent/ada", "agent/bo"], pinned: [], groups: [] },
      ["agent/new1", "agent/new2", "agent/bo", "agent/new3", "agent/ada"], "agent/bo");
    expect(next.items).toEqual(["agent/new2", "agent/bo", "agent/new3", "agent/ada"]);
  });

  it("keeps the place, group and pin of a key that an answer leaves out, until the answer has it again", () => {
    const kept = {
      items: ["agent/ada", "agent/bo@far", "agent/cy", "room/far/den"],
      pinned: ["room/far/den", "agent/ada"],
      groups: [
        { id: "lab", name: "Lab", items: ["agent/bo@far", "agent/cy"] },
        { id: "old", name: "Old", items: ["room/far/den"] },
      ],
    };
    const answer = {
      items: ["agent/new", "agent/ada", "agent/cy"], pinned: ["agent/ada"],
      groups: [{ id: "lab", name: "Lab", items: ["agent/cy"] }],
    };
    const away = keepLeftOut(answer, kept);
    expect(away).toEqual({
      items: ["agent/new", "agent/ada", "agent/bo@far", "agent/cy", "room/far/den"],
      pinned: ["room/far/den", "agent/ada"],
      groups: [{ id: "lab", name: "Lab", items: ["agent/bo@far", "agent/cy"] }],
    });
    // The answer has bo again, without its group and at another place.
    expect(keepLeftOut({ ...answer, items: ["agent/bo@far", "agent/ada", "agent/cy"] }, away)).toMatchObject({
      items: ["agent/new", "agent/bo@far", "agent/ada", "agent/cy", "room/far/den"],
      groups: [{ items: ["agent/cy"] }],
    });
  });

  it("orders the groups by their keys in the items, puts a new group last, and one without a place first", () => {
    const lab = { id: "lab", name: "Lab", items: [] };
    const den = { id: "den", name: "Den", items: [] };
    const start = { items: ["group/den", "agent/ada", "group/lab"], pinned: [], groups: [lab, den] };
    const names = (value: Parameters<typeof orderedGroups>[0]) => orderedGroups(value).map((group) => group.name);
    expect(names(start)).toEqual(["Den", "Lab"]);
    const added = addGroup(start, { id: "new", name: "New" }, "agent/ada");
    expect(names(added)).toEqual(["Den", "Lab", "New"]);
    expect(added.items.at(-1)).toBe("group/new");
    expect(added.groups.at(-1)!.items).toEqual(["agent/ada"]);
    const moved = moveGroup(added, "new", -1);
    expect(moved.items).toEqual(["group/den", "agent/ada", "group/new", "group/lab"]);
    expect(names({ ...start, items: ["agent/ada", "group/lab"] })).toEqual(["Den", "Lab"]);
  });
});
