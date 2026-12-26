import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DURABLE_MAIN_SESSION_ID, type AgentRun, type AgentRunDetail, type FeedWindow, type WsDeviceApprovalRequest } from "@mage/shared";
import { afterEach, expect, it, vi } from "vitest";
import { deviceKey, json, latch, linkedGateways, roomDevice, threadRoom } from "../test-utils/linked-rooms.js";

/** The desktop has pilot (Iris) and scout (Lode). The other gateway has iris (Pom) for alice. */
type Linked = Awaited<ReturnType<typeof linkedGateways>>;
type Card = WsDeviceApprovalRequest & { ask: NonNullable<WsDeviceApprovalRequest["ask"]> };
let linked: Linked | undefined;

afterEach(async () => {
  await linked?.desktop.close();
  linked?.transport?.close();
  await linked?.hub.close();
  linked = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const LODE = "scout@orchard-desktop";
const POM = "iris@ridge";
const MB25 = 25 * 1024 * 1024;
const until = (check: () => Promise<unknown> | unknown) => vi.waitFor(check, { timeout: 30_000, interval: 100 });
const askTool = (agent: string, message: string, files: string[]) =>
  ({ tool: "ask_agent", args: { action: "start", agent, message, files } });

async function start({ lends = false } = {}) {
  linked = await linkedGateways({ switchable: true, lends });
  const { desktop, hub } = linked;
  expect((await desktop.request("/api/me/durable-mode", json("PUT", { enabled: true }))).status).toBe(200);
  await until(async () => expect(JSON.stringify(await (await hub.request("alice", "/api/agents/iris/askable-agents")).json())).toContain(LODE));
  await until(async () => expect(JSON.stringify(await (await desktop.request("/api/agents/pilot/askable-agents")).json())).toContain(POM));
  return { ...linked, transport: linked.transport! };
}

/** The conversation files folder of a local-user agent. */
const folder = (home: string, agent: string, user: string | null = null) =>
  path.join(home, "conversation-files", createHash("sha256").update(JSON.stringify([agent, user, DURABLE_MAIN_SESSION_ID])).digest("hex"));
const listing = async (directory: string) => (await fs.readdir(directory, { recursive: true }).catch(() => [])).map(String).sort();
/** Every file that the laptop stored for a run, in media or in an agent folder. */
const laptopFiles = async ({ desktop }: Linked) => [
  ...await listing(path.join(desktop.dataDir, "media", "outbound")),
  ...await listing(folder(desktop.dataDir, "scout")),
];
const workspace = async (home: string, agent: string, name: string, content: Buffer | string) => {
  const file = path.join(home, "agents", agent, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
};
const reply = (home: string, agent: string, user: string | null, name: string, content: Buffer) => async () => {
  const file = path.join(folder(home, agent, user), name);
  await fs.writeFile(file, content);
  return { tool: "send_file", args: { path: file } };
};

const hubRuns = async ({ hub }: Linked) =>
  (await (await hub.request("alice", "/api/agents/iris/agent-runs")).json() as { items: AgentRun[] }).items;
const localRuns = async ({ desktop }: Linked, agent: string) =>
  (await (await desktop.request(`/api/agents/${agent}/agent-runs`)).json() as { items: AgentRun[] }).items;
const hubHistory = async ({ hub }: Linked) =>
  JSON.stringify(await (await hub.request("alice", "/api/agents/iris/history?view=full")).json());
const localFeed = async ({ desktop }: Linked) =>
  JSON.stringify((await (await desktop.request("/api/agents/pilot/feed")).json() as FeedWindow).items);
const say = async ({ desktop }: Linked, message: string) => expect((await desktop.request("/api/agents/pilot/messages",
  json("POST", { message, clientSendId: randomUUID() }))).status).toBeLessThan(300);

async function page({ desktop }: Linked, agentId: string) {
  const socket = await desktop.socket();
  const cards = new Map<string, Card>();
  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString()) as { type: string; approvalId: string };
    if (message.type === "device_approval_request") cards.set(message.approvalId, message as unknown as Card);
    if (message.type === "device_approval_resolved") cards.delete(message.approvalId);
  });
  socket.send(JSON.stringify({ type: "subscribe", agentId, sessionId: "durable-main", sessionKey: "main" }));
  return {
    async card() {
      await until(() => expect(cards.size).toBeGreaterThan(0));
      return [...cards.values()][0]!;
    },
    answer: (card: Card, approve: boolean) => socket.send(JSON.stringify({ type: "device_approval_answer", approvalId: card.approvalId, approve })),
    send: (message: string) => socket.send(JSON.stringify({ type: "send", agentId, sessionId: "durable-main", message, clientSendId: randomUUID() })),
    close: () => socket.terminate(),
  };
}

/** Holds the first chunk that the hub sends, so that the test acts in the middle of a copy. */
function pauseHubCopy({ hub }: Linked) {
  const firstChunk = latch(), release = latch();
  const current = hub.roomPeers.fileLink.bind(hub.roomPeers);
  const spy = vi.spyOn(hub.roomPeers, "fileLink").mockImplementation((key) => {
    const link = current(key);
    return { ...link, async binary(bytes) {
      const accepted = await link.binary(bytes);
      firstChunk.resolve();
      await release.promise;
      return accepted;
    } };
  });
  return { firstChunk: firstChunk.promise, resume: () => { release.resolve(); spy.mockRestore(); } };
}

it("copies 25 MB in each direction only after Allow, as the card showed it", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const request = Buffer.alloc(MB25, 0x61);
  const source = await workspace(hub.home, "iris", "rooms-checklist.md", request);
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Check it.", ["rooms-checklist.md"]), "Pom got the result.");
  await desktop.script({ tool: "send_file", args: { path: path.join(folder(desktop.dataDir, "scout"), "rooms-checklist.md") } }, "Checked.");
  pom.send("Ask Lode.");
  const card = await pom.card();
  expect(card.ask.files).toEqual([{ name: "rooms-checklist.md", size: MB25 }]);
  expect(await laptopFiles(gateways)).toEqual([]);
  await fs.writeFile(source, "changed");
  await fs.rm(source);
  pom.answer(card, true);
  await until(async () => expect(await hubHistory(gateways)).toContain("Pom got the result."));
  const copy = await fs.readFile(path.join(folder(desktop.dataDir, "scout"), "rooms-checklist.md"));
  expect(copy.equals(request)).toBe(true);
  // Lode sent the file that it got back to Pom.
  const users = await listing(path.join(hub.home, "conversation-files"));
  const returned = users.find((entry) => entry.endsWith("rooms-checklist.md"))!;
  expect((await fs.readFile(path.join(hub.home, "conversation-files", returned))).equals(request)).toBe(true);
  pom.close();
}, 90_000);

it("leaves no file on the laptop after a refusal", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  await workspace(hub.home, "iris", "list.md", "rooms");
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Refuse me.", ["list.md"]), "Going on.");
  await desktop.script("Unused.");
  pom.send("One.");
  pom.answer(await pom.card(), false);
  await until(async () => expect(await hubHistory(gateways)).toContain("refused this request"));
  expect(await laptopFiles(gateways)).toEqual([]);
  await until(async () => expect(await listing(path.join(hub.home, "media", "outbound"))).toEqual([]));
  pom.close();
}, 90_000);

it.each(["no answer", "a stop during the copy"])("leaves no file on the laptop after %s", async (end) => {
  if (end === "no answer") vi.stubEnv("MAGE_ASK_APPROVAL_MS", "3000");
  const gateways = await start();
  const { hub, desktop } = gateways;
  await workspace(hub.home, "iris", "big.md", Buffer.alloc(MB25, 1));
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Big.", ["big.md"]), "Going on.");
  await desktop.script("Unused.");
  const copy = pauseHubCopy(gateways);
  pom.send("Ask.");
  const card = await pom.card();
  if (end === "no answer") await until(async () => expect(await hubHistory(gateways)).toContain("didn't answer within 1 hour"));
  else {
    pom.answer(card, true);
    await copy.firstChunk;
    pom.send("/stop");
  }
  copy.resume();
  await until(async () => expect(await listing(path.join(hub.home, "media", "outbound"))).toEqual([]));
  expect(await laptopFiles(gateways)).toEqual([]);
  expect(await localRuns(gateways, "scout")).toEqual([]);
  pom.close();
}, 90_000);

it("takes only the announced size, and nothing after the request ends", async () => {
  const gateways = await start();
  const { hub } = gateways;
  const { origin, key } = await deviceKey(hub, "bob");
  const sender = await roomDevice(origin, "scout", key);
  const runId = randomUUID(), fileId = randomUUID();
  try {
    expect(await sender.request({ op: "ask_start", runId, conversationId: randomUUID(), agent: "iris", message: "Hi.",
      callerId: "scout", callerName: "scout", hop: 1, hopLimit: 3, files: [{ fileId, name: "list.md", size: 5 }] }))
      .toMatchObject({ kind: "result", value: { pending: true, copying: true } });
    await sender.waitForFrame("ask_file_get");
    const begin = { op: "ask_file_begin", runId, fileId, name: "list.md" };
    expect(await sender.request({ ...begin, size: 6 })).toMatchObject({ kind: "error", error: "This file was not asked for." });
    await sender.request({ op: "ask_stop", runId, stoppedBy: "scout" });
    await until(async () => expect(await sender.request({ ...begin, size: 5 }))
      .toMatchObject({ kind: "error", error: "This file was not asked for." }));
  } finally {
    sender.close();
  }
}, 90_000);

it("copies 25 MB from the laptop to Pom, and back with the reply", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  // Random bytes, so that a lost order of the chunks shows.
  const content = randomBytes(MB25);
  await workspace(desktop.dataDir, "pilot", "big.md", content);
  const users = await (await hub.request("alice", "/api/me")).json() as { user?: { id: string }; id?: string };
  const received = path.join(folder(hub.home, "iris", users.user?.id ?? users.id!), "big.md");
  hub.script({ tool: "send_file", args: { path: received } }, "Sent back.");
  await desktop.script(askTool(POM, "Return it.", ["big.md"]), "Iris sent it back.");
  await say(gateways, "Ask Pom.");
  await until(async () => expect(await localFeed(gateways)).toContain("Iris sent it back."));
  expect((await fs.readFile(received)).equals(content)).toBe(true);
  expect((await fs.readFile(path.join(folder(desktop.dataDir, "pilot"), "big.md"))).equals(content)).toBe(true);
}, 90_000);

it("gives the laptop the reply file of Pom, and only its user can open each file", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  await workspace(desktop.dataDir, "pilot", "list.md", "rooms");
  const users = await (await hub.request("alice", "/api/me")).json() as { user?: { id: string }; id?: string };
  const userId = users.user?.id ?? users.id!;
  hub.script(reply(hub.home, "iris", userId, "result.md", Buffer.from("all checked")), "Checked.");
  await desktop.script(askTool(POM, "Check it.", ["list.md"]), "Iris has the result.");
  await say(gateways, "Ask Pom.");
  await until(async () => expect(await localFeed(gateways)).toContain("Iris has the result."));
  expect(await fs.readFile(path.join(folder(desktop.dataDir, "pilot"), "result.md"), "utf8")).toBe("all checked");
  const [run] = await localRuns(gateways, "pilot");
  const local = await (await desktop.request(`/api/agents/pilot/agent-runs/${run!.id}`)).json() as AgentRunDetail;
  expect(local).toMatchObject({ status: "done", files: [{ name: "list.md", size: 5 }], replyFiles: [{ name: "result.md", size: 11 }] });
  expect(await (await desktop.request(`/api/media/download/${local.replyFiles![0]!.fileId}`)).text()).toBe("all checked");
  const [pomRun] = await hubRuns(gateways);
  const remote = await (await hub.request("alice", `/api/agents/iris/agent-runs/${pomRun!.id}`)).json() as AgentRunDetail;
  for (const file of [remote.files![0]!, remote.replyFiles![0]!]) {
    expect((await hub.request("alice", `/api/media/download/${file.fileId}`)).status).toBe(200);
    expect((await hub.request("bob", `/api/media/download/${file.fileId}`)).status).toBe(403);
  }
}, 90_000);

it("fails a request at once when the link drops during its copy, and starts no run", async () => {
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  await workspace(hub.home, "iris", "big.md", Buffer.alloc(MB25, 1));
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Big.", ["big.md"]), "Going on.");
  await desktop.script("Unused.");
  const copy = pauseHubCopy(gateways);
  pom.send("Ask.");
  pom.answer(await pom.card(), true);
  await copy.firstChunk;
  // Other link traffic goes through while the copy waits, and the request is not a run yet.
  expect(JSON.stringify(await (await desktop.request("/api/agents/pilot/askable-agents")).json())).toContain(POM);
  expect(await hubRuns(gateways)).toEqual([]);
  expect(await localRuns(gateways, "scout")).toEqual([]);
  transport.setOnline(false);
  await until(async () => expect(await hubHistory(gateways)).toContain(
    "The link to orchard-desktop dropped while the files were copied. scout did not get the request. Try again when it is back."));
  copy.resume();
  transport.setOnline(true);
  await until(async () => expect(JSON.stringify(await (await desktop.request("/api/agents/pilot/askable-agents")).json())).toContain(POM));
  expect(await localRuns(gateways, "scout")).toEqual([]);
  expect(await laptopFiles(gateways)).toEqual([]);
  pom.close();
}, 90_000);

it.each(["a lost link", "a restart of the laptop", "a restart of the other gateway"])(
  "goes on with the copy of a reply file after %s, and reports once", async (failure) => {
    const gateways = await start();
    const { hub, desktop, transport } = gateways;
    const content = Buffer.alloc(MB25, 0x63);
    const users = await (await hub.request("alice", "/api/me")).json() as { user?: { id: string }; id?: string };
    hub.script(reply(hub.home, "iris", users.user?.id ?? users.id!, "big.md", content), "Checked.");
    await desktop.script({ tool: "ask_agent", args: { action: "start", agent: POM, message: "Send it.", mode: "async" } },
      "I asked Pom.", "The report is here.");
    const copy = pauseHubCopy(gateways);
    await say(gateways, "Ask Pom.");
    await copy.firstChunk;
    expect((await localRuns(gateways, "pilot"))[0]!.status).toBe("working");
    if (failure === "a lost link") {
      transport.setOnline(false);
      await until(() => expect(hub.roomPeers.peers()).toHaveLength(0));
      copy.resume();
      transport.setOnline(true);
    } else if (failure === "a restart of the laptop") {
      await desktop.stop();
      copy.resume();
      await desktop.start();
      await desktop.script("The report is here.");
    } else {
      transport.setOnline(false);
      copy.resume();
      await hub.restart();
      transport.setTarget(new URL((await hub.request("alice", "/health")).url));
      transport.setOnline(true);
    }
    await until(async () => expect(await localFeed(gateways)).toContain("The report is here."));
    expect((await fs.readFile(path.join(folder(desktop.dataDir, "pilot"), "big.md"))).equals(content)).toBe(true);
    expect((await listing(folder(desktop.dataDir, "pilot"))).filter((name) => name.startsWith("big"))).toEqual(["big.md"]);
    // The requests so far are the ask and the report: the report itself names the path.
    expect(await desktop.prompts()).toContain(`- big.md (25.0 MB): ${path.join(folder(desktop.dataDir, "pilot"), "big.md")}`);
    // The next turn shows that no second report woke Iris.
    await desktop.script("Nothing new.");
    await say(gateways, "Anything else?");
    await until(async () => expect(await localFeed(gateways)).toContain("Nothing new."));
    const items = (await (await desktop.request("/api/agents/pilot/feed")).json() as FeedWindow).items;
    const reports = items.flatMap((item) => item.role === "event" && item.kind === "agent-reports" ? item.reports : []);
    expect(reports).toMatchObject([{ status: "done" }]);
  }, 120_000);

it("delivers a room message and its live status while the copy of a file waits", async () => {
  const gateways = await start({ lends: true });
  const { hub, desktop } = gateways;
  await workspace(hub.home, "iris", "big.md", Buffer.alloc(MB25, 1));
  const room = await threadRoom(desktop);
  const pom = await page(gateways, POM);
  const answer = latch();
  hub.script(askTool(LODE, "Big.", ["big.md"]), async () => { await answer.promise; return "The harvest starts Tuesday."; }, "Pom got it.");
  await desktop.script("Lode read it.");
  const copy = pauseHubCopy(gateways);
  pom.send("Ask.");
  pom.answer(await pom.card(), true);
  await copy.firstChunk;
  await room.post("during", "@iris when does the harvest start?");
  await until(async () => expect((await room.feed()).roomRuns).toEqual([expect.objectContaining({ agentId: "iris@ridge" })]));
  answer.resolve();
  await room.answered("The harvest starts Tuesday.");
  // The copy still waits: Lode has no run yet.
  expect(await localRuns(gateways, "scout")).toEqual([]);
  copy.resume();
  await until(async () => expect(await hubHistory(gateways)).toContain("Pom got it."));
  pom.close();
}, 90_000);

it("stops a copy of a reply file and brings no file", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const users = await (await hub.request("alice", "/api/me")).json() as { user?: { id: string }; id?: string };
  hub.script(reply(hub.home, "iris", users.user?.id ?? users.id!, "big.md", Buffer.alloc(MB25, 1)), "Checked.");
  await desktop.script({ tool: "ask_agent", args: { action: "start", agent: POM, message: "Send it." } }, "Unused.");
  const copy = pauseHubCopy(gateways);
  await say(gateways, "Ask Pom.");
  await copy.firstChunk;
  await say(gateways, "/stop");
  await until(async () => expect((await localRuns(gateways, "pilot"))[0]!.status).toBe("stopped"));
  copy.resume();
  expect(await listing(folder(desktop.dataDir, "pilot"))).toEqual([]);
}, 90_000);

it("gives no file to another link, takes no file that it did not ask for, and refuses a bad name", async () => {
  const gateways = await start();
  const { hub } = gateways;
  await workspace(hub.home, "iris", "list.md", "rooms");
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "Wait.", ["list.md"]), "Unused.");
  pom.send("Ask.");
  const card = await pom.card();
  const stored = JSON.parse(await fs.readFile(path.join(hub.home, "media", "metadata.json"), "utf8")) as Record<string, unknown>;
  const fileId = Object.keys(stored)[0]!;
  const { origin, key } = await deviceKey(hub, "bob");
  const other = await roomDevice(origin, "scout", key);
  try {
    expect(await other.request({ op: "ask_file_get", runId: card.ask.runId, fileId })).toMatchObject({ kind: "error", error: "File not found." });
    expect(await other.request({ op: "ask_file_begin", runId: card.ask.runId, fileId, name: "list.md", size: 5 }))
      .toMatchObject({ kind: "error", error: "This file was not asked for." });
    for (const name of ["../list.md", "/etc/list.md", "a\\b.md", "a\u0000.md"]) {
      expect(await other.request({ op: "ask_start", runId: randomUUID(), conversationId: randomUUID(), agent: "iris", message: "Hi.",
        callerId: "scout", callerName: "scout", hop: 1, hopLimit: 3, files: [{ fileId: randomUUID(), name, size: 5 }] }))
        .toMatchObject({ kind: "result", value: { error: expect.stringContaining("can't be received") } });
    }
  } finally {
    other.close();
    pom.close();
  }
}, 90_000);

it("leaves no reply file when the run stops after the first of two files", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const users = await (await hub.request("alice", "/api/me")).json() as { user?: { id: string }; id?: string };
  const userId = users.user?.id ?? users.id!;
  hub.script(reply(hub.home, "iris", userId, "first.md", Buffer.from("one")), reply(hub.home, "iris", userId, "big.md", Buffer.alloc(MB25, 1)), "Checked.");
  await desktop.script({ tool: "ask_agent", args: { action: "start", agent: POM, message: "Send both." } }, "Unused.");
  // The first file has one chunk. Hold the first chunk of the second file.
  const second = latch(), release = latch();
  let chunks = 0;
  const current = hub.roomPeers.fileLink.bind(hub.roomPeers);
  vi.spyOn(hub.roomPeers, "fileLink").mockImplementation((key) => {
    const link = current(key);
    return { ...link, async binary(bytes) {
      const accepted = await link.binary(bytes);
      if (++chunks === 2) second.resolve();
      if (chunks > 1) await release.promise;
      return accepted;
    } };
  });
  await say(gateways, "Ask Pom.");
  await second.promise;
  await say(gateways, "/stop");
  await until(async () => expect((await localRuns(gateways, "pilot"))[0]!.status).toBe("stopped"));
  release.resolve();
  await until(async () => expect(await listing(path.join(desktop.dataDir, "media", "outbound"))).toEqual([]));
  expect(await listing(folder(desktop.dataDir, "pilot"))).toEqual([]);
}, 90_000);

it("sends text but no files to a gateway that can't receive them", async () => {
  const gateways = await start();
  const { hub, desktop } = gateways;
  const peers = hub.roomPeers.peers.bind(hub.roomPeers);
  vi.spyOn(hub.roomPeers, "peers").mockImplementation(() => peers().map((peer) => Object.assign(peer, { agentFiles: undefined })));
  await workspace(hub.home, "iris", "list.md", "rooms");
  const pom = await page(gateways, POM);
  hub.script(askTool(LODE, "With a file.", ["list.md"]), askTool(LODE, "Text only.", []), "Done.");
  await desktop.script("Lode read it.");
  pom.send("Ask.");
  const card = await pom.card();
  expect(card.ask.message).toBe("Text only.");
  expect(await hubHistory(gateways)).toContain("orchard-desktop must be updated to receive files. Nothing was sent.");
  pom.answer(card, true);
  await until(async () => expect(await hubHistory(gateways)).toContain("Lode read it."));
  pom.close();
}, 90_000);

it("reports the offline gateway after the offline limit, also during a copy of a reply file", async () => {
  vi.stubEnv("MAGE_LINKED_RUN_OFFLINE_MS", "2000");
  const gateways = await start();
  const { hub, desktop, transport } = gateways;
  const users = await (await hub.request("alice", "/api/me")).json() as { user?: { id: string }; id?: string };
  hub.script(reply(hub.home, "iris", users.user?.id ?? users.id!, "big.md", Buffer.alloc(MB25, 1)), "Checked.");
  await desktop.script({ tool: "ask_agent", args: { action: "start", agent: POM, message: "Send it.", mode: "async" } },
    "I asked Pom.", "The report is here.");
  const copy = pauseHubCopy(gateways);
  await say(gateways, "Ask Pom.");
  await copy.firstChunk;
  transport.setOnline(false);
  copy.resume();
  await until(async () => expect(await localFeed(gateways)).toContain("The report is here."));
  expect(await localFeed(gateways)).toContain("ridge is offline");
  expect(await listing(folder(desktop.dataDir, "pilot"))).toEqual([]);
}, 90_000);
