import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRuntime, ChannelMessageInput, ExtensionContext } from "@mage/shared";
import { expect, it, vi } from "vitest";
import { runtimeFixture } from "../test-utils/durable-runtime.js";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-928 Further Notes (accepted by Thinh, 2026-12-06): an interactive channel or DM author with no
// verified Mage account gets no CLI turn, even when the level is "anyone".
const channel = { surface: "slack", workspace: "T-orchard", channelId: "C-planning" } as const;
const json = (method: "POST" | "PUT", body: object) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function mention(timestamp: number, ingressThread?: string): ChannelMessageInput {
  const id = (timestamp / 1000).toFixed(6);
  return {
    agentId: "pilot", surface: "slack", requestId: "event-" + id, message: { id, timestamp }, mentioned: true,
    actor: { surface: "slack", team: channel.workspace, id: "U-morgan", name: "Morgan" },
    route: { sink: "slack", destination: { channel: channel.channelId }, ingress: {
      surface: "slack", team: channel.workspace, botKey: "pilot", channel: channel.channelId, ...(ingressThread ? { thread: ingressThread } : {}),
    } },
    text: "Check the pear trees.",
  };
}

async function start(level: "off" | "superadmin" | "anyone" = "anyone", run = vi.fn<AgentRuntime["run"]>(async () => ({ text: "Fixture reply" })), runtime: Partial<AgentRuntime> = {}) {
  let ctx!: ExtensionContext;
  const posts: unknown[] = [];
  const gateway = await startDurableTestGateway({
    multiUser: true, extraYaml: "sdk: echo", fixtureExtensions: [runtimeFixture(run, { singleUserOnly: true, ...runtime })],
    startChannels(context) {
      ctx = context;
      ctx.registerChannelVerifier?.("slack", () => true);
      ctx.registerChannelPlaceVerifier?.("slack", () => true);
      ctx.registerDeliverySink("slack", async (post) => { posts.push(post); return { receipt: "receipt" }; });
    },
  });
  await fs.writeFile(path.join(gateway.home, "cli-runtimes.json"), JSON.stringify({ level, acceptances: [] }));
  return { gateway, run, posts, submit: (input: ChannelMessageInput) => ctx.submitChannelInput!(input) };
}

async function bindRoom(gateway: Awaited<ReturnType<typeof start>>["gateway"]) {
  const project = await gateway.request("alice", "/api/chat-projects", json("POST", { name: "Orchard" }));
  const { id } = await project.json() as { id: string };
  const room = "/api/rooms/" + id;
  expect((await gateway.request("alice", room + "/agents", json("POST", { agentId: "pilot" }))).ok).toBe(true);
  expect((await gateway.request("alice", room + "/channels", json("PUT", channel))).ok).toBe(true);
}

it.each([
  ["a top-level room mention", undefined],
  ["a threaded room reply", "1700000000.000100"],
])("does not admit %s from a bound-channel author with no account", async (_name, thread) => {
  const { gateway, run, submit } = await start();
  try {
    await bindRoom(gateway);
    expect(await submit(mention(Date.now() + 1000, thread))).toEqual({ status: "ignored" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(run).not.toHaveBeenCalled();
  } finally {
    await gateway.close();
  }
}, 30_000);

it("does not admit a shared-channel input from an unpaired author", async () => {
  const { gateway, run, submit } = await start();
  try {
    const input: ChannelMessageInput = { ...mention(Date.now() + 1000), kind: "channel" };
    expect(await submit(input)).toEqual({ status: "ignored" });
    const dm: ChannelMessageInput = { ...mention(Date.now() + 2000), kind: "dm", mentioned: false,
      route: { ...input.route, destination: { channel: "D-U-morgan" }, ingress: { ...input.route.ingress, channel: "D-U-morgan" } } };
    expect(await submit(dm)).toEqual({ status: "ignored" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(run).not.toHaveBeenCalled();
  } finally {
    await gateway.close();
  }
}, 30_000);

// Paired-channel admission can steer into a busy conversation without a new dispatch (ALG-928 live-run check).
it("refuses a paired user's DM follow-up into a live run once the level is narrowed, and lets the admitted turn finish", async () => {
  let ctx!: ExtensionContext;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const run = vi.fn(async () => { await held; return { text: "Finished" }; });
  let owner = "";
  const gateway = await startDurableTestGateway({
    multiUser: true, extraYaml: "sdk: echo", fixtureExtensions: [runtimeFixture(run, { singleUserOnly: true })],
    startChannels(context) {
      ctx = context;
      ctx.registerChannelOwnerResolver!("slack", () => owner);
      ctx.registerDeliverySink("slack", async () => ({ receipt: "receipt" }));
    },
  });
  const setLevel = (level: string) => fs.writeFile(path.join(gateway.home, "cli-runtimes.json"), JSON.stringify({ level, acceptances: [] }));
  const dm = (id: string, text: string) => ({
    agentId: "pilot", owner, surface: "slack", requestId: "slack:T-orchard:D-bob:" + id,
    actor: { surface: "slack", team: "T-orchard", id: "U-bob", name: "Bob" },
    route: { sink: "slack", destination: { channel: "D-bob" }, ingress: { surface: "slack", team: "T-orchard", botKey: "pilot", channel: "D-bob" } },
    text,
  }) as const;
  try {
    owner = gateway.accountId("bob");
    await setLevel("anyone");
    expect(await ctx.submitChannelInput!(dm("1", "start"))).toMatchObject({ status: "admitted", duplicate: false });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    await setLevel("superadmin");
    await expect(ctx.submitChannelInput!(dm("2", "and also"))).rejects.toThrow("Your account can't use local CLI runtimes on this gateway. Ask a superadmin.");
    release();
    const feed = await gateway.waitForIdle("bob");
    expect(feed.items.filter(({ role }) => role === "assistant")).toEqual([expect.objectContaining({ text: "Finished" })]);
    expect(feed.items.filter(({ role }) => role === "user")).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    release();
    await gateway.close();
  }
}, 30_000);

// ALG-983: the transport names the account paired with the author. It authorizes the turn only.
const shared = (pairedUserId?: string, thread?: string): ChannelMessageInput =>
  ({ ...mention(Date.now() + 1000, thread), kind: "channel", ...(pairedUserId && { pairedUserId }) });

it("runs a shared-channel turn for a paired eligible author and replies in the channel", async () => {
  const { gateway, run, posts, submit } = await start("superadmin");
  try {
    expect(await submit(shared(gateway.accountId("alice")))).toMatchObject({ status: "admitted", duplicate: false });
    await vi.waitFor(() => expect(posts).toContainEqual(expect.objectContaining({ text: "Fixture reply" })), { timeout: 10_000 });
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    await gateway.close();
  }
}, 30_000);

async function expectRefused({ run, submit }: Awaited<ReturnType<typeof start>>, input: ChannelMessageInput) {
  expect(await submit(input)).toEqual({ status: "ignored" });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(run).not.toHaveBeenCalled();
}

it("ignores a paired author below the CLI runtime level", async () => {
  const test = await start("superadmin");
  try {
    await expectRefused(test, shared(test.gateway.accountId("bob")));
  } finally {
    await test.gateway.close();
  }
}, 30_000);

it("ignores a paired author without access to the agent", async () => {
  const test = await start("anyone");
  try {
    const hidden = await test.gateway.request("alice", "/api/admin/forks/pilot/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    await expectRefused(test, shared(test.gateway.accountId("bob")));
  } finally {
    await test.gateway.close();
  }
}, 30_000);

it("ignores an eligible paired author while CLI runtimes are off", async () => {
  const test = await start("off");
  try {
    await expectRefused(test, shared(test.gateway.accountId("alice")));
  } finally {
    await test.gateway.close();
  }
}, 30_000);

it.each([
  ["a top-level room mention", undefined],
  ["a threaded room reply", "1700000000.000100"],
])("admits %s from a paired eligible author in a bound channel", async (_name, thread) => {
  const { gateway, run, submit } = await start("superadmin");
  try {
    await bindRoom(gateway);
    expect(await submit({ ...mention(Date.now() + 1000, thread), pairedUserId: gateway.accountId("alice") }))
      .toMatchObject({ status: "admitted", duplicate: false });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1), { timeout: 10_000 });
  } finally {
    await gateway.close();
  }
}, 30_000);

it("ignores ineligible and unpaired replies into an eligible author's running thread", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const run = vi.fn<AgentRuntime["run"]>(async ({ onSessionHandle }) => {
    onSessionHandle?.("orchard-turn");
    await held;
    return { text: "Finished" };
  });
  const steer = vi.fn<NonNullable<AgentRuntime["steer"]>>(async () => "accepted");
  const { gateway, posts, submit } = await start("superadmin", run, {
    capabilities: { queueWhileStreaming: false, interrupt: true, toolEvents: true, fullHistory: false, steering: true }, steer,
  });
  const thread = "1700000000.000100";
  const reply = (text: string, offset: number, pairedUserId?: string) =>
    ({ ...mention(Date.now() + offset, thread), kind: "channel" as const, text, ...(pairedUserId && { pairedUserId }) });
  try {
    expect(await submit(reply("Prune the plum trees.", 1000, gateway.accountId("alice")))).toMatchObject({ status: "admitted" });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(await submit(reply("Fell the orchard.", 2000, gateway.accountId("bob")))).toEqual({ status: "ignored" });
    expect(await submit(reply("Burn the orchard.", 3000))).toEqual({ status: "ignored" });
    // The eligible author's own follow-up steers the run, so a refused reply had a live path to it.
    expect(await submit(reply("Start with the east row.", 4000, gateway.accountId("alice")))).toMatchObject({ status: "admitted" });
    await vi.waitFor(() => expect(steer).toHaveBeenCalled(), { timeout: 10_000 });
    expect(steer.mock.calls.map(([, text]) => text)).toEqual([expect.stringContaining("Start with the east row.")]);
    release();
    await vi.waitFor(() => expect(posts).toContainEqual(expect.objectContaining({ text: "Finished" })), { timeout: 10_000 });
    expect(run).toHaveBeenCalledTimes(1);
    const seen = JSON.stringify(run.mock.calls[0]);
    expect(seen).toContain("Prune the plum trees.");
    expect(seen).not.toContain("orchard.");
  } finally {
    release();
    await gateway.close();
  }
}, 30_000);

it("keeps answering unpaired shared-channel authors with a Pi SDK agent", async () => {
  let ctx!: ExtensionContext;
  const posts: unknown[] = [];
  const gateway = await startDurableTestGateway({
    multiUser: true,
    startChannels(context) {
      ctx = context;
      ctx.registerChannelPlaceVerifier?.("slack", () => true);
      ctx.registerDeliverySink("slack", async (post) => { posts.push(post); return { receipt: "receipt" }; });
    },
  });
  try {
    expect(await ctx.submitChannelInput!(shared())).toMatchObject({ status: "admitted", duplicate: false });
    await vi.waitFor(() => expect(posts).toContainEqual(expect.objectContaining({ text: "The seedlings are ready." })), { timeout: 10_000 });
  } finally {
    await gateway.close();
  }
}, 30_000);
