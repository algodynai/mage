import type { DeliverySink, Extension, ExtensionAgentToolContext } from "@mage/shared";
import { z } from "zod";
import { readOpenLoops } from "./open-loops-read.js";
import { openLoopOffer, postJobAlert, postOpenLoop, settleJobAlert, withdrawOpenLoop, type PostingRun } from "./open-loop-post.js";
import { durableAgentEligible } from "./resolve.js";

const postDescription =
  "Put a question or an open loop into the Open loops view of a person. Post only when a person must act or decide. " +
  "Do not post progress or success reports. In a chat with that person, ask in your reply instead: Mage finds the question, " +
  "and a post with other words later shows it twice. Use the same key for the same topic, for example the Linear issue: " +
  "a second post updates the item. Set waiting to false for a loop that does not wait for the person. " +
  "Withdraw the item when it is settled elsewhere. In a room, the other members can read the text of this call in the run.";

const listDescription =
  "Read the open loops of the person who started this run: what waits for them, what is new, who works and what is open. " +
  "Use it for \"what is open?\" and \"what waits for me?\". It changes nothing.";

const text = (maxLength: number, description?: string) => ({ type: "string", maxLength, ...(description && { description }) });
const key = text(200, "Names the topic, for example the Linear issue.");

/** A single-user gateway has no person field. */
function parameters(required: string[], properties: Record<string, unknown>, multiUser: boolean) {
  const person = { type: "string", description: "Account ID or email address. Default: the person of this run." };
  return { type: "object", properties: { ...properties, ...(multiUser && { person }) }, required, additionalProperties: false };
}

const postFields = {
  key,
  question: text(240, "One sentence. The text of the list row."),
  context: text(8_000, "What the person needs to decide."),
  suggestedAnswer: text(1_000),
  due: { type: "string", description: "YYYY-MM-DD" },
  source: {
    type: "object",
    properties: { url: { type: "string", description: "http or https" }, title: text(240) },
    required: ["url"],
  },
  waiting: { type: "boolean", description: "Default true." },
};

/** The run of a tool call, from what the gateway set. */
function postingRun({ agent, config, userId, actorKind, actorUserId, sessionId, run }: ExtensionAgentToolContext): PostingRun {
  return {
    agent, config, userId: actorKind === "user" ? actorUserId : userId,
    chatOwnerId: userId, chatRef: run?.reportConversationRef,
    readerId: run?.openLoopsReader?.userId, roomId: /^room:([^/]+)/.exec(sessionId ?? "")?.[1],
  };
}

/** The delivery target `openLoops` of a scheduled job. */
const jobSink: DeliverySink = async ({ agent, destination, text, job }) => {
  if (!job) throw new Error("Open loops takes the alerts of scheduled jobs only.");
  await postJobAlert({ agent, destination, job }, text);
};
jobSink.settle = settleJobAlert;

let unregisterDeliverySink: (() => void) | undefined;

export const openLoopsExtension: Extension = {
  id: "openLoops",
  displayName: "Open loops",
  description: "Ask a person through the Open loops view, and read their open loops.",
  factory: true,
  dependencies: [],
  routePrefixes: [],
  configSchema: z.object({}),
  validateConfig: () => ({ valid: true, errors: [] }),
  registerRoutes: () => {},
  async start(ctx) {
    unregisterDeliverySink = ctx.registerDeliverySink("openLoops", jobSink,
      ({ agent, userId }) => openLoopOffer({ agent, config: ctx.getConfig(), userId }));
  },
  async stop() {
    unregisterDeliverySink?.();
    unregisterDeliverySink = undefined;
  },
  capabilities: () => [],
  getAgentTools: (agent, context) => {
    // Only an agent that can run in continuous sessions can take an answer in a thread.
    if (!durableAgentEligible(agent)) return [];
    const multiUser = context?.config.extensions?.multiUser?.enabled === true;
    return [
      {
        name: "open_loops_list",
        core: true,
        description: listDescription,
        parameters: { type: "object", properties: { offset: { type: "integer", minimum: 0, description: "Default 0." } } },
        execute: async (args, call) => readOpenLoops(call, args),
      },
      {
        name: "open_loops_post",
        // Directly available, never deferred.
        core: true,
        description: postDescription,
        parameters: parameters(["key", "question", "context"], postFields, multiUser),
        execute: async (args, call) => postOpenLoop(postingRun(call), args),
      },
      {
        name: "open_loops_withdraw",
        description: "Withdraw your item when it is settled: one that you posted, by key, or a question of open_loops_list, by id. " +
          "The person reads the reason.",
        parameters: parameters(["reason"], {
          key, id: { type: "string", description: "From open_loops_list, instead of key." }, reason: text(2_000, "One line."),
          answered: { type: "boolean", description: "True when the person answered it, here or elsewhere." },
        }, multiUser),
        execute: async (args, call) => withdrawOpenLoop(postingRun(call), args),
      },
    ];
  },
};
