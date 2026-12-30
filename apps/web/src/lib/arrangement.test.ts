import { describe, expect, it } from "vitest";
import { addGroup, keepLeftOut, orderedGroups, move, reorder, step, ungroup, toTopOfGroup, restoreKey } from "./arrangement";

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

  it("orders the groups by their keys in the items, and one without a place first", () => {
    const lab = { id: "lab", name: "Lab", items: [] };
    const den = { id: "den", name: "Den", items: [] };
    const names = (items: string[]) => orderedGroups({ items, pinned: [], groups: [lab, den] }).map((group) => group.name);
    expect(names(["group/den", "agent/ada", "group/lab"])).toEqual(["Den", "Lab"]);
    expect(names(["agent/ada", "group/lab"])).toEqual(["Den", "Lab"]);
  });
});

describe("changes of the one list", () => {
  const lab = { id: "lab", name: "Lab", items: ["room//den", "agent/cy"] };
  const start = { items: ["agent/ada", "group/lab", "agent/cy", "agent/bo", "room//den"], pinned: ["agent/cy"], groups: [lab] };

  it("leaves the items of an ungrouped group at its place, in their order, with their pins", () => {
    expect(ungroup(start, "lab")).toEqual({
      items: ["agent/ada", "room//den", "agent/cy", "agent/bo"], pinned: ["agent/cy"], groups: [],
    });
  });

  it("puts a new group at the top, or at the place of the item that it takes", () => {
    const group = { id: "den", name: "Den" };
    expect(addGroup(start, group).items[0]).toBe("group/den");
    const taken = addGroup(start, group, "agent/bo");
    expect(taken.items).toEqual(["agent/ada", "group/lab", "agent/cy", "group/den", "agent/bo", "room//den"]);
    expect(taken.groups.at(-1)).toEqual({ id: "den", name: "Den", items: ["agent/bo"] });
    // A group cannot be in a group: the new one comes after the group that had the item.
    const fromGroup = addGroup(start, group, "agent/cy");
    expect(fromGroup.items.slice(1, 3)).toEqual(["group/lab", "group/den"]);
    expect(fromGroup.groups[0]!.items).toEqual(["room//den"]);
  });

  it("steps an item past the next row, into an open group, out at its edge, and past a closed group", () => {
    const view = { pinned: ["agent/p", "group/x"], top: ["agent/ada", "group/lab", "agent/bo"], groups: { lab: ["room//den", "agent/cy"] } };
    const go = (key: string, by: -1 | 1, closed: string[] = []) => step(view, key, by, new Set(closed));
    expect(go("agent/ada", 1)).toEqual({ to: { group: "lab" }, order: ["agent/ada", "room//den", "agent/cy"] });
    expect(go("agent/bo", -1)).toEqual({ to: { group: "lab" }, order: ["room//den", "agent/cy", "agent/bo"] });
    expect(go("agent/ada", 1, ["lab"])).toEqual({ to: {}, order: ["group/lab", "agent/ada", "agent/bo"] });
    expect(go("room//den", 1)).toEqual({ to: { group: "lab" }, order: ["agent/cy", "room//den"] });
    expect(go("room//den", -1)).toEqual({ to: {}, order: ["agent/ada", "room//den", "group/lab", "agent/bo"] });
    expect(go("agent/cy", 1)).toEqual({ to: {}, order: ["agent/ada", "group/lab", "agent/cy", "agent/bo"] });
    expect(go("group/lab", 1)).toEqual({ to: {}, order: ["agent/ada", "agent/bo", "group/lab"] });
    expect(go("group/x", -1)).toEqual({ to: "pinned", order: ["group/x", "agent/p"] });
    expect(go("agent/ada", -1)).toBeUndefined();
    expect(go("agent/p", -1)).toBeUndefined();
  });

  it("moves a key to the pins, into a group and back to the list", () => {
    const pinned = move(start, "group/lab", "pinned", ["group/lab", "agent/cy"]);
    expect(pinned.pinned).toEqual(["group/lab", "agent/cy"]);
    const grouped = move(start, "agent/cy", { group: "lab" }, ["agent/cy", "room//den"]);
    expect(grouped.pinned).toEqual([]);
    expect(grouped.groups[0]!.items).toEqual(["agent/cy", "room//den"]);
    const out = move(start, "room//den", {}, ["room//den", "agent/ada", "group/lab", "agent/bo"]);
    expect(out.groups[0]!.items).toEqual(["agent/cy"]);
    expect(out.items).toEqual(["room//den", "agent/ada", "agent/cy", "group/lab", "agent/bo"]);
  });
});

describe("toTopOfGroup", () => {
  const current = {
    items: ["group/a", "group/b", "agent/x"], pinned: ["agent/x"],
    groups: [{ id: "a", name: "A", items: ["room/1"] }, { id: "b", name: "B", items: ["agent/x", "agent/y"] }],
  };

  it("puts the key first in the group, out of its old group and the pins", () => {
    expect(toTopOfGroup(current, "agent/x", "a")).toEqual({
      items: ["group/a", "group/b", "agent/x"], pinned: [],
      groups: [{ id: "a", name: "A", items: ["agent/x", "room/1"] }, { id: "b", name: "B", items: ["agent/y"] }],
    });
  });

  it("changes nothing when the group is gone", () => {
    expect(toTopOfGroup(current, "agent/x", "gone")).toBe(current);
  });
});

describe("restoreKey", () => {
  const before = { items: ["a", "t", "b", "group/g"], pinned: ["b", "t", "a"], groups: [{ id: "g", name: "G", items: ["x", "t"] }] };

  it("puts one key back in the list, the pins and its group, and keeps the other moves", () => {
    const now = { items: ["b", "a", "group/g"], pinned: ["a", "b"], groups: [{ id: "g", name: "G", items: ["y", "x"] }] };
    expect(restoreKey(now, before, "t")).toEqual({
      items: ["b", "a", "t", "group/g"], pinned: ["a", "b", "t"], groups: [{ id: "g", name: "G", items: ["y", "x", "t"] }],
    });
  });

  it("does not bring back another key that left, and drops the group place of a group that is gone", () => {
    const now = { items: ["a"], pinned: [], groups: [] };
    expect(restoreKey(now, before, "t")).toEqual({ items: ["a", "t"], pinned: ["t"], groups: [] });
  });

  it("moves a key that got a new place meanwhile", () => {
    const now = { items: ["t", "a", "b"], pinned: [], groups: [] };
    expect(restoreKey(now, before, "t").items).toEqual(["a", "t", "b"]);
  });
});
