import path from "node:path";
import { lazyStream, isRetryableAssistantError, normalizeContext, type AssistantMessage, type AssistantMessageEvent } from "@earendil-works/pi-ai-durable";
import { createModels, type Models } from "@earendil-works/pi-ai-durable/models";
import { isPiSdk, isSafetyRefusal, type AgentConfig } from "@mage/shared";
import { CONFIG_DIR, getAgent, loadConfig } from "../config/index.js";
import { resolveGatewayModelCredentials, safeProviderError } from "../desktop/model-auth.js";
import { isProviderBadRequest, reportedProviderStatus } from "../provider-bad-request.js";
import { fallbackFailureMessage, type getModelPolicy } from "./fallback.js";
import { getExtensionRuntime } from "../extensions/registry.js";
import { durableExtensionEnv } from "./env.js";
import { fitTranscriptImages } from "./image-fit.js";
import { runtimeModel, streamRuntime, type RuntimeConversation } from "./runtime.js";

type RequestPolicy = (sessionId?: string) => Promise<Awaited<ReturnType<typeof getModelPolicy>> | undefined>;
export type DurableModelsFactory = (agent: AgentConfig, requestPolicy: RequestPolicy, runtimeConversation?: RuntimeConversation) => Models | Promise<Models>;

export const createDurableModels: DurableModelsFactory = async (agent, requestPolicy, runtimeConversation) => {
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await ModelRuntime.create({
    authPath: path.join(CONFIG_DIR, "auth.json"),
    modelsPath: path.join(CONFIG_DIR, "models.json"),
    refreshOnCreate: false,
  });
  await runtime.refresh({ allowNetwork: false });
  const models = createModels();
  for (const provider of runtime.getProviders()) models.setProvider(provider);
  return withDurableRequestPolicy(models, requestPolicy, { agentId: agent.id, runtime: runtimeConversation && { agentId: agent.id, conversation: runtimeConversation } });
};

async function* safeModelEvents(
  events: AsyncIterable<AssistantMessageEvent>,
  fallback: boolean,
  mapError: (error: AssistantMessage) => string | undefined,
  key?: string,
) {
  const thoughtTimes = new Map<number, { startedAt?: number; endedAt?: number }>();
  const stamp = (message: AssistantMessage, index: number) => {
    const block = message.content[index];
    const times = thoughtTimes.get(index);
    if (block?.type === "thinking" && times) Object.assign(block, times);
  };
  for await (const event of events) {
    if (event.type === "thinking_start" || event.type === "thinking_end") {
      const times = thoughtTimes.get(event.contentIndex) ?? {};
      if (event.type === "thinking_start") times.startedAt ??= Date.now();
      else times.endedAt ??= Date.now();
      thoughtTimes.set(event.contentIndex, times);
      stamp(event.partial, event.contentIndex);
    } else if (event.type === "done" || event.type === "error") {
      const message = event.type === "done" ? event.message : event.error;
      for (const index of thoughtTimes.keys()) stamp(message, index);
    }
    if (event.type !== "error") {
      yield event;
      continue;
    }
    const mapped = event.reason === "error" ? mapError(event.error) : undefined;
    if (mapped !== undefined) {
      const error = { ...event.error, errorMessage: mapped };
      delete error.diagnostics;
      if (fallback && isRetryableAssistantError(error)) error.errorMessage = fallbackFailureMessage(mapped);
      yield { ...event, error };
      continue;
    }
    if (!event.error.errorMessage) {
      yield event;
      continue;
    }
    const errorMessage = isSafetyRefusal(undefined, event.error.errorMessage)
      ? "The model refused to complete the request."
      : fallback && isRetryableAssistantError(event.error)
        ? fallbackFailureMessage(event.error.errorMessage)
        : key ? event.error.errorMessage.replaceAll(key, "[redacted]") : event.error.errorMessage;
    yield { ...event, error: { ...event.error, errorMessage } };
  }
}

export function withDurableRequestPolicy(
  models: Models,
  requestPolicy: RequestPolicy,
  { agentId, useFixtureProvider = false, runtime }: {
    agentId?: string;
    useFixtureProvider?: boolean;
    runtime?: { agentId: string; conversation: RuntimeConversation };
  } = {},
): Models {
  const agentRuntimeModel = () => {
    const agent = runtime && getAgent(runtime.agentId);
    return agent && !isPiSdk(agent.sdk) ? runtimeModel(agent.sdk, agent.model.model) : undefined;
  };
  const getModel = models.getModel.bind(models);
  const getModels = models.getModels.bind(models);
  // The lookup has no conversation. A gateway model wins, because its window controls compaction:
  // the stream call then decides for its conversation.
  models.getModel = (provider, id) => {
    const known = getModel(provider, id);
    if (known || !runtime) return known;
    const current = agentRuntimeModel();
    return (current?.provider === provider && current.id === id) || getExtensionRuntime().getAgentRuntimes().has(provider)
      ? runtimeModel(provider, id) : undefined;
  };
  models.getModels = (provider) => {
    const current = agentRuntimeModel();
    const available = getModels(provider);
    return current && (provider === undefined || provider === current.provider) &&
      !available.some((model) => model.provider === current.provider && model.id === current.id)
      ? [current, ...available]
      : available;
  };
  const streamSimple = models.streamSimple.bind(models);
  const streamWithPolicy: Models["streamSimple"] = (model, context, options) => lazyStream(model, async () => {
    const transcript = await fitTranscriptImages(context);
    const policy = await requestPolicy(options?.sessionId);
    const fallback = policy?.fallback ?? false;
    const agent = agentId && getAgent(agentId);
    let status: number | undefined;
    const responseOptions: NonNullable<typeof options> = {
      ...options,
      async onResponse(response, responseModel) {
        status = response.status;
        await options?.onResponse?.(response, responseModel);
      },
    };
    const mapError = () => (error: AssistantMessage) => {
      const httpStatus = reportedProviderStatus(status, error.diagnostics);
      const message = error.errorMessage ?? "";
      if (isProviderBadRequest(httpStatus, message)) {
        return safeProviderError(httpStatus, message);
      }
    };
    if (!agent) {
      return safeModelEvents(streamSimple(model, transcript, responseOptions), fallback, mapError());
    }
    const primary = policy?.primary;
    // A model of a project keeps its own credential, also when the agent has the same model.
    const live = !primary || (!primary.lead?.model && agent.model.provider === primary.provider && agent.model.model === primary.modelId);
    const mode = live ? agent.auth?.mode : primary.mode;
    const source = fallback ? undefined : live ? agent.model.source : primary.source;
    const env = durableExtensionEnv(agent, loadConfig());
    const auth = await resolveGatewayModelCredentials({
      provider: model.provider, model: model.id,
      source,
      mode: model.provider === (primary?.provider ?? agent.model.provider) && mode !== "proxy" ? mode : undefined,
      env, signal: options?.signal,
    });
    if (!auth) throw new Error(`Provider is not configured: ${model.provider}`);
    const requestModel = useFixtureProvider ? model : auth.model;
    const provider = useFixtureProvider ? models.getProvider(model.provider) : auth.provider;
    if (!requestModel || !provider) throw new Error(`Model is not configured: ${model.provider}/${model.id}`);
    const target = auth.baseUrl ? { ...requestModel, baseUrl: auth.baseUrl } : requestModel;
    const requestOptions = {
      ...responseOptions, apiKey: auth.apiKey, headers: { ...auth.headers, ...options?.headers },
      env: { ...env, ...auth.env, ...options?.env },
    };
    let events: AsyncIterable<AssistantMessageEvent>;
    if (target.provider === "openai-codex") {
      // Models re-resolves API keys, but the Codex provider only registers OAuth.
      const { transformHeaders, ...providerOptions } = requestOptions;
      const headers = transformHeaders ? await transformHeaders(providerOptions.headers ?? {}) : providerOptions.headers;
      events = provider.streamSimple(target, normalizeContext(transcript), {
        ...providerOptions, headers, transport: "sse",
      });
    } else if (useFixtureProvider) {
      events = streamSimple(target, transcript, requestOptions);
    } else {
      // Dispatch with the provider used for auth so a config edit cannot mix request settings.
      const requestModels = createModels();
      requestModels.setProvider(provider);
      events = requestModels.streamSimple(target, transcript, requestOptions);
    }
    return safeModelEvents(events, fallback, mapError(), auth.apiKey);
  }, undefined, options?.signal);
  models.streamSimple = runtime ? (model, transcript, options) => lazyStream(model, async () => {
    // Each conversation has its own answer. A call with no stored turn follows the agent.
    const turn = await runtime.conversation.turnOf?.(options?.sessionId);
    const agent = getAgent(runtime.agentId);
    const current = turn
      ? turn.runtime ? runtimeModel(turn.runtime, turn.modelId) : undefined
      : agentRuntimeModel();
    return current && agent
      ? streamRuntime(current, normalizeContext(transcript), options, runtime.conversation)
      : streamWithPolicy(model, transcript, options);
  }) : streamWithPolicy;
  return models;
}
