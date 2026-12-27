import {
  LangfuseExtensionConfigSchema,
  type AgentHistoryEvent,
  type AgentStreamEvent,
  type Extension,
  type ExtensionContext,
} from "@mage/shared";
import { isDeepStrictEqual } from "node:util";
import { LangfuseTracer, type LangfuseTracerConfig } from "./tracer.js";

let tracer: LangfuseTracer | undefined;
let unsubscribeStream: (() => void) | undefined;
let unsubscribeHistory: (() => void) | undefined;
let context: ExtensionContext | undefined;
/** The settings of the running tracer. */
let settings: LangfuseTracerConfig | undefined;

export function resolveLangfuseEnvironment(config: {
  env?: string;
  environment?: string;
}): string {
  return (
    config.environment ??
    config.env ??
    process.env.LANGFUSE_ENV ??
    process.env.LANGFUSE_TRACING_ENVIRONMENT ??
    process.env.LANGFUSE_ENVIRONMENT ??
    "dev"
  );
}

function resolveSettings(ctx: ExtensionContext): LangfuseTracerConfig {
  const config = LangfuseExtensionConfigSchema.parse(
    ctx.getConfig().extensions?.langfuse
  );
  // An empty value counts as no value, as in the Features API.
  const baseUrl =
    config.baseUrl ||
    process.env.LANGFUSE_BASE_URL ||
    process.env.LANGFUSE_BASEURL;
  return {
    publicKey: config.publicKey || process.env.LANGFUSE_PUBLIC_KEY!,
    secretKey: config.secretKey || process.env.LANGFUSE_SECRET_KEY!,
    // With a slash at the end, the exporter posts to `//api`, which Langfuse redirects.
    baseUrl: baseUrl?.replace(/\/+$/, ""),
    flushAt: config.flushAt,
    flushInterval: config.flushInterval,
    debug: config.debug,
    environment: resolveLangfuseEnvironment(config),
  };
}

function startTracer(next: LangfuseTracerConfig) {
  settings = next;
  tracer = new LangfuseTracer(next);
  tracer.start();
}

const langfuseExtension: Extension = {
  id: "langfuse",
  displayName: "Langfuse",
  factory: true,
  description: "Langfuse tracing for agent runs",
  dependencies: [],
  configSchema: LangfuseExtensionConfigSchema,
  routePrefixes: [],
  validateConfig(raw) {
    const result = LangfuseExtensionConfigSchema.safeParse(raw);
    if (!result.success) {
      return {
        valid: false,
        errors: result.error.issues.map((issue) => issue.message),
      };
    }

    const errors: string[] = [];
    if (!result.data.publicKey && !process.env.LANGFUSE_PUBLIC_KEY) {
      errors.push("Langfuse publicKey or LANGFUSE_PUBLIC_KEY is required");
    }
    if (!result.data.secretKey && !process.env.LANGFUSE_SECRET_KEY) {
      errors.push("Langfuse secretKey or LANGFUSE_SECRET_KEY is required");
    }

    return { valid: errors.length === 0, errors };
  },
  registerRoutes() {},
  async start(ctx: ExtensionContext) {
    context = ctx;
    startTracer(resolveSettings(ctx));
    unsubscribeStream = ctx.subscribe("agent.stream", (event) => {
      void tracer?.handleStreamEvent(event as AgentStreamEvent);
    });
    unsubscribeHistory = ctx.subscribe("agent.history", (event) => {
      tracer?.handleHistoryEvent(event as AgentHistoryEvent);
    });
  },
  async stop() {
    unsubscribeStream?.();
    unsubscribeStream = undefined;
    unsubscribeHistory?.();
    unsubscribeHistory = undefined;
    await tracer?.stop();
    tracer = undefined;
    context = undefined;
  },
  async onConfigReload() {
    if (!context || !tracer) return;
    const next = resolveSettings(context);
    if (isDeepStrictEqual(next, settings)) return;
    // The old tracer stops first: its stop clears the shared tracer provider.
    const previous = tracer;
    tracer = undefined;
    await previous.stop();
    startTracer(next);
  },
  capabilities() {
    return ["langfuse-tracing"];
  },
};

export { langfuseExtension };
