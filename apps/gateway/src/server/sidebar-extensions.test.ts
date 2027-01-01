import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import type { Extension, ExtensionContext, ExtensionSidebar } from "@mage/shared";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

const read = "/api/me/sidebar-extensions";

/** A small extension with an invented item type. `sidebar` answers for one person. */
function fixture(id: string, parts: Partial<Extension> = {}): Extension {
  return {
    id, displayName: id[0]!.toUpperCase() + id.slice(1), description: "Fixture", dependencies: [], routePrefixes: [],
    configSchema: z.object({}), validateConfig: () => ({ valid: true, errors: [] }), registerRoutes() {},
    async start() {}, async stop() {}, capabilities: () => [],
    ...parts,
  };
}

const bed = (id: string, title: string) => ({ type: "bed", id, title, path: `/x/garden/bed/${id}` });
const beds = (...items: ExtensionSidebar["items"]): ExtensionSidebar =>
  ({ types: [{ id: "bed", name: "Bed", icon: "sprout" }], items });

it("serves the types, entries, items and row actions of an extension on a single-user gateway", async () => {
  const runs: unknown[] = [];
  const answer: ExtensionSidebar = {
    ...beds({
      ...bed("north bed/1", "North bed"), lastMessage: "Watered.", activityAt: 1_700_000_000_000, unread: true, working: false,
      canRename: true, actions: [{ id: "clear", name: "Clear", icon: "trash", confirm: "Clear this bed?" }],
      question: "Which bed first?", tasks: { done: 1, total: 3 },
    }),
    entries: [{ name: "New bed", icon: "plus", path: "/x/garden/new" }],
  };
  const gateway = await startDurableTestGateway({
    fixtureExtensions: [fixture("garden", {
      getSidebar: async () => answer,
      async runSidebarAction(person, action) { runs.push([person.userId, action]); },
    }), fixture("shed")],
  });
  try {
    const target = { extension: "garden", type: "bed", id: "north bed/1", action: "clear" };
    const ran = await gateway.request("local", read + "/action", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target),
    });
    expect([ran.status, await ran.json()]).toEqual([200, { ok: true }]);
    expect(runs).toEqual([["local", { type: "bed", id: "north bed/1", action: "clear" }]]);
    const response = await gateway.request("local", read);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ extensions: [{
      id: "garden", name: "Garden", status: "ok", types: answer.types, entries: answer.entries,
      items: [{ ...answer.items[0], key: "ext//garden/bed/north%20bed%2F1" }],
    }] });
  } finally {
    await gateway.close();
  }
}, 20_000);

/** Each account has its own bed. `owners` maps an account ID to its items. */
const perPerson = (owners: Map<string, ExtensionSidebar["items"]>) =>
  fixture("garden", { getSidebar: async ({ userId }) => beds(...owners.get(userId) ?? []) });

it("gives each account only its own items, and refuses a request without an account", async () => {
  const owners = new Map<string, ExtensionSidebar["items"]>();
  const gateway = await startDurableTestGateway({ multiUser: true, fixtureExtensions: [perPerson(owners)] });
  owners.set(gateway.accountId("alice"), [bed("roses", "Alice roses")]);
  owners.set(gateway.accountId("bob"), [bed("leeks", "Bob leeks")]);
  try {
    expect((await gateway.request("local", read)).status).toBe(401);
    const titles = async (user: "alice" | "bob") =>
      (await (await gateway.request(user, read)).json()).extensions[0].items.map((item: { key: string; title: string }) => [item.key, item.title]);
    expect(await titles("alice")).toEqual([["ext//garden/bed/roses", "Alice roses"]]);
    expect(await titles("bob")).toEqual([["ext//garden/bed/leeks", "Bob leeks"]]);
  } finally {
    await gateway.close();
  }
}, 20_000);

it("drops wrong paths, unknown types, repeats and fields outside the contract, and keeps the rest", async () => {
  const item = (id: string, path: string) => ({ ...bed(id, id), path });
  const entry = (name: string, path: string) => ({ name, icon: "plus", path });
  const answer = {
    types: [{ id: "bed", name: "Bed", icon: "no-such-icon", css: "red" }],
    entries: [entry("Good", "/x/garden/new"), entry("Query", "/x/garden/new?size=2"), entry("Away", "/chat/pilot")],
    items: [
      { ...item("good", "/x/garden/bed/good"), html: "<b>", pinned: true, key: "agent/pilot", actions: [{ id: "a", name: "A", style: "x" }] },
      item("home", "/x/garden"),
      item("away", "https://example.test/x/garden"),
      item("other", "/x/shed/bed"),
      item("up", "/x/garden/../shed"),
      item("query", "/x/garden/bed?id=1"),
      item("hash", "/x/garden/bed#top"),
      item("empty-query", "/x/garden/bed?"),
      { ...item("tree", "/x/garden/tree"), type: "tree" },
      { ...item("good", "/x/garden/bed/second"), title: "Second" },
    ],
    pinned: ["agent/pilot"],
  };
  const gateway = await startDurableTestGateway({
    fixtureExtensions: [fixture("garden", { getSidebar: async () => answer })],
  });
  try {
    expect((await (await gateway.request("local", read)).json()).extensions).toEqual([{
      id: "garden", name: "Garden", status: "ok",
      types: [{ id: "bed", name: "Bed", icon: "no-such-icon" }],
      entries: [entry("Good", "/x/garden/new")],
      items: [
        { ...item("good", "/x/garden/bed/good"), actions: [{ id: "a", name: "A" }], key: "ext//garden/bed/good" },
        { ...item("home", "/x/garden"), key: "ext//garden/bed/home" },
      ],
    }]);
  } finally {
    await gateway.close();
  }
}, 20_000);

/** An error that fails again when the gateway reads it. */
const broken = () => Object.defineProperty(new Error(), "message", { get() { throw new Error("Unreadable."); } });

/** Turns one extension off or on in the loaded config. */
async function setEnabled(id: string, enabled: boolean) {
  const { loadConfig, setLoadedConfig } = await import("../config/index.js");
  const config = loadConfig();
  setLoadedConfig({ ...config, extensions: { ...config.extensions, [id]: { enabled } } });
}

it("loses only the items of an extension that hangs, throws or answers wrong", async () => {
  vi.stubEnv("MAGE_SIDEBAR_LIST_TIMEOUT_MS", "200");
  const gateway = await startDurableTestGateway({ fixtureExtensions: [
    fixture("hangs", { getSidebar: () => new Promise<never>(() => {}) }),
    fixture("throws", { getSidebar() { throw new Error("No soil."); } }),
    fixture("wrong", { getSidebar: async () => ({ types: [], items: [{ id: 7 }] }) as never }),
    fixture("unpaired", { getSidebar: async () => beds({ ...bed("\ud800", "Broken"), path: "/x/unpaired" }) }),
    fixture("bare", { getSidebar() { throw Object.create(null); } }),
    fixture("broken", { getSidebar() { throw broken(); } }),
    fixture("empty", { getSidebar: async () => beds() }),
    fixture("garden", { getSidebar: async () => beds(bed("roses", "Roses")) }),
    fixture("switched", { getSidebar: async () => beds() }),
    fixture("plain"),
  ] });
  try {
    await setEnabled("switched", false);
    const started = Date.now();
    const { extensions } = await (await gateway.request("local", read)).json();
    expect(Date.now() - started).toBeLessThan(1_500);
    const failed = (id: string, name: string) => ({ id, name, status: "unavailable" });
    const [hangs, throws, wrong, unpaired, bare, unreadable, empty, garden, ...rest] = extensions;
    expect(unreadable).toEqual(failed("broken", "Broken"));
    expect(bare).toEqual(failed("bare", "Bare"));
    expect([hangs, throws, wrong, unpaired]).toEqual(
      [failed("hangs", "Hangs"), failed("throws", "Throws"), failed("wrong", "Wrong"), failed("unpaired", "Unpaired")]);
    expect(empty).toMatchObject({ id: "empty", status: "ok", entries: [], items: [] });
    expect(garden).toMatchObject({ id: "garden", status: "ok", items: [{ title: "Roses" }] });
    expect(rest).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 20_000);

const route = "/api/me/sidebar-arrangement";
const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

it("orders, groups and pins extension items, and gives them their old places back", async () => {
  vi.stubEnv("MAGE_SIDEBAR_LIST_TIMEOUT_MS", "200");
  const owners = new Map<string, ExtensionSidebar["items"]>();
  let state: "ok" | "fails" | "hangs" = "ok";
  const gateway = await startDurableTestGateway({ multiUser: true, fixtureExtensions: [fixture("garden", {
    getSidebar({ userId }) {
      if (state === "fails") throw new Error("No soil.");
      if (state === "hangs") return new Promise<never>(() => {});
      return Promise.resolve(beds(...owners.get(userId) ?? []));
    },
  })] });
  owners.set(gateway.accountId("alice"), [bed("roses", "Alice roses"), bed("mint", "Alice mint")]);
  owners.set(gateway.accountId("bob"), [bed("leeks", "Bob leeks")]);
  const order = async (user: "alice" | "bob" = "alice") => (await gateway.request(user, route)).json();
  const items = async (user: "alice" | "bob" = "alice") => { await (await gateway.request(user, read)).json(); };
  const save = async (user: "alice" | "bob", body: unknown) =>
    (await gateway.request(user, route, json("PUT", body))).json();
  const roses = "ext//garden/bed/roses";
  const mint = "ext//garden/bed/mint";
  try {
    // Nothing is known before the first read of the items.
    expect((await order()).items).toEqual(["agent/pilot"]);
    await items();
    expect((await order()).items).toEqual([roses, mint, "agent/pilot"]);

    const arranged = {
      items: ["agent/pilot", "group/plot", roses, mint], pinned: [mint],
      groups: [{ id: "plot", name: "Plot", items: [roses] }],
    };
    expect(await save("alice", arranged)).toMatchObject(arranged);

    // Another account that saves the same keys gets none of them.
    await items("bob");
    await order("bob");
    const stolen = await save("bob", arranged);
    expect([...stolen.items].sort()).toEqual(["agent/pilot", "ext//garden/bed/leeks", "group/plot"]);
    expect(JSON.stringify(stolen)).not.toMatch(/roses|mint/);
    expect(JSON.stringify(await order())).not.toContain("leeks");

    const without = { items: ["agent/pilot", "group/plot"], pinned: [], groups: [{ id: "plot", name: "Plot", items: [] }] };
    await setEnabled("garden", false);
    expect(await order()).toMatchObject(without);
    expect(await save("alice", without)).toMatchObject(without);
    await setEnabled("garden", true);
    await items();
    expect(await order()).toMatchObject(arranged);

    state = "fails";
    await items();
    expect(await order()).toMatchObject(without);
    expect(await save("alice", without)).toMatchObject(without);
    state = "ok";
    await items();
    expect(await order()).toMatchObject(arranged);

    // The order never asks the extension, so it does not wait for one that hangs.
    state = "hangs";
    vi.stubEnv("MAGE_SIDEBAR_LIST_TIMEOUT_MS", "3000");
    const pending = gateway.request("alice", read);
    const started = Date.now();
    expect(await order()).toMatchObject(arranged);
    expect(Date.now() - started).toBeLessThan(2_000);
    state = "ok";
    void pending.catch(() => {});

    // An answer without an item hides it and keeps its place.
    owners.set(gateway.accountId("alice"), [bed("roses", "Alice roses")]);
    await items();
    expect((await order()).items).toEqual(["agent/pilot", "group/plot", roses]);
    owners.set(gateway.accountId("alice"), [bed("roses", "Alice roses"), bed("mint", "Alice mint")]);
    await items();
    expect(await order()).toMatchObject(arranged);
  } finally {
    await gateway.close();
  }
}, 30_000);

const actionRoute = read + "/action";

it("runs a rename and an action of an item that the person has now, and nothing else", async () => {
  const owners = new Map<string, ExtensionSidebar["items"]>();
  const runs: unknown[] = [];
  let failure: "brand" | "plain" | "bare" | "broken" | "slow" | "read" | undefined;
  const gateway = await startDurableTestGateway({ multiUser: true, fixtureExtensions: [fixture("garden", {
    async getSidebar({ userId }) {
      if (failure === "read") throw new Error("No soil.");
      return beds(...owners.get(userId) ?? []);
    },
    async runSidebarAction(person, action) {
      if (failure === "brand") throw Object.assign(new Error("The bed is frozen."), { userFacing: true });
      if (failure === "plain") throw new Error("SQLITE_BUSY at /secret/path");
      if (failure === "bare") throw Object.create(null);
      if (failure === "broken") throw broken();
      if (failure === "slow") await new Promise(() => {});
      runs.push([person.userId, action]);
    },
  }), fixture("plain")] });
  const alice = gateway.accountId("alice");
  owners.set(alice, [
    { ...bed("roses", "Roses"), canRename: true, actions: [{ id: "clear", name: "Clear" }] },
    bed("mint", "Mint"),
  ]);
  owners.set(gateway.accountId("bob"), [{ ...bed("leeks", "Leeks"), canRename: true, actions: [{ id: "clear", name: "Clear" }] }]);
  const run = async (body: unknown) => {
    const response = await gateway.request("alice", actionRoute, json("POST", body));
    return [response.status, await response.json()] as const;
  };
  const target = { extension: "garden", type: "bed", id: "roses" };
  try {
    expect((await gateway.request("local", actionRoute, json("POST", { ...target, action: "clear" }))).status).toBe(401);
    expect(await run({ ...target, rename: "  Red roses " })).toEqual([200, { ok: true }]);
    expect(await run({ ...target, action: "clear" })).toEqual([200, { ok: true }]);
    expect(runs).toEqual([
      [alice, { type: "bed", id: "roses", rename: "Red roses" }],
      [alice, { type: "bed", id: "roses", action: "clear" }],
    ]);
    runs.length = 0;

    for (const body of [
      {}, "text", target, { ...target, rename: " " }, { ...target, rename: "A", action: "clear" },
      { ...target, action: 7 }, { type: "bed", id: "roses", action: "clear" },
    ]) expect([body, (await run(body))[0]]).toEqual([body, 400]);
    for (const body of [
      { ...target, extension: "shed", action: "clear" }, { ...target, extension: "plain", action: "clear" },
      { ...target, type: "tree", action: "clear" }, { ...target, action: "burn" },
      { ...target, id: "mint", rename: "Sage" }, { ...target, id: "mint", action: "clear" },
      { ...target, id: "leeks", action: "clear" }, { ...target, id: "leeks", rename: "Mine" },
    ]) expect([body, (await run(body))[0]]).toEqual([body, 404]);
    await setEnabled("garden", false);
    expect((await run({ ...target, action: "clear" }))[0]).toBe(404);
    await setEnabled("garden", true);
    expect(runs).toEqual([]);

    failure = "brand";
    expect(await run({ ...target, action: "clear" })).toEqual([502, { error: "The bed is frozen." }]);
    failure = "plain";
    expect(await run({ ...target, action: "clear" })).toEqual([502, { error: "The action failed." }]);
    failure = "bare";
    expect(await run({ ...target, action: "clear" })).toEqual([502, { error: "The action failed." }]);
    failure = "broken";
    expect(await run({ ...target, action: "clear" })).toEqual([502, { error: "The action failed." }]);
    failure = "read";
    expect(await run({ ...target, action: "clear" })).toEqual([502, { error: "Garden did not answer." }]);
    failure = "slow";
    vi.stubEnv("MAGE_SIDEBAR_ACTION_TIMEOUT_MS", "200");
    expect(await run({ ...target, action: "clear" }))
      .toEqual([502, { error: "Garden did not finish in time. The action may still finish." }]);
    expect(runs).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 30_000);

it("refuses a row action during impersonation and calls neither hook", async () => {
  const calls: string[] = [];
  const gateway = await startDurableTestGateway({ multiUser: true, fixtureExtensions: [fixture("garden", {
    async getSidebar({ userId }) {
      calls.push("read " + userId);
      return beds({ ...bed("leeks", "Leeks"), canRename: true });
    },
    async runSidebarAction() { calls.push("run"); },
  })] });
  try {
    // The first account is a superadmin.
    const started = await gateway.request("alice", "/api/admin/impersonate/start", json("POST", { targetUserId: gateway.accountId("bob") }));
    expect(started.status).toBe(204);
    const refused = await gateway.request("alice", actionRoute, json("POST", { extension: "garden", type: "bed", id: "leeks", rename: "Mine" }));
    expect([refused.status, await refused.json()]).toEqual([403, { error: "read_only_impersonation" }]);
    expect(calls).toEqual([]);
    // A read is for the viewed person, as on extension pages.
    expect((await gateway.request("alice", read)).status).toBe(200);
    expect(calls).toEqual(["read " + gateway.accountId("bob")]);
  } finally {
    await gateway.close();
  }
}, 20_000);

it("sends a signal without content to the status sockets of one person or of everyone", async () => {
  let context!: ExtensionContext;
  const gateway = await startDurableTestGateway({ multiUser: true, startChannels: (ctx) => { context = ctx; } });
  const open = async (user: "alice" | "bob", subscribe = true) => {
    const socket = await gateway.socket(user);
    if (subscribe) socket.send({ type: "subscribeStatus" });
    await socket.flush();
    return socket;
  };
  const signals = (socket: Awaited<ReturnType<typeof open>>) => socket.events.filter((event) => event.type === "sidebar_changed");
  try {
    const alice = await open("alice");
    const bob = await open("bob");
    const silent = await open("alice", false);
    context.notifySidebarChanged!(gateway.accountId("alice"));
    await vi.waitFor(() => expect(signals(alice)).toEqual([{ type: "sidebar_changed" }]));
    await bob.flush();
    await silent.flush();
    expect([signals(bob), signals(silent)]).toEqual([[], []]);
    context.notifySidebarChanged!();
    await vi.waitFor(() => expect(signals(bob)).toEqual([{ type: "sidebar_changed" }]));
    await vi.waitFor(() => expect(signals(alice)).toHaveLength(2));
    await silent.flush();
    expect(signals(silent)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 20_000);

it("sends the signal of the person local on a single-user gateway", async () => {
  let context!: ExtensionContext;
  const gateway = await startDurableTestGateway({ startChannels: (ctx) => { context = ctx; } });
  try {
    const socket = await gateway.socket();
    socket.send({ type: "subscribeStatus" });
    await socket.flush();
    context.notifySidebarChanged!("local");
    await vi.waitFor(() => expect(socket.events).toContainEqual({ type: "sidebar_changed" }));
  } finally {
    await gateway.close();
  }
}, 20_000);

it("loads the example of the extension docs from a folder, and it works as written", async () => {
  const docs = await fs.readFile(new URL("../../../../docs/extensions.md", import.meta.url), "utf8");
  const section = docs.split("\n## Sidebar items\n")[1] ?? "";
  const block = (language: string) => section.split("```" + language + "\n")[1]?.split("\n```")[0] ?? "";
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "mage-docs-example-"));
  await fs.mkdir(path.join(folder, "pantry"));
  await fs.writeFile(path.join(folder, "pantry", "index.js"), block("js"));
  type Jar = { id: string; title: string };
  const shown = JSON.parse(block("json")) as { extensions: { pantry: { jars: Record<string, Jar[]> } } };
  const [myJars, theirJars] = Object.values(shown.extensions.pantry.jars) as [Jar[], Jar[]];
  const [mine, theirs] = [myJars, theirJars].map((jars) => jars.map(({ title }) => title)) as [string[], string[]];

  let extension!: Extension;
  let context!: ExtensionContext;
  const gateway = await startDurableTestGateway({
    multiUser: true,
    fixtureExtensions: async () => {
      const found = await (await import("@mage/shared")).discoverExternalExtensions(folder);
      expect(found.map(({ id }) => id)).toEqual(["pantry"]);
      extension = found[0]!.extension;
      return [extension];
    },
    startChannels: (ctx) => { context = ctx; },
  });
  try {
    // The config of the docs, with the account IDs of this gateway.
    const { loadConfig, setLoadedConfig } = await import("../config/index.js");
    const { bindExtensionContext } = await import("../extensions/context.js");
    const config = loadConfig();
    setLoadedConfig({ ...config, extensions: { ...config.extensions,
      pantry: { jars: { [gateway.accountId("alice")]: myJars, [gateway.accountId("bob")]: theirJars } } } });
    await extension.start(bindExtensionContext(context, extension));

    type Item = { id: string; title: string; path: string; actions: { id: string; confirm?: string }[] };
    const answer = async (user: "alice" | "bob") => (await (await gateway.request(user, read)).json()).extensions[0] as
      { status: string; types: unknown[]; entries: { path: string }[]; items: (Item & { type: string })[] };
    // The page with all jars is an item too.
    const sidebar = async (user: "alice" | "bob") => {
      const found = await answer(user);
      return { ...found, items: found.items.filter(({ type }) => type === "jar") };
    };
    const titles = async (user: "alice" | "bob") => (await sidebar(user)).items.map(({ title }) => title);
    const first = await sidebar("alice");
    expect(first.status).toBe("ok");
    expect(await titles("alice")).toEqual(mine);
    expect(await titles("bob")).toEqual(theirs);
    // The IDs do not depend on who reads first, so a saved key names the same jar after a restart.
    expect(first.items.map(({ id }) => id)).toEqual(["plum-jam", "pickled-beans"]);
    const jar = first.items[0]!;
    expect(jar.actions[0]!.confirm).toEqual(expect.any(String));

    const socket = await gateway.socket("alice");
    socket.send({ type: "subscribeStatus" });
    await socket.flush();
    const page = await gateway.request("alice", jar.path);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(mine[0]);
    expect((await gateway.request("bob", jar.path)).status).toBe(404);

    const run = async (user: "alice" | "bob", body: object) =>
      (await gateway.request(user, actionRoute, json("POST", { extension: "pantry", type: "jar", id: jar.id, ...body }))).status;
    expect(await run("bob", { rename: "Mine" })).toBe(404);
    expect(await run("alice", { rename: "<Quince>" })).toBe(200);
    expect((await titles("alice"))[0]).toBe("<Quince>");
    expect(await (await gateway.request("alice", jar.path)).text()).toContain("&lt;Quince&gt;");
    await vi.waitFor(() => expect(socket.events).toContainEqual({ type: "sidebar_changed" }));
    expect(await run("alice", { action: jar.actions[0]!.id })).toBe(200);
    expect(await titles("alice")).toEqual(mine.slice(1));

    const all = (await answer("alice")).items.find(({ type }) => type !== "jar")!;
    const list = await (await gateway.request("alice", all.path)).text();
    expect(list).toContain("mage:navigate");
    expect(list).toContain("pickled-beans");

    const form = first.entries[0]!.path;
    const tokenOf = async (user: "alice" | "bob") => {
      const page = await gateway.request(user, form);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain("mage:created");
      return { html, token: /data-token="([^"]*)"/.exec(html)![1]! };
    };
    const { token } = await tokenOf("alice");
    // The frame has an opaque origin. Bob's session shows that only the token names the person.
    const save = (body: object) => gateway.request("bob", `${form}/save`, {
      method: "POST", headers: { "Content-Type": "text/plain", Origin: "null", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify(body),
    });
    expect((await save({ title: "Figs" })).status).toBe(401);
    expect((await save({ title: "Figs", token: token + "x" })).status).toBe(401);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60_000);
    expect((await save({ title: "Figs", token })).status).toBe(401);
    clock.mockRestore();
    const added = await save({ title: "Figs", token });
    expect(added.status).toBe(200);
    expect(added.headers.get("access-control-allow-origin")).toBe("*");
    expect(await added.json()).toEqual({ id: expect.any(String) });
    expect(await titles("alice")).toEqual([...mine.slice(1), "Figs"]);
    expect(await titles("bob")).toEqual(theirs);
  } finally {
    await gateway.close();
    await fs.rm(folder, { recursive: true, force: true });
  }
}, 30_000);

// ALG-1267: an item can open a thread of its extension.
it("shows a thread item only to the owner of the thread, from the extension that made it, with the values of the gateway", async () => {
  const contexts = new Map<string, ExtensionContext>();
  const answers = new Map<string, ExtensionSidebar["items"]>();
  const extensions = [
    fixture("garden", { getSidebar: async ({ userId }) => beds(...answers.get(userId) ?? []) }),
    fixture("shed"),
  ];
  const gateway = await startDurableTestGateway({
    multiUser: true,
    fixtureExtensions: extensions,
    async startChannels(context) {
      const { bindExtensionContext } = await import("../extensions/context.js");
      for (const extension of extensions) contexts.set(extension.id, bindExtensionContext(context, extension));
    },
  });
  try {
    await gateway.setDurableMode("alice", true);
    await gateway.setDurableMode("bob", true);
    const alice = gateway.accountId("alice");
    const make = (extension: string, owner: string) =>
      contexts.get(extension)!.createPrivateThread!("pilot", owner, { title: "Bed", hiddenFromSidebar: true });
    const own = await make("garden", alice);
    const item = (id: string, thread?: { agentId: string; id: string; role?: string }, path?: string) =>
      ({ type: "bed", id, title: id, ...(thread && { thread }), ...(path && { path }) });
    /** A number of workers is not a field of an extension. */
    const ownCount = { workers: 7 };
    answers.set(alice, [
      { ...item("good", { agentId: "pilot", id: own }), lastMessage: "Invented", activityAt: 1, unread: true, working: true,
        question: "Which bed?", tasks: { done: 0, total: 0 }, ...ownCount },
      item("other-extension", { agentId: "pilot", id: await make("shed", alice) }),
      item("other-person", { agentId: "pilot", id: await make("garden", gateway.accountId("bob")) }),
      item("no-thread", { agentId: "pilot", id: "no-such-thread" }),
      item("no-agent", { agentId: "nobody", id: own }),
      item("both", { agentId: "pilot", id: own }, "/x/garden/bed/both"),
      item("neither"),
      { ...item("page", undefined, "/x/garden/bed/page"), ...ownCount },
    ]);
    const items = (await (await gateway.request("alice", read)).json()).extensions[0].items;
    expect(items.map(({ id }: { id: string }) => id)).toEqual(["good", "page"]);
    expect(items[0]).toEqual({
      type: "bed", id: "good", title: "good", key: "ext//garden/bed/good", thread: { agentId: "pilot", id: own },
      activityAt: expect.any(Number), unread: false, working: false,
      // ALG-1292: the question and the tasks are the extension's. The number of workers is the gateway's.
      question: "Which bed?", tasks: { done: 0, total: 0 }, workers: 0,
    });
    expect(items[1]).not.toHaveProperty("workers");
    expect(items[0].activityAt).toBeGreaterThan(1);
    // Without Natural conversations the person cannot use the agent in Durable mode.
    await gateway.setDurableMode("alice", false);
    const without = (await (await gateway.request("alice", read)).json()).extensions[0].items;
    expect(without.map(({ id }: { id: string }) => id)).toEqual(["page"]);
  } finally {
    await gateway.close();
  }
}, 30_000);

// ALG-1278: a thread item can give a panel page.
it("passes the panel of a thread item, and drops only a panel with a wrong path", async () => {
  let context!: ExtensionContext;
  let answer: ExtensionSidebar["items"] = [];
  const garden = fixture("garden", { getSidebar: async () => beds(...answer) });
  const gateway = await startDurableTestGateway({
    fixtureExtensions: [garden],
    async startChannels(started) {
      const { bindExtensionContext } = await import("../extensions/context.js");
      context = bindExtensionContext(started, garden);
    },
  });
  try {
    await gateway.setDurableMode("local", true);
    const make = () => context.createPrivateThread!("pilot", "local", { title: "Bed", hiddenFromSidebar: true });
    const panel = (path: string) => ({ name: "Board", icon: "square-kanban", path });
    const thread = async (id: string, path: string) =>
      ({ type: "bed", id, title: id, thread: { agentId: "pilot", id: await make(), panel: panel(path) } });
    answer = [await thread("good", "/x/garden/board/good"), await thread("away", "/x/shed/board"), await thread("query", "/x/garden/board?id=1")];
    const items = (await (await gateway.request("local", read)).json()).extensions[0].items;
    expect(items.map(({ id, thread: found }: { id: string; thread: { panel?: unknown } }) => [id, found.panel])).toEqual([
      ["good", { name: "Board", icon: "square-kanban", path: "/x/garden/board/good" }],
      ["away", undefined],
      ["query", undefined],
    ]);
  } finally {
    await gateway.close();
  }
}, 30_000);
