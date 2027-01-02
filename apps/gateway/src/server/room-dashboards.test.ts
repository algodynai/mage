import fs from "node:fs/promises";
import path from "node:path";
import type { Extension, ExtensionContext, ChannelMessageInput, FeedWindow } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { startDurableTestGateway, waitForFileLoop } from "../test-utils/durable-gateway.js";
import { linkedGateways, threadRoom } from "../test-utils/linked-rooms.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];
type Call = Extract<Parameters<Gateway["script"]>[number], { tool: string }>;

const notFound = "Dashboard not found";
const page = (title: string) => `<!doctype html><title>${title}</title><h1>${title}</h1>`;

async function post(gateway: Gateway, user: User, pathname: string, body: object) {
  const response = await gateway.request(user, pathname, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  expect(response.ok).toBe(true);
  return response.json();
}

let sent = 0;
function say(gateway: Gateway, user: User, room: string, message: string) {
  return post(gateway, user, `${room}/messages`, { clientSendId: `send-${++sent}`, message });
}

async function waitForAnswer(gateway: Gateway, user: User, room: string, text: string) {
  await vi.waitFor(async () => {
    const response = await gateway.request(user, `${room}/feed`);
    expect((await response.json() as FeedWindow).items.at(-1)).toMatchObject({ role: "assistant", text });
  }, { timeout: 10_000 });
}

/** One agent turn that `user` starts. Returns the result of each call, as the model reads it. */
async function turn(gateway: Gateway, user: User, room: string, ...calls: Call[]) {
  const answer = `Turn ${++sent} done.`;
  gateway.script(...calls, answer);
  await say(gateway, user, room, "@pilot Work on the dashboards.");
  await waitForAnswer(gateway, user, room, answer);
  return results(gateway, calls.length);
}

function results(gateway: Gateway, count: number) {
  return (gateway.requests.at(-1)?.messages ?? []).flatMap((message) => message.role === "toolResult"
    ? [{ isError: message.isError, text: message.content.map((block) => block.type === "text" ? block.text : "").join("") }]
    : []).slice(-count);
}

const link = (slug?: string): Call => ({ tool: "dashboard_link", args: slug ? { slug } : {} });
const update = (slug: string): Call => ({ tool: "dashboard_update", args: { slug } });

async function fixture(options: Parameters<typeof startDurableTestGateway>[0] = {}) {
  const hooks: Array<{ actorKind?: string; actorUserId?: string; userId?: string }> = [];
  const witness: Extension = {
    id: "witness", displayName: "Witness", description: "", dependencies: [], routePrefixes: [],
    configSchema: z.object({}), validateConfig: () => ({ valid: true, errors: [] }), registerRoutes() {},
    async start() {}, async stop() {}, capabilities: () => [],
    getAgentTools(_agent, hook) {
      hooks.push({ actorKind: hook?.actorKind, actorUserId: hook?.actorUserId, userId: hook?.userId });
      return [];
    },
  };
  let canvas!: Extension;
  const gateway = await startDurableTestGateway({
    multiUser: true,
    extraYaml: "codemode: true\ntoolDeferral: { enabled: false }",
    ...options,
    async fixtureExtensions() {
      canvas = (await import("../canvas/index.js")).canvasExtension;
      return [canvas, witness];
    },
  });
  await canvas.start({ getDataDir: () => gateway.home } as ExtensionContext);
  await gateway.setDurableMode("carol", true);
  await gateway.setDurableMode("dave", true);
  const { loadConfig } = await import("../config/index.js");
  const agent = loadConfig().agents.find(({ id }) => id === "pilot")!;
  const folder = path.join(agent.workspaceDir ?? agent.workspace, "data", "dashboards");
  await fs.mkdir(folder, { recursive: true });
  const { getDashboardRegistry } = await import("../canvas/store.js");
  const registry = getDashboardRegistry(path.join(gateway.home, "canvas", "registry.json"));
  const draft = (slug: string, title: string) => fs.writeFile(path.join(folder, slug), page(title));
  const entry = async (slug: string) => (await registry.list("pilot")).find((item) => item.slug === slug);
  return {
    gateway, hooks, registry, draft, entry,
    async published(slug: string) { return registry.readPublished((await entry(slug))!.id); },
    /** A dashboard of `owner` with the given per-user shares. */
    async dashboard(slug: string, owner: User, shares: Partial<Record<User, "read" | "write">> = {}) {
      await draft(slug, "First");
      const created = await registry.createOwned("pilot", slug, gateway.accountId(owner), page("First"));
      await registry.replaceShares(created.id, Object.entries(shares)
        .map(([user, mode]) => ({ kind: "user" as const, id: gateway.accountId(user as User), mode })));
    },
    /** A room that `owner` creates, with the agent and the given members. */
    async room(owner: User, ...members: User[]) {
      const { id } = await post(gateway, owner, "/api/chat-projects", { name: "Orchard" }) as { id: string };
      const room = `/api/rooms/${id}`;
      await post(gateway, owner, `${room}/agents`, { agentId: "pilot" });
      for (const member of members) await post(gateway, owner, `${room}/members`, { userId: gateway.accountId(member) });
      return room;
    },
  };
}

it("gives each room turn the dashboard access of the member who started it", async () => {
  const { gateway, hooks, draft, entry, published, dashboard, room: createRoom } = await fixture();
  try {
    await dashboard("harvest.html", "bob", { carol: "write", dave: "read" });
    await dashboard("cellar.html", "bob");
    const room = await createRoom("bob", "carol", "dave");
    const before = await entry("harvest.html");

    await draft("harvest.html", "Owner");
    expect(await turn(gateway, "bob", room, update("harvest.html"))).toMatchObject([{ isError: false }]);
    expect(await published("harvest.html")).toBe(page("Owner"));
    expect(await entry("harvest.html")).toMatchObject({ ownerUserId: before!.ownerUserId, shares: before!.shares });

    await draft("harvest.html", "Writer");
    expect(await turn(gateway, "carol", room, update("harvest.html"), link("cellar.html"), update("cellar.html"))).toMatchObject([
      { isError: false }, { text: expect.stringContaining(notFound) }, { text: expect.stringContaining(notFound) },
    ]);
    expect(await published("harvest.html")).toBe(page("Writer"));

    await draft("harvest.html", "Reader");
    const [readable, refused, listed] = await turn(gateway, "dave", room, link("harvest.html"), update("harvest.html"), link());
    expect(readable).toMatchObject({ isError: false, text: expect.stringContaining(`/d/${before!.id}`) });
    expect(refused!.text).toContain(notFound);
    expect(listed!.text).toContain("harvest.html");
    expect(listed!.text).not.toContain("cellar.html");
    expect(await published("harvest.html")).toBe(page("Writer"));

    await draft("seedlings.html", "New");
    hooks.length = 0;
    const [created, versions, deleted] = await turn(gateway, "carol", room,
      { tool: "dashboard_create", args: { slug: "seedlings.html" } },
      { tool: "dashboard_versions", args: { slug: "seedlings.html" } },
      { tool: "dashboard_delete", args: { slug: "seedlings.html" } });
    expect(created).toMatchObject({ isError: false });
    expect(versions).toMatchObject({ isError: false });
    expect(deleted!.text).toContain(notFound);
    expect(await entry("seedlings.html")).toMatchObject({ ownerUserId: gateway.accountId("carol"), shares: [] });
    expect(await entry("seedlings.html")).not.toHaveProperty("createdIn");
    expect(hooks.length).toBeGreaterThan(0);
    expect(hooks).toEqual(hooks.map(() => ({ actorKind: "service", actorUserId: undefined, userId: undefined })));

    // Code Mode, and a room thread, give the owner the same result.
    await draft("cellar.html", "Code");
    expect(await turn(gateway, "bob", room,
      { tool: "codemode", args: { code: 'await tools.dashboard_update({ slug: "cellar.html" });' } })).toMatchObject([{ isError: false }]);
    expect(await published("cellar.html")).toBe(page("Code"));
    const { id: threadId } = await post(gateway, "bob", `${room}/threads`, {}) as { id: string };
    await draft("cellar.html", "Thread");
    expect(await turn(gateway, "bob", `${room}/threads/${threadId}`, update("cellar.html"))).toMatchObject([{ isError: false }]);
    expect(await published("cellar.html")).toBe(page("Thread"));
  } finally {
    await gateway.close();
  }
}, 40_000);

it("keeps the starter's access when another member joins the turn", async () => {
  let delivered = 0;
  const { gateway, draft, published, dashboard, room: createRoom } = await fixture({
    afterRoomCommit({ lastSeq }) { delivered = lastSeq; },
  });
  try {
    await dashboard("harvest.html", "bob");
    const room = await createRoom("bob", "carol");
    for (const [starter, joiner, allowed] of [["bob", "carol", true], ["carol", "bob", false]] as const) {
      await draft("harvest.html", `By ${starter}`);
      const answer = `Joined turn of ${starter} done.`;
      gateway.script({ tool: "bash", args: { command: `touch ${gateway.home}/held-${starter}\n${waitForFileLoop(`${gateway.home}/go-${starter}`, gateway.home)}` } },
        update("harvest.html"), answer);
      await say(gateway, starter, room, "@pilot Update the harvest page.");
      await vi.waitFor(() => fs.access(path.join(gateway.home, `held-${starter}`)), { timeout: 10_000 });
      const { seq } = await say(gateway, joiner, room, "@pilot I am here too.") as { seq: number };
      await vi.waitFor(() => expect(delivered).toBe(seq));
      await fs.writeFile(path.join(gateway.home, `go-${starter}`), "");
      await waitForAnswer(gateway, starter, room, answer);
      expect(results(gateway, 1)).toMatchObject([allowed ? { isError: false } : { text: expect.stringContaining(notFound) }]);
      expect(await published("harvest.html")).toBe(page("By bob"));
    }
  } finally {
    await gateway.close();
  }
}, 40_000);

it("keeps today's behavior for a channel author and for a member without agent access", async () => {
  let ctx!: ExtensionContext;
  const posted = vi.fn();
  const { gateway, registry, draft, entry, published, dashboard, room: createRoom } = await fixture({
    startChannels(context) {
      ctx = context;
      ctx.registerChannelVerifier?.("slack", () => true);
      ctx.registerDeliverySink("slack", async ({ text }) => {
        posted(text);
        return { receipt: "dashboard-reply" };
      });
    },
  });
  try {
    await dashboard("harvest.html", "bob");
    await dashboard("notice.html", "bob");
    await registry.replaceShares((await entry("notice.html"))!.id, [{ kind: "all", mode: "write" }]);
    const room = await createRoom("bob", "carol");

    const binding = await gateway.request("bob", `${room}/channels`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: "slack", workspace: "T-orchard", channelId: "C-planning" }),
    });
    expect(binding.status).toBe(200);
    const { createdAt } = await binding.json() as { createdAt: number };
    // The channel author ID equals the owner's account ID: it must still not count.
    const bob = gateway.accountId("bob");
    const input: ChannelMessageInput = {
      agentId: "pilot", surface: "slack", requestId: "orchard-mention", text: "Show the harvest page.",
      message: { id: "orchard-mention", timestamp: createdAt + 1000 }, mentioned: true,
      actor: { surface: "slack", team: "T-orchard", id: bob, name: "Morgan" },
      route: { sink: "slack", destination: { channel: "C-planning" }, ingress: { surface: "slack", team: "T-orchard", channel: "C-planning", botKey: "pilot" } },
    };
    gateway.script(link("harvest.html"), "Channel turn done.");
    expect(await ctx.submitChannelInput!(input)).toMatchObject({ status: "admitted" });
    await vi.waitFor(() => expect(posted.mock.calls).toEqual([["Channel turn done."]]));
    expect(results(gateway, 1)).toMatchObject([{ text: expect.stringContaining(notFound) }]);

    const { getMultiUserRuntime } = await import("@mage/extension-multi-user");
    getMultiUserRuntime()!.forks.setPublic("pilot", false, gateway.accountId("alice"));
    await draft("notice.html", "Shared");
    expect(await turn(gateway, "carol", room, update("notice.html"))).toMatchObject([{ isError: false }]);
    expect(await published("notice.html")).toBe(page("Shared"));
  } finally {
    await gateway.close();
  }
}, 30_000);

it("keeps today's behavior in a mirror of a room on a linked gateway", async () => {
  const { canvasExtension } = await import("../canvas/index.js");
  const { hub, desktop } = await linkedGateways({ hubExtensions: [canvasExtension] });
  try {
    await canvasExtension.start({ getDataDir: () => hub.home } as ExtensionContext);
    const { getDashboardRegistry } = await import("../canvas/store.js");
    const registry = getDashboardRegistry(path.join(hub.home, "canvas", "registry.json"));
    await registry.createOwned("iris", "harvest.html", hub.accountId("alice"), page("First"));
    const room = await threadRoom(desktop);
    hub.script(link("harvest.html"), "Mirror turn done.");
    await room.post("mirror", "@iris show the harvest page.");
    await room.answered("Mirror turn done.");
    expect(results(hub, 1)).toMatchObject([{ text: expect.stringContaining(notFound) }]);
  } finally {
    await desktop.close();
    await hub.close();
  }
}, 60_000);

it("gives a report turn that follows a stopped turn no member access", async () => {
  let ctx!: ExtensionContext;
  const { gateway, draft, published, dashboard, room: createRoom } = await fixture({
    startChannels(context) { ctx = context; },
  });
  try {
    await dashboard("harvest.html", "bob");
    const room = await createRoom("bob");
    await draft("harvest.html", "After stop");
    const held = path.join(gateway.home, "held");
    gateway.script({ tool: "bash", args: { command: `touch ${held}; sleep 30` } }, update("harvest.html"), "Report turn done.");
    await say(gateway, "bob", room, "@pilot Update the harvest page.");
    await vi.waitFor(() => fs.access(held), { timeout: 10_000 });
    const owner = gateway.accountId("bob");
    const target = ctx.resolveRoomReportTarget!("pilot", owner, { roomId: room.split("/").at(-1)! });
    expect(await ctx.submitSubagentReport!({
      agentId: "pilot", owner, target, requestId: "subagent:sar_tally", runId: "sar_tally", label: "Tally", status: "done",
      output: "Tally ready.", text: "Tally ready.",
    })).toMatchObject({ status: "admitted" });
    await post(gateway, "bob", `${room}/agents/pilot/stop`, {});
    await waitForAnswer(gateway, "bob", room, "Report turn done.");
    expect(results(gateway, 1)).toMatchObject([{ text: expect.stringContaining(notFound) }]);
    expect(await published("harvest.html")).toBe(page("First"));
  } finally {
    await gateway.close();
  }
}, 30_000);
