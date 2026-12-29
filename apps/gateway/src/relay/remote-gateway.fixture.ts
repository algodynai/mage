// Starts a gateway with a fake model, for the relay tests. It runs in its own process.
// Env: FIXTURE_HOME (state dir), FIXTURE_AGENTS (comma list of agent ids, each with an optional ":Name"), FIXTURE_LABEL (reply prefix).
import path from "node:path";
import os from "node:os";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { setTimeout } from "node:timers/promises";
import type { JobTickInput } from "@mage/shared";
import { writeTestV3Config } from "../test-utils/v3-config.js";

const home = process.env.FIXTURE_HOME ?? "";
const label = process.env.FIXTURE_LABEL ?? "gateway";
process.env.MAGE_HOME = path.join(home, ".mage");
process.env.HOME = home;
const roomLending = process.env.FIXTURE_LEND_ROOMS === "1";
if (roomLending) os.hostname = () => "orchard-desktop";

await writeTestV3Config(process.env.MAGE_HOME, {
  agents: (process.env.FIXTURE_AGENTS ?? "").split(",").map((entry) => {
    const [id, name] = entry.split(":");
    return { id, name, model: { provider: "faux", model: "fixture" } };
  }),
  extraConfig: { ...(roomLending && { rooms: { lendAgents: true } }), ...JSON.parse(process.env.FIXTURE_CONFIG || "{}") },
});

const { piAdapter } = await import("../sdk/pi/adapter.js");
piAdapter.run = async (params) => {
  const text = `${label} answers ${params.agentId}: ${params.message}`;
  params.onHistoryEvent({ type: "user", text: params.message, timestamp: Date.now() });
  params.onEvent({ type: "text", data: text });
  params.onHistoryEvent({ type: "assistant_text", text, timestamp: Date.now() });
  params.onHistoryEvent({ type: "turn_end", timestamp: Date.now() });
  return { text };
};

const { getExtensionRuntime } = await import("../extensions/registry.js");
// With FIXTURE_OPEN_LOOPS=1, the agents have the Open loops tools and a room can connect a channel.
const openLoops = process.env.FIXTURE_OPEN_LOOPS === "1";
getExtensionRuntime().load([(await import("../durable/agent-conversations-extension.js")).agentConversationsExtension,
  ...(openLoops ? [(await import("../durable-mode/open-loops-extension.js")).openLoopsExtension] : [])]);
const { startServer } = await import("../server/index.js");
const { createDurableFaux } = await import("../durable/faux.js");
const faux = createDurableFaux();
const gate = process.env.FIXTURE_TURN_GATE;
const reply = process.env.FIXTURE_REPLY ?? "The linked orchard has three crates.";
if (gate) {
  const gatedReply = async (_model: string, signal?: AbortSignal) => {
    while (!existsSync(gate)) await setTimeout(25, undefined, { signal });
    return reply;
  };
  faux.script(gatedReply, gatedReply, gatedReply);
} else {
  faux.script(reply);
}
// With FIXTURE_JOBS=1, a test can run a job tick of this gateway.
const jobs = process.env.FIXTURE_JOBS === "1" || openLoops
  ? (await import("../extensions/context.js")).createExtensionContext((await import("../config/index.js")).loadConfig())
  : undefined;
if (openLoops) jobs?.registerChannelVerifier?.("slack", () => true);
const server = startServer(0, "127.0.0.1", undefined, { createModels: faux.createModels, channelContext: jobs });
if (process.send) process.on("message", (message: { script?: Parameters<typeof faux.script>; gate?: string; held?: Parameters<typeof faux.script>[0]; count?: boolean; prompts?: boolean; tick?: Omit<Extract<JobTickInput, { owner: string }>, "signal"> }) => {
  // The test reads the result of the job from the feed.
  if (message.tick) void jobs?.runJobTick?.({ ...message.tick, signal: new AbortController().signal }).catch((error: unknown) => console.warn(error));
  if (message.count) process.send?.({ count: faux.callCount() });
  if (message.prompts) process.send?.({ prompts: JSON.stringify(faux.requests.map((request) => request.messages)) });
  if (message.script) {
    const gate = message.gate;
    faux.script(...message.script, ...(gate ? [async (_model: string, signal?: AbortSignal) => {
      while (!existsSync(gate)) await setTimeout(25, undefined, { signal });
      return (message.held ?? "The fixture continued.") as string;
    }] : []));
    process.send?.({ scripted: true });
  }
});
server.once("listening", () => {
  console.log(`PORT ${(server.address() as AddressInfo).port}`);
});
