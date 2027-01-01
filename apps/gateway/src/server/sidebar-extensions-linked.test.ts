import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import type { Extension, ExtensionSidebar } from "@mage/shared";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

const read = "/api/me/sidebar-extensions";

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
const garden = (...items: ExtensionSidebar["items"]) => fixture("garden", { getSidebar: async () => beds(...items) });

/** An answer of a linked gateway for the same invented extension. Its own keys name its local items. */
const theirs = (...items: ExtensionSidebar["items"]) => ({ id: "garden", name: "Garden", status: "ok",
  ...beds(...items), entries: [] as unknown[], items: items.map((item) => ({ ...item, key: "ext//garden/bed/" + item.id })) });

/** A small HTTP server as a linked gateway. It is saved as a link, and it records each request. */
async function link(name: string, handler: RequestListener) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url!);
    handler(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { getRemoteGatewayStore } = await import("../relay/state.js");
  getRemoteGatewayStore().save({ name, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  return {
    requests,
    close() {
      getRemoteGatewayStore().remove(name);
      server.closeAllConnections();
      server.close();
    },
  };
}

const answers = (body: unknown, status = 200): RequestListener => (_request, response) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
/** Answers only the read of the items. All other routes answer 404, as an empty gateway does. */
const items = (body: () => unknown): RequestListener => (request, response) =>
  request.url === read + "?local=1" ? answers(body())(request, response) : answers({}, 404)(request, response);

it("gives the items of a linked gateway under its name, with its own keys", async () => {
  const gateway = await startDurableTestGateway({ fixtureExtensions: [garden(bed("roses", "Roses"))] });
  const studio = await link("Mac Studio", items(() => ({ extensions: [{
    ...theirs({ ...bed("roses", "Studio roses"), canRename: true, actions: [{ id: "clear", name: "Clear" }], question: "Which roses?" }),
    entries: [{ name: "New bed", icon: "plus", path: "/x/garden/new" }],
  }] })));
  try {
    const body = await (await gateway.request("local", read)).json();
    expect(body.extensions).toMatchObject([{ id: "garden", items: [{ title: "Roses", key: "ext//garden/bed/roses" }] }]);
    expect(body.extensions[0].items).toHaveLength(1);
    expect(body.linked).toEqual([{ gateway: "Mac Studio", status: "ok", extensions: [{
      id: "garden", name: "Garden", status: "ok", types: [{ id: "bed", name: "Bed", icon: "sprout" }],
      entries: [{ name: "New bed", icon: "plus", path: "/x/garden/new" }],
      items: [{ ...bed("roses", "Studio roses"), canRename: true, actions: [{ id: "clear", name: "Clear" }], question: "Which roses?",
        key: "ext/Mac%20Studio/garden/bed/roses" }],
    }] }]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

it("gives only its own extensions with local=1, and asks no linked gateway", async () => {
  const gateway = await startDurableTestGateway({ fixtureExtensions: [garden(bed("roses", "Roses"))] });
  const studio = await link("studio", items(() => ({ extensions: [theirs(bed("mint", "Mint"))] })));
  try {
    const body = await (await gateway.request("local", read + "?local=1")).json();
    expect(Object.keys(body)).toEqual(["extensions"]);
    expect(body.extensions[0].items.map(({ key }: { key: string }) => key)).toEqual(["ext//garden/bed/roses"]);
    expect(studio.requests.filter((url) => url.startsWith(read))).toEqual([]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

it("gives an older gateway an empty list, and marks each other failure as unavailable", async () => {
  vi.stubEnv("MAGE_RELAY_LIST_TIMEOUT_MS", "1000");
  const gateway = await startDurableTestGateway({ fixtureExtensions: [garden(bed("roses", "Roses"))] });
  const text = (body: string): RequestListener => (_request, response) => { response.end(body); };
  const links = [
    await link("old", answers({ error: "not_found" }, 404)),
    await link("other", answers({ agents: [] })),
    await link("page", text("<!doctype html>")),
    await link("good", items(() => ({ extensions: [theirs(bed("mint", "Mint"))] }))),
    await link("refused", answers({ error: "unauthorized" }, 401)),
    await link("broken", answers({ error: "boom" }, 500)),
    await link("away", (_request, response) => { response.writeHead(302, { location: "/login" }); response.end(); }),
    await link("hangs", () => {}),
    await link("stalls", (_request, response) => { response.writeHead(200); response.write('{"extensions":'); }),
  ];
  try {
    const started = Date.now();
    const body = await (await gateway.request("local", read)).json();
    expect(Date.now() - started).toBeLessThan(1_900);
    expect(body.extensions[0].items).toHaveLength(1);
    const empty = (name: string) => ({ gateway: name, status: "ok", extensions: [] });
    const failed = (name: string) => ({ gateway: name, status: "unavailable" });
    expect(body.linked).toEqual([
      empty("old"), empty("other"), empty("page"),
      expect.objectContaining({ gateway: "good", status: "ok", extensions: [expect.objectContaining({ id: "garden" })] }),
      failed("refused"), failed("broken"), failed("away"), failed("hangs"), failed("stalls"),
    ]);
  } finally {
    for (const linked of links) linked.close();
    await gateway.close();
  }
}, 20_000);

it("checks linked data and paths again, and keeps what is right", async () => {
  const gateway = await startDurableTestGateway();
  const at = (id: string, path: string) => ({ ...bed(id, id), path });
  const entry = (name: string, path: string) => ({ name, icon: "plus", path });
  const good = theirs(
    at("good", "/x/garden/bed/good"), at("away", "https://example.test/x/garden"), at("other", "/x/shed/bed"),
    at("query", "/x/garden/bed?id=1"), at("hash", "/x/garden/bed#top"), at("up", "/x/garden/../shed"),
    // The proxy for linked pages refuses these when it prepares a view.
    at("space", "/x/garden/bed one"), at("dots", "/x/garden/bed/../bed"), at("slash", "/x/garden/bed%2Fone"),
    at("back", "/x/garden\\bed"), at("long", "/x/garden/" + "a".repeat(2048)),
    { ...at("tree", "/x/garden/tree"), type: "tree" }, at("good", "/x/garden/bed/second"),
  );
  const studio = await link("studio", items(() => ({ extensions: [
    { ...good, entries: [entry("Good", "/x/garden/new"), entry("Query", "/x/garden/new?a=1"), entry("Away", "/chat/pilot")] },
    { id: "wrong", name: "Wrong", status: "ok", types: [], items: [{ id: 7 }] },
    { id: "down", name: "Down", status: "unavailable" },
    // A repeated extension would repeat its keys. A name or an ID of the wrong shape cannot be shown.
    theirs(at("again", "/x/garden/bed/again")),
    { ...good, id: "nameless", name: 7 },
    { ...good, id: 7 },
    "text",
  ] })));
  try {
    const { linked } = await (await gateway.request("local", read)).json();
    expect(linked).toEqual([{ gateway: "studio", status: "ok", extensions: [
      {
        id: "garden", name: "Garden", status: "ok", types: [{ id: "bed", name: "Bed", icon: "sprout" }],
        entries: [entry("Good", "/x/garden/new")],
        items: [{ ...at("good", "/x/garden/bed/good"), key: "ext/studio/garden/bed/good" }],
      },
      { id: "wrong", name: "Wrong", status: "unavailable" },
      { id: "down", name: "Down", status: "unavailable" },
      { id: "nameless", name: "nameless", status: "unavailable" },
    ] }]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

/** A request of a forwarded client that is not a signed-in device. It may not use linked gateways. */
const stranger = (init: RequestInit = {}): RequestInit =>
  ({ ...init, headers: { ...init.headers, "x-forwarded-for": "203.0.113.5", "x-forwarded-host": "example.test" } });
/** Lets such a request reach the gateway, as through a reverse proxy. */
const proxied = { extraConfig: { server: { baseUrl: "https://example.test" } } };

it("gives no linked item to a request that may not use linked gateways", async () => {
  const gateway = await startDurableTestGateway({ ...proxied, fixtureExtensions: [garden(bed("roses", "Roses"))] });
  const studio = await link("studio", items(() => ({ extensions: [theirs(bed("mint", "Mint"))] })));
  try {
    const body = await (await gateway.request("local", read, stranger())).json();
    expect(Object.keys(body)).toEqual(["extensions"]);
    expect(body.extensions[0].items).toHaveLength(1);
    expect(studio.requests.filter((url) => url.startsWith(read))).toEqual([]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

const route = "/api/me/sidebar-arrangement";
const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

it("orders, groups and pins linked items, and gives them their old places back", async () => {
  vi.stubEnv("MAGE_RELAY_LIST_TIMEOUT_MS", "500");
  let state: "ok" | "hangs" = "ok";
  const pushed: string[] = [];
  const gateway = await startDurableTestGateway({ ...proxied, fixtureExtensions: [garden(bed("roses", "Roses"))] });
  const studio = await link("studio", (request, response) => {
    if (state === "hangs") return;
    if (request.method === "PUT") {
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => { pushed.push(body); answers({})(request, response); });
      return;
    }
    items(() => ({ extensions: [theirs(bed("roses", "Studio roses"), bed("mint", "Mint"))] }))(request, response);
  });
  const order = async (init?: RequestInit) => (await gateway.request("local", route, init)).json();
  const readItems = async () => { await (await gateway.request("local", read)).json(); };
  const save = async (body: unknown, init = json("PUT", body)) => (await gateway.request("local", route, init)).json();
  const local = "ext//garden/bed/roses";
  const roses = "ext/studio/garden/bed/roses";
  const mint = "ext/studio/garden/bed/mint";
  try {
    await readItems();
    // New items go to the top: agents, then extension items.
    expect((await order()).items).toEqual(["agent/pilot", local, roses, mint]);
    const arranged = {
      items: ["agent/pilot", "group/plot", roses, local, mint], pinned: [mint],
      groups: [{ id: "plot", name: "Plot", items: [roses] }],
    };
    expect(await save(arranged)).toMatchObject(arranged);
    expect(pushed.length).toBeGreaterThan(0);
    expect(pushed.join()).not.toContain("ext/");

    const without = { items: ["agent/pilot", "group/plot", local], pinned: [], groups: [{ id: "plot", name: "Plot", items: [] }] };
    expect(await order(stranger())).toMatchObject(without);
    expect(await save(without, stranger(json("PUT", without)))).toMatchObject(without);
    expect(await order()).toMatchObject(arranged);

    state = "hangs";
    await readItems();
    const started = Date.now();
    expect(await order(stranger())).toMatchObject(without);
    expect(Date.now() - started).toBeLessThan(400);
    expect(await order()).toMatchObject(without);
    expect(await save(without)).toMatchObject(without);
    state = "ok";
    await readItems();
    expect(await order()).toMatchObject(arranged);

    // A link that is gone gives no key, also before the next read of the items.
    const { getRemoteGatewayStore } = await import("../relay/state.js");
    const saved = getRemoteGatewayStore().list()[0]!;
    getRemoteGatewayStore().remove("studio");
    expect(await order()).toMatchObject(without);
    getRemoteGatewayStore().save(saved);
    await readItems();
    expect(await order()).toMatchObject(arranged);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 30_000);

it("gives a linked read with the key of an account only the items of that account", async () => {
  const owners = new Map<string, ExtensionSidebar["items"]>();
  const gateway = await startDurableTestGateway({ multiUser: true, fixtureExtensions: [
    fixture("garden", { getSidebar: async ({ userId }) => beds(...owners.get(userId) ?? []) }),
  ] });
  owners.set(gateway.accountId("alice"), [bed("roses", "Alice roses")]);
  owners.set(gateway.accountId("bob"), [bed("leeks", "Bob leeks")]);
  try {
    for (const [user, title] of [["alice", "Alice roses"], ["bob", "Bob leeks"]] as const) {
      const created = await gateway.request(user, "/api/auth/api-key/create", json("POST", { name: "linked device" }));
      const { key } = await created.json();
      // As a linked gateway asks: with the key of the link only, and no cookie.
      const response = await gateway.request("local", read + "?local=1", { headers: { Authorization: `Bearer ${key}` } });
      const body = await response.json();
      expect(body.extensions[0].items.map((item: { title: string }) => item.title)).toEqual([title]);
      expect(Object.keys(body)).toEqual(["extensions"]);
    }
  } finally {
    await gateway.close();
  }
}, 30_000);

it("gives no key of a link that was replaced under the same name, until the items are read again", async () => {
  const gateway = await startDurableTestGateway();
  const studio = await link("studio", items(() => ({ extensions: [theirs(bed("mint", "Mint"))] })));
  const order = async () => (await (await gateway.request("local", route)).json()).items;
  const mint = "ext/studio/garden/bed/mint";
  try {
    await (await gateway.request("local", read)).json();
    expect(await order()).toContain(mint);
    const { getRemoteGatewayStore } = await import("../relay/state.js");
    const store = getRemoteGatewayStore();
    // Another key can belong to another account of that gateway.
    store.save({ name: "studio", url: store.list()[0]!.url, token: "another-account" });
    expect(await order()).not.toContain(mint);
    await (await gateway.request("local", read)).json();
    expect(await order()).toContain(mint);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

it("follows no redirect of a linked gateway, so that local=1 is never lost", async () => {
  const gateway = await startDurableTestGateway();
  const studio = await link("studio", (request, response) => {
    if (request.url !== read + "?local=1") return answers({ extensions: [theirs(bed("mint", "Mint"))] })(request, response);
    response.writeHead(307, { location: read });
    response.end();
  });
  try {
    const { linked } = await (await gateway.request("local", read)).json();
    expect(linked).toEqual([{ gateway: "studio", status: "unavailable" }]);
    expect(studio.requests.filter((url) => url.startsWith(read))).toEqual([read + "?local=1"]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

it("reads the order while a linked gateway still hangs on the items", async () => {
  vi.stubEnv("MAGE_RELAY_LIST_TIMEOUT_MS", "3000");
  const gateway = await startDurableTestGateway({ fixtureExtensions: [garden(bed("roses", "Roses"))] });
  // Only the items hang. Each other route answers at once.
  const studio = await link("studio", (request, response) => {
    if (request.url !== read + "?local=1") answers({}, 404)(request, response);
  });
  try {
    let done = false;
    const pending = gateway.request("local", read).then(async (response) => { await response.json(); done = true; });
    await vi.waitFor(() => expect(studio.requests).toContain(read + "?local=1"));
    const order = await gateway.request("local", route);
    expect((await order.json()).items).toContain("agent/pilot");
    expect(done).toBe(false);
    await pending;
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

it("keeps the agents, rooms and threads of an older linked gateway", async () => {
  const gateway = await startDurableTestGateway();
  const routes: Record<string, unknown> = {
    "/api/agents": [{ id: "fern", name: "Fern" }],
    "/api/rooms": { items: [{ id: "shed" }] },
    "/api/me/agent-activity?local=1": { agents: { fern: {} }, threads: [{ id: "seeds", agentId: "fern", title: "Seeds", lastActivityAt: 1, unread: false, working: false }] },
  };
  const old = await link("old", (request, response) =>
    answers(routes[request.url!] ?? { error: "not_found" }, routes[request.url!] ? 200 : 404)(request, response));
  try {
    const { linked } = await (await gateway.request("local", read)).json();
    expect(linked).toEqual([{ gateway: "old", status: "ok", extensions: [] }]);
    const { items: order } = await (await gateway.request("local", route)).json();
    expect(order).toEqual(expect.arrayContaining(["agent/fern@old", "room/old/shed", "thread/old/agent/fern/seeds"]));
  } finally {
    old.close();
    await gateway.close();
  }
}, 20_000);

// ALG-1267: a linked gateway fills in its thread items. The local one only qualifies the agent.
it("qualifies the agent of a linked thread item, and drops one with an agent that cannot be linked", async () => {
  const gateway = await startDurableTestGateway({ fixtureExtensions: [garden()], additionalAgents: [{ id: "clash@studio" }] });
  const row = (id: string, agentId: string) => ({
    type: "bed", id, title: id, thread: { agentId, id: "t-" + id, role: "Lead" }, lastMessage: "Lead: Watered.",
    activityAt: 5, unread: true, working: true, reply: { startedAt: 3, finishedAt: 4 },
    question: "Which row?", tasks: { done: 2, total: 5 }, workers: 2,
  });
  const studio = await link("studio", items(() => ({ extensions: [theirs(
    row("good", "lead"), row("unsupported", "lead/x"), row("empty", ""), row("clash", "clash"),
    { ...row("both", "lead"), path: "/x/garden/bed/both" }, bed("page", "Page"),
  )] })));
  try {
    const { linked } = await (await gateway.request("local", read)).json();
    expect(linked[0].extensions[0].items).toEqual([
      { ...row("good", "lead@studio"), key: "ext/studio/garden/bed/good" },
      { ...bed("page", "Page"), key: "ext/studio/garden/bed/page" },
    ]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

it("lists hiddenFromSidebar only for an agent that has it, local or linked", async () => {
  const gateway = await startDurableTestGateway();
  const studio = await link("studio", (request, response) => request.url === "/api/agents"
    ? answers([{ id: "iris", name: "Iris", hiddenFromSidebar: true }, { id: "juno", name: "Juno" }])(request, response)
    : answers({}, 404)(request, response));
  try {
    const file = path.join(gateway.home, "agents", "pilot", "agent.yaml");
    const listed = async () => Object.fromEntries(((await (await gateway.request("local", "/api/agents")).json()) as
      { id: string; hiddenFromSidebar?: boolean }[]).map((agent) => [agent.id, agent.hiddenFromSidebar ?? "absent"]));
    expect(await listed()).toEqual({ pilot: "absent", "iris@studio": true, "juno@studio": "absent" });
    await fs.appendFile(file, "hiddenFromSidebar: true\n");
    (await import("../config/index.js")).reloadConfig();
    expect(await listed()).toEqual({ pilot: true, "iris@studio": true, "juno@studio": "absent" });
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

// ALG-1278: the panel of a linked thread item passes the same check as its path.
it("passes the panel of a linked thread item, and drops only a panel that the proxy does not accept", async () => {
  const gateway = await startDurableTestGateway({ fixtureExtensions: [garden()] });
  const row = (id: string, path: string) => ({
    type: "bed", id, title: id, thread: { agentId: "lead", id: "t-" + id, panel: { name: "Board", icon: "square-kanban", path } },
  });
  const studio = await link("studio", items(() => ({ extensions: [theirs(
    row("good", "/x/garden/board"), row("away", "/x/shed/board"), row("long", "/x/garden/" + "a".repeat(2048)),
  )] })));
  try {
    const { linked } = await (await gateway.request("local", read)).json();
    expect(linked[0].extensions[0].items.map(({ id, thread }: { id: string; thread: { agentId: string; panel?: unknown } }) =>
      [id, thread.agentId, thread.panel])).toEqual([
      ["good", "lead@studio", { name: "Board", icon: "square-kanban", path: "/x/garden/board" }],
      ["away", "lead@studio", undefined],
      ["long", "lead@studio", undefined],
    ]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

it("passes newProject of a local and a linked answer, and gives none for an older answer", async () => {
  const gateway = await startDurableTestGateway({ fixtureExtensions: [
    fixture("garden", { getSidebar: async () => ({ ...beds(), newProject: true }) }),
  ] });
  const studio = await link("studio", items(() => ({ extensions: [{ ...theirs(), newProject: true }] })));
  const old = await link("old", items(() => ({ extensions: [theirs()] })));
  try {
    const body = await (await gateway.request("local", read)).json();
    expect(body.extensions[0].newProject).toBe(true);
    expect(body.linked[0].extensions[0].newProject).toBe(true);
    expect(body.linked[1].extensions[0]).not.toHaveProperty("newProject");
  } finally {
    studio.close();
    old.close();
    await gateway.close();
  }
}, 20_000);

// ALG-1294: a list item. Seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
const everyBed = { type: "list", id: "all", title: "Beds", list: "bed" };
it("passes the pills of a local and a linked item", async () => {
  const pills = [{ icon: "webhook", text: "PR check failed" }];
  const gateway = await startDurableTestGateway({ fixtureExtensions: [garden({ ...bed("roses", "Roses"), pills })] });
  const studio = await link("studio", items(() => ({ extensions: [theirs({ ...bed("basil", "Basil"), pills })] })));
  try {
    const body = await (await gateway.request("local", read)).json();
    expect(body.extensions[0].items[0].pills).toEqual(pills);
    expect(body.linked[0].extensions[0].items[0].pills).toEqual(pills);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);

const withLists = (...items: ExtensionSidebar["items"]): ExtensionSidebar => ({
  types: [{ id: "list", name: "Bed list", icon: "sprout" }, { id: "bed", name: "Bed", icon: "sprout" }], items,
});

it("gives the same list of two gateways one key and one place, and drops a wrong list", async () => {
  const lists = withLists(
    everyBed,
    { ...everyBed, id: "unknown", list: "pot" },
    { ...everyBed, id: "paged", path: "/x/garden/all" },
    { ...everyBed, id: "chatty", thread: { agentId: "pilot", id: "t-1" } },
    bed("roses", "Roses"),
  );
  const gateway = await startDurableTestGateway({ fixtureExtensions: [fixture("garden", { getSidebar: async () => lists })] });
  const studio = await link("studio", items(() => ({ extensions: [{
    id: "garden", name: "Garden", status: "ok", entries: [], ...withLists(everyBed),
    items: [{ ...everyBed, key: "ext//garden/list/all" }],
  }] })));
  const shared = "ext//garden/list/all";
  try {
    const body = await (await gateway.request("local", read)).json();
    expect(body.extensions[0].items).toEqual([{ ...everyBed, key: shared }, { ...bed("roses", "Roses"), key: "ext//garden/bed/roses" }]);
    expect(body.linked[0].extensions[0].items).toEqual([{ ...everyBed, key: shared }]);
    const order = await (await gateway.request("local", route)).json();
    expect(order.items).toEqual(["agent/pilot", shared, "ext//garden/bed/roses"]);
  } finally {
    studio.close();
    await gateway.close();
  }
}, 20_000);
