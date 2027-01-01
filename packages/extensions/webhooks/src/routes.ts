import crypto from "node:crypto";
import type {
  AgentConfig,
  BackgroundInputScope,
  ExtensionContext,
  Handoff,
  HandoffSource,
  WebhookConfig,
  WebhookLastCall,
} from "@mage/shared";
import type { Hono } from "hono";
import {
  getScriptMounts,
  parseWakeAgent,
  resolveScriptPath,
  runScript,
  ScriptExecutionError,
  ScriptPathError,
} from "@mage/shared/node/script";
import {
  interpolateWebhookPrompt,
  resolveWebhookPrompt,
  WebhookPromptError,
  type WebhookPrompt,
} from "./prompt.js";
import {
  getCachedWebhookSecrets,
  setCachedWebhookSecrets,
  webhookSecretKey,
  type WebhookSecrets,
} from "./secrets.js";
import { getWebhookCallStore } from "./calls.js";
import { verifyWebhookSignature } from "./verify.js";

type WebhooksRuntime = {
  ctx: ExtensionContext;
  /** Omitted when no webhook is configured, so the secret store is left unread. */
  secrets?: WebhookSecrets;
};

let runtime: WebhooksRuntime | null = null;
export const WEBHOOK_SCRIPT_OWNER = "webhooks";
const DURABLE_PAYLOAD_CHARS = 4_000;
const DURABLE_HEADERS_CHARS = 1_000;
const DURABLE_GATE_CONTEXT_CHARS = 1_000;
const PRIVATE_HEADER = /^(?:authorization|proxy-authorization|cookie|x-hub-signature.*|x-notion-signature|x-zendesk-webhook-signature|webhook-signature|linear-signature)$/;
const warnedOverrides = new Set<string>();

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}[+${value.length - max} chars]`;
}

export function setWebhooksRuntime(next: WebhooksRuntime): void {
  if (next.secrets) setCachedWebhookSecrets(next.ctx.getDataDir(), next.secrets);
  runtime = next;
}

export function clearWebhooksRuntime(): void {
  runtime = null;
}

function getRuntime(): WebhooksRuntime | null {
  return runtime;
}

function getRequestHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries(headers.entries());
}

async function getRequestPayload(request: Request): Promise<string> {
  if (request.method === "GET") {
    const url = new URL(request.url);
    return url.searchParams.toString();
  }
  return request.text();
}

function getContentLength(headers: Headers): number | null {
  const raw = headers.get("content-length");
  if (!raw) return null;
  const length = Number(raw);
  return Number.isInteger(length) && length >= 0 ? length : null;
}

function payloadByteLength(payload: string): number {
  return Buffer.byteLength(payload, "utf8");
}

function getWebhookVerificationField(params: {
  webhookConfig: WebhookConfig;
  headers: Record<string, string>;
  payload: string;
}): { value: unknown } | undefined {
  const verification = params.webhookConfig.verification;
  if (!verification) return undefined;

  if (verification.location === "header") {
    const fieldName = verification.fieldName.toLowerCase();
    return Object.hasOwn(params.headers, fieldName) ? { value: params.headers[fieldName] } : undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(params.payload);
  } catch {
    return undefined;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || !Object.hasOwn(parsed, verification.fieldName)) {
    return undefined;
  }
  return { value: (parsed as Record<string, unknown>)[verification.fieldName] };
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Payload Too Large");
  }
}

async function readRequestPayloadWithLimit(
  request: Request,
  maxPayloadSize: number
): Promise<string> {
  if (request.method === "GET") return getRequestPayload(request);
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxPayloadSize) {
        await reader.cancel();
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks).toString("utf8");
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function getTraceContext(params: {
  agent: AgentConfig;
  webhookName: string;
  originUrl: string;
  headers: Record<string, string>;
  payload: string;
  langfuseTracing: boolean;
  timestamp: string;
}) {
  return {
    enabled: params.langfuseTracing,
    name: `mage:webhook:${params.agent.id}`,
    surface: "webhook",
    metadata: {
      webhookName: params.webhookName,
      agentId: params.agent.id,
      sourceUrl: params.originUrl,
      timestamp: params.timestamp,
      requestHeaders: params.headers,
      requestPayload: params.payload,
    },
  };
}

type GateParams = Pick<Parameters<typeof runWebhookAgent>[0],
  "ctx" | "agent" | "webhookName" | "prompt" | "originUrl" | "headers" | "payload" | "requestId">;

const logSkipped = ({ ctx, agent, webhookName }: GateParams) => ctx.logger.info(`[webhooks] ${agent.id}/${webhookName} gate: skipped`);

/** Runs the filter script of a webhook. A script that fails gives nothing, and the call then wakes the agent. */
async function runGate(params: GateParams, options: WebhookPrompt["options"]) {
  const script = options.script!;
  const workspaceDir = params.ctx.resolveWorkspaceDir(params.agent);
  try {
    await resolveScriptPath(workspaceDir, script, getScriptMounts(params.agent));
  } catch (err) {
    if (err instanceof ScriptPathError)
      throw new WebhookPromptError(params.prompt, err);
    // A missing file is a gate failure; runScript supplies its spawn reason.
  }
  try {
    const input = {
      workspaceDir,
      script,
      timeoutMs: options.scriptTimeoutMs ?? 30_000,
      owner: WEBHOOK_SCRIPT_OWNER,
      stdin: params.payload,
      env: {
        WEBHOOK_AGENT_ID: params.agent.id,
        WEBHOOK_NAME: params.webhookName,
        WEBHOOK_REQUEST_ID: params.requestId,
        WEBHOOK_ORIGIN_URL: params.originUrl,
        WEBHOOK_HEADERS: JSON.stringify(params.headers),
      },
    };
    if (!params.ctx.runAgentScript && params.agent.sandbox?.enabled) {
      throw new ScriptExecutionError("Sandbox script runner is unavailable", "spawn", "");
    }
    const result = params.ctx.runAgentScript
      ? await params.ctx.runAgentScript({ ...input, agentId: params.agent.id })
      : await runScript(input);
    return parseWakeAgent(result.finalStdoutLine);
  } catch (err) {
    const pathError = err instanceof ScriptExecutionError ? err.cause : err;
    if (pathError instanceof ScriptPathError) throw new WebhookPromptError(params.prompt, pathError);
    const reason =
      err instanceof ScriptExecutionError ? err.reason : "spawn";
    params.ctx.logger.error(
      `[webhooks] ${params.agent.id}/${params.webhookName} gate: ${reason}`,
      errorMessage(err).split("\n")[0],
      {
        reason,
        stderrTail:
          err instanceof ScriptExecutionError ? err.stderrTail : "",
      }
    );
    return undefined;
  }
}

/** What a model gets of the headers of a call. */
const modelHeaders = (headers: Record<string, string>) =>
  clip(JSON.stringify(Object.fromEntries(Object.entries(headers).filter(([name]) => !PRIVATE_HEADER.test(name)))), DURABLE_HEADERS_CHARS);

/**
 * Gives a call to the extension that owns the webhook, and waits until its message is stored. No agent run starts,
 * also when this fails.
 */
async function handOff(
  params: GateParams & { handoff: Handoff; key: string; ownerUserId?: string },
): Promise<"done" | "duplicate" | "skipped" | "failed"> {
  const name = `${params.agent.id}/${params.webhookName}`;
  try {
    const target = await params.ctx.getHandoff!(params.handoff.to);
    const source: HandoffSource = {
      kind: "webhook", agentId: params.agent.id, id: params.webhookName, ref: params.handoff.ref,
      ...(params.ownerUserId && { ownerUserId: params.ownerUserId }),
    };
    if (!await target.accepts(source)) return "skipped";
    // No variables in the instruction: the call goes below it.
    const { prompt, options } = await resolveWebhookPrompt(params.prompt, params.ctx.resolveWorkspaceDir(params.agent));
    const gate = options.script ? await runGate(params, options) : undefined;
    if (gate && !gate.wake) {
      logSkipped(params);
      return "skipped";
    }
    const { duplicate } = await target.deliver({
      ...source,
      key: params.key,
      instruction: prompt,
      call: { headers: modelHeaders(params.headers), body: clip(params.payload, DURABLE_PAYLOAD_CHARS) },
      ...(gate?.context !== undefined && { scriptResult: clip(gate.context, DURABLE_GATE_CONTEXT_CHARS) }),
    });
    return duplicate ? "duplicate" : "done";
  } catch (err) {
    params.ctx.logger.error(`[webhooks] ${name} handoff failed: ${errorMessage(err).replace(/\s+/g, " ")}`, err);
    return "failed";
  }
}

async function runWebhookAgent(params: {
  ctx: ExtensionContext;
  agent: AgentConfig;
  webhookName: string;
  prompt: string;
  originUrl: string;
  headers: Record<string, string>;
  payload: string;
  requestId: string;
  deliveryId?: string;
  langfuseTracing: boolean;
  timestamp: string;
  ownerUserId?: string;
  durableScope: BackgroundInputScope;
  settle: (outcome: NonNullable<WebhookLastCall["outcome"]>, reason?: WebhookLastCall["reason"]) => void;
  /** Saves the Durable run key on the call's record as soon as its run is admitted. */
  setRun: (run: string) => void;
}): Promise<void> {
  let sessionKey = `webhook:${params.agent.id}:${params.webhookName}:${params.requestId}`;
  const sessionOwner: [string?] = params.ownerUserId ? [params.ownerUserId] : [];
  const trace = getTraceContext(params);
  let message: string | undefined;

  try {
    const workspaceDir = params.ctx.resolveWorkspaceDir(params.agent);
    const { prompt, options } = await resolveWebhookPrompt(
      params.prompt,
      workspaceDir
    );
    let gateContext: string | undefined;
    if (options.script) {
      const gate = await runGate(params, options);
      if (gate) {
        sessionKey = `webhook:${params.agent.id}:${params.webhookName}:${gate.sessionScope ?? params.requestId}`;
        if (gate.abort) {
          if (params.ctx.abortRun) {
            try {
              const stopped = await params.ctx.abortRun(params.agent.id, sessionKey, ...sessionOwner);
              params.ctx.logger.info(
                `[webhooks] ${params.agent.id}/${params.webhookName} gate: abort`,
                {
                  agentId: params.agent.id,
                  webhookName: params.webhookName,
                  sessionScope: gate.sessionScope,
                  stopped,
                }
              );
            } catch (err) {
              params.ctx.logger.error(
                `[webhooks] ${params.agent.id}/${params.webhookName} gate: abort failed`,
                errorMessage(err).split("\n")[0]
              );
            }
          } else {
            params.ctx.logger.warn(
              `[webhooks] ${params.agent.id}/${params.webhookName} gate: abortRun unavailable`
            );
          }
        }
        if (!gate.wake) {
          logSkipped(params);
          params.settle("skipped");
          return;
        }
        gateContext = gate.context;
      }
    }
    if (params.ctx.submitWebhookInput) {
      try {
        const { origin, pathname } = new URL(params.originUrl);
        const context = gateContext === undefined ? undefined : clip(gateContext, DURABLE_GATE_CONTEXT_CHARS);
        let text = interpolateWebhookPrompt(prompt, {
          originUrl: origin + pathname.slice(0, pathname.lastIndexOf("/")),
          headers: modelHeaders(params.headers),
          payload: clip(params.payload, DURABLE_PAYLOAD_CHARS),
          gateContext: context,
        });
        if (context !== undefined && !prompt.includes("$WEBHOOK_GATE_CONTEXT")) text += `\n\nGate context:\n${context}`;
        const result = await params.ctx.submitWebhookInput({
          agentId: params.agent.id, ...params.durableScope, name: params.webhookName,
          requestId: params.requestId, deliveryId: params.deliveryId, text,
        });
        if (result.status === "admitted") {
          if ((options.model || options.reasoning) && !warnedOverrides.has(params.agent.id)) {
            warnedOverrides.add(params.agent.id);
            params.ctx.logger.warn("[webhooks] model and reasoning overrides are ignored for Durable runs", { agentId: params.agent.id });
          }
          if (result.duplicate) params.settle("skipped", "duplicate");
          else {
            if (result.run) params.setRun(result.run);
            if (result.settled) params.settle(await result.settled);
          }
          return;
        }
      } catch (err) {
        params.settle("failed");
        params.ctx.logger.error(`[webhooks] ${params.agent.id}/${params.webhookName} Durable admission failed`, err);
        return;
      }
    }

    message = interpolateWebhookPrompt(prompt, {
      originUrl: params.originUrl,
      headers: Object.fromEntries(Object.entries(params.headers).filter(([name]) => name !== "linear-signature")),
      payload: params.payload,
      gateContext,
    });
    if (
      gateContext !== undefined &&
      !prompt.includes("$WEBHOOK_GATE_CONTEXT")
    ) {
      message += `\n\nGate context:\n${gateContext}`;
    }

    const result = await params.ctx.runAgent({
      agentId: params.agent.id,
      message,
      sessionKey,
      source: "webhook",
      trace,
      ...(params.ownerUserId ? { userId: params.ownerUserId } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.reasoning ? { thinkLevel: options.reasoning } : {}),
    });
    params.settle(result.meta.aborted ? "stopped" : "done");
  } catch (err) {
    params.settle("failed");
    const messageText = errorMessage(err);
    params.ctx.logger.error(
      `[webhooks] ${params.agent.id}/${params.webhookName} failed${err instanceof WebhookPromptError ? `: ${messageText.replace(/\s+/g, " ")}` : ""}`,
      err
    );
    if (!params.langfuseTracing) return;

    let sessionId = sessionKey;
    try {
      sessionId =
        (await params.ctx.getSessionEntry(params.agent.id, sessionKey, ...sessionOwner))
          ?.sessionId ?? sessionKey;
    } catch {
      sessionId = sessionKey;
    }

    if (message) {
      params.ctx.emit("agent.history", {
        type: "user",
        text: message,
        timestamp: Date.now(),
        agentId: params.agent.id,
        sessionId,
        sessionKey,
        source: "webhook",
        trace,
      });
    }

    params.ctx.emit("agent.stream", {
      type: "text",
      data: "",
      agentId: params.agent.id,
      sessionId,
      sessionKey,
      source: "webhook",
      trace,
    });
    params.ctx.emit("agent.stream", {
      type: "error",
      message: messageText,
      agentId: params.agent.id,
      sessionId,
      sessionKey,
      source: "webhook",
      trace,
    });
  }
}

export function registerWebhookRoutes(app: Hono): void {
  app.on(["GET", "POST"], "/hooks/:agentId/:name", (c) => {
    return c.json({ error: "Unauthorized" }, 401);
  });

  app.on(["GET", "POST"], "/hooks/:agentId/:name/:secret", async (c) => {
    const current = getRuntime();
    if (!current) {
      return c.json({ error: "Webhooks extension not started" }, 503);
    }

    const timestamp = new Date().toISOString();
    const agentId = c.req.param("agentId");
    const webhookName = c.req.param("name");
    const providedSecret = c.req.param("secret");
    const agent = current.ctx.getAgent(agentId);
    // Own entries only, so a name like `constructor` cannot reach secret validation.
    const webhookConfig = agent?.webhooks && Object.hasOwn(agent.webhooks, webhookName)
      ? agent.webhooks[webhookName]
      : undefined;

    if (
      !agent ||
      !webhookConfig ||
      webhookConfig.enabled === false ||
      !current.ctx.isAgentActive(agentId)
    ) {
      return c.json({ error: "Webhook not found" }, 404);
    }

    const dataDir = current.ctx.getDataDir();
    const key = webhookSecretKey(agentId, webhookName);
    const expectedSecret = getCachedWebhookSecrets(dataDir)[key];
    if (!expectedSecret || providedSecret !== expectedSecret) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    const calls = getWebhookCallStore(dataDir);
    const record = (call: Omit<WebhookLastCall, "at"> & { id?: string }) => {
      if (!calls || calls !== getWebhookCallStore(dataDir)) return;
      // The upload can outlast the webhook that admitted it.
      try {
        if (getCachedWebhookSecrets(dataDir)[key] !== expectedSecret) return;
      } catch {
        return;
      }
      calls.recordCall(agentId, webhookName, { id: crypto.randomUUID(), at: timestamp, ...call });
    };
    // A run can outlast the gateway's store, so later writes only go to the store that recorded the call.
    const liveCalls = () => (calls && calls === getWebhookCallStore(dataDir) ? calls : undefined);
    const refuse = (reason: NonNullable<WebhookLastCall["reason"]>) => record({ outcome: "refused", reason });
    const headers = getRequestHeaders(c.req.raw.headers);
    const rejectOversize = () => {
      const verification = webhookConfig.verification;
      if (verification?.location !== "header" || !Object.hasOwn(headers, verification.fieldName.toLowerCase())) {
        refuse("too_large");
      }
      return c.json({ error: "Payload Too Large" }, 413);
    };
    const maxPayloadSize = webhookConfig.maxPayloadSize;
    const contentLength = getContentLength(c.req.raw.headers);
    if (contentLength !== null && contentLength > maxPayloadSize) {
      return rejectOversize();
    }

    let payload: string;
    try {
      payload = await readRequestPayloadWithLimit(c.req.raw, maxPayloadSize);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        return rejectOversize();
      }
      throw err;
    }
    if (payloadByteLength(payload) > maxPayloadSize) {
      return rejectOversize();
    }
    const verification = getWebhookVerificationField({ webhookConfig, headers, payload });
    if (verification) {
      const value = JSON.stringify(verification.value).replaceAll(expectedSecret, "[redacted]");
      current.ctx.logger.info(`[webhooks] ${agentId}/${webhookName} verification request: ${value}`);
      return c.json({ ok: true, verification: true });
    }

    const requestId = crypto.randomUUID();
    if (
      webhookConfig.signingSecret !== undefined &&
      !verifyWebhookSignature({
        webhookName,
        headers: c.req.raw.headers,
        payload,
        signingSecret: webhookConfig.signingSecret,
      })
    ) {
      refuse("bad_signature");
      return c.json({ error: "Unauthorized" }, 401);
    }

    if (webhookConfig.credentialMode === "owner" && !webhookConfig.ownerUserId) {
      refuse("owner_missing");
      const error = "Webhook owner is missing; assign an owner before running it";
      current.ctx.logger.error(`[webhooks] ${agentId}/${webhookName}: ${error}`);
      return c.json({ error }, 409);
    }
    if (
      webhookConfig.credentialMode === "owner" &&
      current.ctx.getConfig().extensions?.multiUser?.enabled !== true
    ) {
      refuse("owner_needs_multi_user");
      const error = "Owner credentials require multi-user mode";
      current.ctx.logger.error(`[webhooks] ${agentId}/${webhookName}: ${error}`);
      return c.json({ error }, 409);
    }

    const deliveryId = ["x-github-delivery", "webhook-id", "idempotency-key", "linear-delivery"].map((name) => headers[name]).find(Boolean);
    const ownerUserId = webhookConfig.credentialMode === "owner" ? webhookConfig.ownerUserId : undefined;
    const durableScope: BackgroundInputScope = current.ctx.getConfig().extensions?.multiUser?.enabled
      ? ownerUserId ? { owner: ownerUserId } : { team: true }
      : { owner: "local" };
    const origin = new URL(c.req.url);
    origin.pathname = origin.pathname.replace(/[^/]+$/, "[redacted]");
    const originUrl = origin.href;
    record({ id: requestId, outcome: "running" });

    if (webhookConfig.handoff) {
      // The sender gets 200 only after the message is stored, so it sends a lost call again.
      const outcome = await handOff({
        ctx: current.ctx, agent, webhookName, prompt: webhookConfig.prompt, originUrl, headers, payload, requestId,
        handoff: webhookConfig.handoff, key: deliveryId ?? requestId, ownerUserId,
      });
      liveCalls()?.settleCall(agentId, webhookName, requestId,
        outcome === "duplicate" ? "skipped" : outcome, outcome === "duplicate" ? "duplicate" : undefined);
      return outcome === "failed" ? c.json({ error: "Webhook could not be handled" }, 503) : c.json({ ok: true, requestId });
    }

    void runWebhookAgent({
      ctx: current.ctx,
      agent,
      webhookName,
      prompt: webhookConfig.prompt,
      originUrl,
      headers,
      payload,
      requestId,
      deliveryId,
      langfuseTracing: webhookConfig.langfuseTracing,
      timestamp,
      ownerUserId,
      durableScope,
      settle: (outcome, reason) => liveCalls()?.settleCall(agentId, webhookName, requestId, outcome, reason),
      setRun: (run) => liveCalls()?.setCallRun(agentId, webhookName, requestId, run),
    });

    return c.json({ ok: true, requestId });
  });
}
