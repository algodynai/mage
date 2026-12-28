import type { Extension } from "@mage/shared";
import { z } from "zod";
import { agentConversationsOn } from "./hop-limit.js";

const askAgentTool = {
  name: "ask_agent",
  // Directly available, never deferred.
  core: true,
  description:
    "Ask another agent for help. Actions: start (agent, message), resume (runId, message), " +
    "steer (runId, message), status (runId, wait), stop (runId), list. start and resume take mode: sync (default) waits for a short answer in this turn; " +
    "async hands off long work, so end your turn and one later message brings all reports. " +
    "Use steer to add a text message to a run that still works; it returns at once, and one report covers the request and the addition. " +
    "Use resume for a new request after the run ended. " +
    "If a sync result says the run is still working, call status with wait true, or end your turn and get the report later.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["start", "resume", "steer", "status", "stop", "list"] },
      agent: { type: "string", description: "ID of the agent to ask (start)." },
      runId: { type: "string", description: "Run ID (resume, steer, status, stop)." },
      message: { type: "string", description: "Request for the agent (start, resume), or addition to it (steer)." },
      files: { type: "array", items: { type: "string" }, description: "Files to attach." },
      wait: { type: "boolean", description: "Wait for the answer (status)." },
      mode: { type: "string", enum: ["sync", "async"], description: "sync waits, async hands off (start, resume)." },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

/** Provides `ask_agent`. Durable runs the call, because it needs the conversation and the turn. */
export const agentConversationsExtension: Extension = {
  id: "agentConversations",
  displayName: "Agent Conversations",
  description: "Ask other agents for help.",
  factory: true,
  dependencies: [],
  routePrefixes: [],
  configSchema: z.object({}),
  validateConfig: () => ({ valid: true, errors: [] }),
  registerRoutes: () => {},
  async start() {},
  async stop() {},
  capabilities: () => [],
  getAgentTools: () => agentConversationsOn()
    ? [{ ...askAgentTool, execute: async () => ({ isError: true, error: "Tool is no longer available." }) }]
    : [],
};
