import type { Context } from "@earendil-works/chord/context";
import { defineExtension, defineTool, type ConversationId, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { applyPlan, editTopic, emptyMemory, MemoryDoc, planParameters, topicEditParameters } from "./memory.js";

const noParameters = { type: "object", additionalProperties: false } as const;

export const keeperRunParameters = {
  type: "object",
  properties: {
    dryRun: { type: "boolean" },
    lookbackHours: { type: "number", minimum: 0, maximum: 24 },
    hygiene: { type: "boolean" },
  },
  additionalProperties: false,
} as const;

export type KeeperRunArgs = { dryRun?: boolean; lookbackHours?: number; hygiene?: boolean };

/** Memory operations shared by the Pi extension and the CLI runtime bridge. */
export type MemoryAccess = {
  audienceOf: (id: ConversationId) => string | undefined;
  read: (key: string) => Promise<ReturnType<typeof emptyMemory>>;
  edit: (key: string, input: unknown, at: number) => Promise<unknown>;
  keeperRun: (id: ConversationId, args: Required<KeeperRunArgs>) => Promise<unknown>;
  now: () => number;
};

export const memoryToolDefinitions = [
  { name: "topics_get", description: "Read the remembered open loops, decisions, and digests for this audience.", parameters: noParameters },
  { name: "topics_update", description: "Resolve an open loop into a decision or drop any remembered topic by id.", parameters: topicEditParameters },
  {
    name: "memory_keeper_run",
    description: "Run the memory keeper for this audience now. A dry run (the default) proposes changes without saving. Set dryRun to false to apply them. lookbackHours (0 to 24) replays recent main turns. Set hygiene to force the staleness pass.",
    parameters: keeperRunParameters,
  },
] as const;

function keeperRunArgs(args: unknown): Required<KeeperRunArgs> {
  const input = (args ?? {}) as KeeperRunArgs;
  const hours = typeof input.lookbackHours === "number" && Number.isFinite(input.lookbackHours) ? input.lookbackHours : 0;
  return {
    dryRun: input.dryRun !== false,
    lookbackHours: Math.min(24, Math.max(0, hours)),
    hygiene: input.hygiene === true,
  };
}

export async function runMemoryTool(access: MemoryAccess, id: ConversationId, name: string, args: unknown): Promise<unknown> {
  const key = access.audienceOf(id);
  if (name === "topics_get") {
    if (key === undefined) return { topics: [] };
    const { topics } = await access.read(key);
    return { topics };
  }
  if (key === undefined) throw new Error("Memory audience is unavailable.");
  if (name === "topics_update") return access.edit(key, args, access.now());
  if (name === "memory_keeper_run") return access.keeperRun(id, keeperRunArgs(args));
  throw new Error(`Unknown memory tool: ${name}`);
}

function memoryResult(value: object) {
  return { output: [{ type: "text" as const, text: JSON.stringify(value) }], details: { hidden: true } };
}

export function createMemoryTools(
  audienceOf: (id: ConversationId) => string | undefined,
  keeperRun?: (id: ConversationId, args: Required<KeeperRunArgs>) => Promise<unknown>,
) {
  async function read(api: ToolExecutionApi, context: Context) {
    const key = audienceOf(api.conversationId);
    return (key === undefined ? undefined : await api.snapshot(MemoryDoc, key, context)) ?? emptyMemory();
  }

  function accessFor(api: ToolExecutionApi, context: Context): MemoryAccess {
    return {
      audienceOf,
      read: async (key) => (await api.snapshot(MemoryDoc, key, context)) ?? emptyMemory(),
      edit: async (key, input, at) => api.commit(async (tx) => editTopic(await tx.doc(MemoryDoc, key, null), input, at), context),
      keeperRun: async (id, args) => {
        if (!keeperRun) throw new Error("Memory keeper is unavailable.");
        return keeperRun(id, args);
      },
      now: () => api.now(),
    };
  }

  async function run(api: ToolExecutionApi, context: Context, name: string, args: unknown) {
    return memoryResult(await runMemoryTool(accessFor(api, context), api.conversationId, name, args) as object);
  }

  return defineExtension({
    name: "mage-memory",
    tools: [
      defineTool({
        name: "topics_get", description: "Read the remembered open loops, decisions, and digests for this audience.",
        parameters: noParameters,
        async execute(_args, api, context) {
          return run(api, context, "topics_get", _args);
        },
      }),
      defineTool({
        name: "topics_update", description: "Resolve an open loop into a decision or drop any remembered topic by id.",
        parameters: topicEditParameters,
        async execute(input, api, context) {
          return run(api, context, "topics_update", input);
        },
      }),
      defineTool({
        name: "memory_keeper_run",
        description: "Run the memory keeper for this audience now. A dry run (the default) proposes changes without saving. Set dryRun to false to apply them. lookbackHours (0 to 24) replays recent main turns. Set hygiene to force the staleness pass.",
        parameters: keeperRunParameters,
        async execute(input, api, context) {
          return run(api, context, "memory_keeper_run", input);
        },
      }),
      defineTool({
        name: "plan_get", description: "Read the current plan and drift notes for this audience.",
        parameters: noParameters,
        async execute(_args, api, context) {
          const { plan, drift } = await read(api, context);
          return memoryResult({ plan, drift });
        },
      }),
      defineTool({
        name: "plan_update", description: "Replace both the goals and the next steps of the current plan.",
        parameters: planParameters,
        async execute(input, api, context) {
          const key = audienceOf(api.conversationId);
          if (key === undefined) throw new Error("Memory audience is unavailable.");
          const plan = await api.commit(async (tx) => {
            const doc = await tx.doc(MemoryDoc, key, null);
            const { plan } = applyPlan(doc, input, api.now());
            doc.plan = plan;
            return plan;
          }, context);
          return memoryResult({ plan });
        },
      }),
    ],
  });
}
