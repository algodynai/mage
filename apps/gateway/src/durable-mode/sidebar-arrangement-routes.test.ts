import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { GatewayConfigSchema } from "@mage/shared";
import { ExtensionRuntime } from "../extensions/runtime.js";
import { createSidebarExtensions } from "../extensions/sidebar.js";
import { createSidebarOrderRoutes } from "./sidebar-order.js";
import { createSidebarArrangementRoutes, type SidebarKind } from "./sidebar-arrangement-routes.js";
import { SidebarOrderStore } from "./sidebar-order-store.js";

let dataDir: string;
beforeEach(async () => { dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "sidebar-arrangement-")); });
afterEach(async () => { await fs.rm(dataDir, { recursive: true, force: true }); });

/** An invented kind of item. Each test says what the person can see. */
function plants(...names: string[]): SidebarKind {
  return { kind: "plant", list: async () => ({ items: names.map((name) => ({ key: "plant/" + name })) }) };
}

/** Each call is a new route instance on the same home, as after a restart. */
function open(...kinds: SidebarKind[]) {
  const routes = createSidebarArrangementRoutes({ dataDir, getUserId: async () => undefined, isMultiUser: () => false, kinds });
  return {
    async get() {
      return (await routes.request("/me/sidebar-arrangement")).json();
    },
    put(body: unknown) {
      return routes.request("/me/sidebar-arrangement", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
    },
  };
}

it("orders, groups and pins an invented kind of item and keeps it on a new instance", async () => {
  const garden = plants("basil", "mint", "thyme");
  expect(await open(garden).get()).toEqual({ items: ["plant/basil", "plant/mint", "plant/thyme"], pinned: [], groups: [] });
  const saved = await open(garden).put({
    items: ["plant/thyme", "group/herbs", "plant/basil", "plant/mint"],
    pinned: ["plant/basil"],
    groups: [{ id: "herbs", name: " Herbs ", items: ["plant/mint"] }],
  });
  expect(saved.status).toBe(200);
  const expected = {
    items: ["plant/thyme", "group/herbs", "plant/basil", "plant/mint"],
    pinned: ["plant/basil"],
    groups: [{ id: "herbs", name: "Herbs", items: ["plant/mint"] }],
    updatedAt: expect.any(String),
  };
  expect(await saved.json()).toEqual(expected);
  expect(await open(garden).get()).toEqual(expected);
  expect(await open(plants("sage", "basil", "mint", "thyme")).get())
    .toEqual({ ...expected, items: ["plant/sage", ...expected.items] });
});

const extension = "ext//garden/bed/north";

it("keeps unknown, hidden and failed keys at their places and never returns them", async () => {
  const fish = (...names: string[]): SidebarKind =>
    ({ kind: "fish", list: async () => ({ items: names.map((name) => ({ key: "fish/" + name })) }) });
  const all = open(plants("basil", "mint"), fish("koi"));
  await all.get();
  await all.put({
    items: ["plant/basil", extension, "fish/koi", "group/bed", "plant/mint"],
    pinned: ["fish/koi", extension],
    groups: [{ id: "bed", name: "Bed", items: ["plant/mint", "fish/koi", extension] }],
  });
  const broken: SidebarKind = { kind: "fish", list: async () => { throw new Error("The pond is closed."); } };
  const partly = open(plants("basil"), broken);
  const shown = { items: ["plant/basil", "group/bed"], pinned: [], groups: [{ id: "bed", name: "Bed", items: [] }] };
  expect(await partly.get()).toMatchObject(shown);
  // The person saves only what the answer showed, in a new order.
  const saved = await partly.put({ ...shown, items: ["group/bed", "plant/basil"], pinned: ["group/bed"] });
  expect(await saved.json()).toMatchObject({ items: ["group/bed", "plant/basil"], pinned: ["group/bed"] });
  const seen = open(plants("basil", "mint"), fish("koi"), { kind: "ext", list: async () => ({ items: [{ key: extension }] }) });
  expect(await seen.get()).toMatchObject({
    items: ["group/bed", extension, "fish/koi", "plant/basil", "plant/mint"],
    pinned: ["fish/koi", extension, "group/bed"],
    groups: [{ id: "bed", name: "Bed", items: ["plant/mint", "fish/koi", extension] }],
  });
});

it("changes only the keys that a save names, and drops what a group cannot hold", async () => {
  const garden = plants("basil", "mint", "thyme");
  await open(garden).get();
  await open(garden).put({
    items: ["plant/basil", "plant/mint", "plant/thyme"], pinned: ["plant/thyme", "plant/basil"],
    groups: [{ id: "a", name: "A", items: ["plant/mint"] }, { id: "b", name: "B", items: [] }],
  });
  const saved = await open(garden).put({
    // Group `b` goes away, `plant/basil` loses its pin, and `plant/new` has no place.
    items: ["plant/mint", "plant/basil", "plant/mint", "group/gone"],
    pinned: ["plant/new", "plant/new", "group/gone"],
    groups: [{ id: "a", name: "A", items: ["plant/basil", "group/a", "plant/basil"] }, { id: "c", name: "C", items: ["plant/basil"] }],
  });
  expect(await saved.json()).toMatchObject({
    items: ["group/c", "group/a", "plant/mint", "plant/basil", "plant/thyme"],
    pinned: ["plant/thyme"],
    groups: [{ id: "c", name: "C", items: [] }, { id: "a", name: "A", items: ["plant/basil"] }],
  });
  const stored = await open(plants("basil", "mint", "thyme", "new")).get();
  expect(stored.items.slice(0, 2)).toEqual(["group/c", "plant/new"]);
  expect(stored.pinned).toEqual(["plant/thyme", "plant/new"]);
  expect((await open(garden).put({ items: [], pinned: [] })).status).toBe(400);
  expect((await open(garden).put({ items: [], pinned: [], groups: [{ id: "no/slash", name: "N", items: [] }] })).status).toBe(400);
});

it("removes the keys that an owner calls gone from the list, the group and the pins", async () => {
  await open(plants("basil", "mint", "thyme")).get();
  await open(plants("basil", "mint", "thyme")).put({
    items: ["group/a", "plant/basil", "plant/mint", "plant/thyme"],
    pinned: ["plant/mint"],
    groups: [{ id: "a", name: "A", items: ["plant/thyme"] }],
  });
  const withered: SidebarKind = {
    kind: "plant",
    list: async (_c, stored) => ({
      items: [{ key: "plant/basil" }],
      gone: stored.filter((key) => key === "plant/mint" || key === "plant/thyme"),
    }),
  };
  const left = { items: ["group/a", "plant/basil"], pinned: [], groups: [{ id: "a", name: "A", items: [] }] };
  expect(await open(withered).get()).toMatchObject(left);
  // A reopened item is a new item, at the top, without its old group and pin.
  expect(await open(plants("basil", "mint", "thyme")).get())
    .toMatchObject({ ...left, items: ["plant/mint", "plant/thyme", ...left.items] });
});

it("moves the layout of the old sidebar once, and lets the pin flag of a room decide its first place", async () => {
  await fs.writeFile(path.join(dataDir, "sidebar-order.json"), JSON.stringify({
    agentIds: ["scout", "pilot", "clerk"],
    pinned: ["room//flagged", "pilot", "room//stale", "room//away"],
    groups: [{ id: "a", name: "A", agentIds: ["clerk"] }],
    updatedAt: "2026-08-01T12:00:00.000Z",
  }));
  const kind = (name: string, items: { key: string; pinned?: boolean }[]): SidebarKind =>
    ({ kind: name, list: async () => ({ items }) });
  const threads = kind("thread", [{ key: "thread//agent/pilot/t1" }]);
  const rooms = kind("room", [
    { key: "room//flagged", pinned: true }, { key: "room//stale", pinned: false }, { key: "room//unsaved", pinned: true },
  ]);
  const agents = kind("agent", ["scout", "pilot", "clerk"].map((id) => ({ key: "agent/" + id })));
  const dayOne = {
    items: ["thread//agent/pilot/t1", "room//flagged", "room//stale", "room//unsaved",
      "agent/scout", "agent/pilot", "agent/clerk", "group/a"],
    pinned: ["room//flagged", "agent/pilot", "room//unsaved"],
    groups: [{ id: "a", name: "A", items: ["agent/clerk"] }],
    updatedAt: "2026-08-01T12:00:00.000Z",
  };
  expect(await open(threads, rooms, agents).get()).toEqual(dayOne);
  const file = await fs.readFile(path.join(dataDir, "sidebar-order.json"), "utf8");
  expect(await open(threads, rooms, agents).get()).toEqual(dayOne);
  expect(await fs.readFile(path.join(dataDir, "sidebar-order.json"), "utf8")).toBe(file);
  // A room without a place keeps its pin until its first place. After that, the arrangement decides.
  const later = kind("room", [
    { key: "room//away", pinned: true }, { key: "room//flagged", pinned: false }, { key: "room//stale", pinned: true },
  ]);
  expect(await open(threads, later, agents).get()).toMatchObject({
    items: ["room//away", "thread//agent/pilot/t1", "room//flagged", "room//stale",
      "agent/scout", "agent/pilot", "agent/clerk", "group/a"],
    pinned: ["room//flagged", "agent/pilot", "room//away"],
  });
});

it("moves no room, thread or invented item on a save through the current route", async () => {
  const kind = (name: string, ...keys: string[]): SidebarKind =>
    ({ kind: name, list: async () => ({ items: keys.map((key) => ({ key })) }) });
  const thread = "thread//agent/ada/t1";
  const kinds = () => [kind("thread", thread), kind("room", "room//hall"), kind("plant", "plant/basil"),
    kind("agent", "agent/ada", "agent/bo", "agent/cy")];
  await open(...kinds()).get();
  await open(...kinds()).put({
    items: ["agent/ada", "room//hall", "agent/bo", thread, "agent/cy", "plant/basil", "group/a"],
    pinned: ["plant/basil", thread],
    groups: [{ id: "a", name: "A", items: ["room//hall", thread, "plant/basil"] }],
  });
  const current = createSidebarOrderRoutes({
    dataDir, getUserId: async () => undefined, isMultiUser: () => false, getVisibleAgentIds: async () => ["ada", "bo", "cy"],
  });
  const saved = await current.request("/me/sidebar-order", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentIds: ["cy", "ada", "bo"], pinned: ["ada"], groups: [{ id: "a", name: "A", agentIds: [] }] }),
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).not.toHaveProperty("arrangement");
  // Only the agent slots change: 1, 3 and 5.
  expect(await open(...kinds()).get()).toMatchObject({
    items: ["agent/cy", "room//hall", "agent/ada", thread, "agent/bo", "plant/basil", "group/a"],
    pinned: ["plant/basil", thread, "agent/ada"],
    groups: [{ id: "a", name: "A", items: ["room//hall", thread, "plant/basil"] }],
  });
});

it("puts a new agent first, also after a save", async () => {
  const agents = (...ids: string[]): SidebarKind =>
    ({ kind: "agent", list: async () => ({ items: ids.map((id) => ({ key: "agent/" + id })) }) });
  await open(agents("ada", "bo")).get();
  await open(agents("ada", "bo")).put({ items: ["agent/bo", "agent/ada"], pinned: [], groups: [] });
  expect((await open(agents("ada", "bo", "cy")).get()).items).toEqual(["agent/cy", "agent/bo", "agent/ada"]);
});

it("puts an unpinned item and group at their old places", async () => {
  const garden = plants("basil", "mint", "thyme");
  await open(garden).get();
  const arranged = {
    items: ["plant/thyme", "group/herbs", "plant/basil", "plant/mint"],
    groups: [{ id: "herbs", name: "Herbs", items: [] }],
  };
  await open(garden).put({ ...arranged, pinned: [] });
  await open(garden).put({ ...arranged, pinned: ["plant/basil", "group/herbs"] });
  expect(await open(garden).get()).toMatchObject({ ...arranged, pinned: ["plant/basil", "group/herbs"] });
  await open(garden).put({ ...arranged, pinned: [] });
  expect(await open(garden).get()).toMatchObject({ ...arranged, pinned: [] });
});

it("removes the threads of a deleted agent and restores them on rollback", async () => {
  const keys = ["agent/ada", "agent/bo", "thread//agent/ada/t1", "thread//agent/bo/t2"];
  const all: SidebarKind[] = ["agent", "thread"].map((name) =>
    ({ kind: name, list: async () => ({ items: keys.filter((key) => key.startsWith(name + "/")).map((key) => ({ key })) }) }));
  await open(...all).get();
  await open(...all).put({
    items: keys, pinned: ["thread//agent/ada/t1"], groups: [{ id: "a", name: "A", items: ["thread//agent/ada/t1"] }],
  });
  const before = await open(...all).get();
  const store = new SidebarOrderStore(dataDir);
  const restore = await store.removeAgent("ada");
  expect(await store.readArrangement()).toMatchObject({
    items: ["group/a", "agent/bo", "thread//agent/bo/t2"], pinned: [], groups: [{ id: "a", name: "A", items: [] }],
  });
  await restore!();
  expect(await open(...all).get()).toEqual(before);
});

it("keeps the file readable after a save of a key with an empty name", async () => {
  await open(plants("basil")).get();
  expect((await open(plants("basil")).put({
    items: ["agent/", "plant/basil"], pinned: ["agent/"], groups: [{ id: "a", name: "A", items: ["agent/"] }],
  })).status).toBe(200);
  expect(await open(plants("basil")).get()).toMatchObject({ items: ["group/a", "plant/basil"] });
  expect(await new SidebarOrderStore(dataDir).read()).toMatchObject({ agentIds: [], pinned: [] });
});

it("removes the threads of the right agent when a local ID looks like a linked one", async () => {
  const keys = ["thread//agent/pom%40loc/local", "thread/loc/agent/pom/linked"];
  const threads: SidebarKind = { kind: "thread", list: async () => ({ items: keys.map((key) => ({ key })) }) };
  await open(threads).get();
  await new SidebarOrderStore(dataDir).removeAgent("pom@loc");
  expect((await new SidebarOrderStore(dataDir).readArrangement()).items).toEqual([keys[1]]);
  await new SidebarOrderStore(dataDir).removeAgent("pom@loc", { gateway: "loc", agentId: "pom" });
  expect((await new SidebarOrderStore(dataDir).readArrangement()).items).toEqual([]);
});

it("does not let a slow read undo a save that came during the read", async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  let listing!: () => void;
  const started = new Promise<void>((resolve) => { listing = resolve; });
  await open(plants("basil", "mint")).get();
  let calls = 0;
  const slow: SidebarKind = {
    kind: "plant",
    async list() {
      if (++calls > 1) return { items: [{ key: "plant/basil" }, { key: "plant/mint" }] };
      listing();
      await wait;
      // Stale: this list was made while `plant/mint` was closed.
      return { items: [{ key: "plant/basil" }], gone: ["plant/mint"] };
    },
  };
  const read = open(slow).get();
  await started;
  await open(plants("basil", "mint")).put({ items: ["plant/mint", "plant/basil"], pinned: ["plant/mint"], groups: [] });
  release();
  await read;
  expect(await open(plants("basil", "mint")).get()).toMatchObject({
    items: ["plant/mint", "plant/basil"], pinned: ["plant/mint"],
  });
});

it("keeps an unrelated pin in its slot on a save through the agent layout", async () => {
  const kinds = () => [plants("basil"), { kind: "agent", list: async () => ({ items: [{ key: "agent/a" }, { key: "agent/b" }] }) }];
  await open(...kinds()).get();
  await open(...kinds()).put({ items: [], pinned: ["agent/a", "plant/basil"], groups: [] });
  await new SidebarOrderStore(dataDir).update((current) => ({ ...current, pinned: ["b"] }));
  expect(await open(...kinds()).get()).toMatchObject({ pinned: ["agent/b", "plant/basil"] });
});

it("lists again when the file changes during a read", async () => {
  const keys = (...list: string[]) => list.map((key) => ({ key }));
  await open({ kind: "agent", list: async () => ({ items: keys("agent/ada") }) }, plants("mint")).get();
  let deleted = false;
  const agents: SidebarKind = {
    kind: "agent",
    async list() {
      if (deleted) return { items: keys("agent/bo") };
      // The agent is deleted after this list was made.
      deleted = true;
      await new SidebarOrderStore(dataDir).removeAgent("ada");
      return { items: keys("agent/ada", "agent/bo") };
    },
  };
  const closed: SidebarKind = { kind: "plant", list: async () => ({ items: [], gone: ["plant/mint"] }) };
  expect(await open(agents, closed).get()).toMatchObject({ items: ["agent/bo"] });
  expect((await new SidebarOrderStore(dataDir).readArrangement()).items).toEqual(["agent/bo"]);
});

it("keeps the places of extension items over a restart, until the items are read again", async () => {
  const runtime = new ExtensionRuntime();
  runtime.load([{
    id: "garden", displayName: "Garden", description: "Fixture", dependencies: [], routePrefixes: [],
    configSchema: z.object({}), validateConfig: () => ({ valid: true, errors: [] }), registerRoutes() {},
    async start() {}, async stop() {}, capabilities: () => [],
    getSidebar: async () => ({
      types: [{ id: "bed", name: "Bed", icon: "sprout" }],
      items: ["north", "south"].map((id) => ({ type: "bed", id, title: id, path: "/x/garden/" + id })),
    }),
  }]);
  /** A new pair of modules on the same home, as after a gateway restart. */
  function start() {
    const sidebar = createSidebarExtensions({
    dataDir: os.tmpdir(),
      getRuntime: () => runtime, getConfig: () => GatewayConfigSchema.parse({ agents: [] }),
      getUserId: async () => undefined, isMultiUser: () => false,
    });
    return { ...open(sidebar.kind, plants("basil")), readItems: () => sidebar.routes.request("/me/sidebar-extensions") };
  }
  const first = start();
  await first.readItems();
  const arranged = {
    items: ["plant/basil", "group/beds", "ext//garden/bed/south", "ext//garden/bed/north"],
    pinned: ["ext//garden/bed/north"],
    groups: [{ id: "beds", name: "Beds", items: ["ext//garden/bed/south"] }],
  };
  await (await first.put(arranged)).json();

  const restarted = start();
  const hidden = { items: ["plant/basil", "group/beds"], pinned: [], groups: [{ id: "beds", name: "Beds", items: [] }] };
  expect(await restarted.get()).toMatchObject(hidden);
  await (await restarted.put(hidden)).json();
  await restarted.readItems();
  expect(await restarted.get()).toMatchObject(arranged);
});
