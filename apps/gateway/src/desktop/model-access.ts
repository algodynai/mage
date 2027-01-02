import path from "node:path";
import { platformName } from "@mage/shared/branding";
import { freeModel, modelReadiness, paidModels, pickerModel } from "./model-picker.js";
import { Hono } from "hono";
import { z } from "zod";
import { ModelSourceSchema, type ModelSource } from "@mage/shared";
import { isAnthropicOAuthToken } from "./literal-key.js";
import { API_KEY_LOGIN_REQUIRES_MORE_INPUT, apiKeyProviders, checkLiteralModelKey, completeModelOnce, createModelAuth, credentialedModels, isLiteralKey, isSafeModelAccessError, readModelConfig, type KeyCheck } from "./model-auth.js";
import { getAuditActor, recordSettingsChange } from "../audit/store.js";
import { getLoadedConfig, loadConfig } from "../config/index.js";
import { CatalogOperationError, installFromCatalog } from "../extensions/release-catalog.js";
import { ExtensionOperationBusyError, getExtensionRuntime } from "../extensions/registry.js";
import { cliRuntimeById, createHiddenRuntimes, readCliRuntimeStatuses } from "./cli-runtimes.js";
import type { LoadedAgentRuntime } from "../extensions/runtime.js";
import { loadedExtensionIcon } from "../extensions/runtime-status.js";
import { logWarn } from "../logging.js";
import { refreshProviderQuota } from "../model-quota/runtime.js";
import { checkOAuthLogin, type resolveOAuthToken } from "../sdk/container/oauth-tokens.js";
import { createOAuthAttempts, isOAuthProvider, OAUTH_HOSTS, type openDesktopBrowser, type Superadmin } from "./oauth-attempts.js";

export const CLAUDE_WARNING = "Anthropic terms do not allow a Claude subscription in third-party apps. Anthropic can limit or close your account. Use an API key to stay inside the terms.";
const confirm = { replace: z.boolean().optional() };
const startSchema = z.object({ ...confirm, warningAccepted: z.boolean().optional() }).strict();
const keySchema = z.object({ ...confirm, provider: z.string(), key: z.string().max(8192), checkOnly: z.boolean().optional() }).strict();
const cliRuntimeSchema = z.object({ enabled: z.boolean() }).strict();
const codeSchema = z.object({ code: z.string().min(1).max(8192) }).strict();
// The page read stops at 8 seconds, and one refresh can take 15.
const STATUS_LIMIT_MS = 5_000;
const OTHER_SIGNING_IN = { error: "provider_busy", message: "Another superadmin is signing in to this provider. Try again in a few minutes." };
const modelSchema = z.object({ provider: z.string(), model: z.string(), source: ModelSourceSchema.optional() }).strict();

const deviceTabs = new Map<string, ModelSource>([
  ["claude-code", "claude-code"],
  ["codex", "codex"],
  ["opencode", "opencode"],
  ["pi-cli", "pi"],
]);

type PickerRow = {
  provider: string;
  model: string;
  name: string;
  source: ModelSource;
  credentialType: "oauth" | "api_key";
  ready: boolean;
  free: boolean;
  native?: true;
  runtime?: string;
  /** For a CLI without a dedicated Device tab: the name of its own tab. */
  runtimeName?: string;
};

// Listing a CLI runtime's models starts that CLI (Codex app-server, OpenCode ACP,
// `pi --list-models`), which takes up to seconds, and every model picker and setup
// screen asks for the list. Keep each runtime's answer for a minute after it arrives,
// and share a read in flight however long it takes. The extension runtime publishes a
// new runtime map on every reconcile (install, update, removal, binary path change),
// so a new map drops the whole cache.
const DEVICE_MODEL_TTL_MS = 60_000;
type DeviceModelEntry = { rows: Promise<PickerRow[]>; settledAt?: number };
let deviceModelCache: { runtimes: ReadonlyMap<string, LoadedAgentRuntime>; entries: Map<string, DeviceModelEntry> } | undefined;

async function readDeviceRuntimeModels({ runtime }: LoadedAgentRuntime, source: ModelSource): Promise<PickerRow[]> {
  try {
    const models = runtime.listModels ? await runtime.listModels() : [{ id: "default" }];
    if (models.length === 0) {
      logWarn("Device runtime returned no models", { runtime: runtime.id });
      return [];
    }
    const tab = source === "cli" ? { runtimeName: runtime.displayName } : {};
    return models.map((model) => ({
      provider: runtime.id, model: model.id, name: model.label ?? model.id, source, runtime: runtime.id,
      ready: false, free: false, credentialType: "oauth" as const, ...tab,
    }));
  } catch {
    logWarn("Could not list Device runtime models", { runtime: runtime.id });
    return [];
  }
}

/**
 * `fresh` names runtimes to read again now, skipping the cache and any read in flight.
 * Agent writes pass the runtime they save, so a CLI account switch within the TTL
 * cannot accept a model the account lost or reject one it gained.
 */
async function listDeviceRuntimeModels(hidden: ReadonlySet<string>, fresh: ReadonlySet<string> = new Set(), singleUserOnly = false): Promise<PickerRow[]> {
  const extensions = getExtensionRuntime();
  const multiUser = extensions.isMultiUserEnabled();
  const runtimes = extensions.getAgentRuntimes();
  if (deviceModelCache?.runtimes !== runtimes) deviceModelCache = { runtimes, entries: new Map() };
  const { entries } = deviceModelCache;
  const groups = await Promise.all(Array.from(runtimes.values(), (loaded) => {
    const { runtime } = loaded;
    if (hidden.has(runtime.id)) return [];
    const source = deviceTabs.get(runtime.id) ?? "cli";
    if ((source === "cli" && !runtime.listModels) || (multiUser && runtime.singleUserOnly && !singleUserOnly)) return [];
    const cached = entries.get(runtime.id);
    if (cached && !fresh.has(runtime.id) && (cached.settledAt === undefined || Date.now() - cached.settledAt < DEVICE_MODEL_TTL_MS)) {
      return cached.rows;
    }
    const entry: DeviceModelEntry = { rows: readDeviceRuntimeModels(loaded, source) };
    entries.set(runtime.id, entry);
    void entry.rows.then((rows) => {
      if (entries.get(runtime.id) !== entry) return;
      // An empty answer is a failure or a CLI that is not ready yet: ask again next time.
      if (rows.length) entry.settledAt = Date.now();
      else entries.delete(runtime.id);
    });
    return entry.rows;
  }));
  return groups.flat();
}

/** A masked hint for a saved API key. `key` is the raw saved value: this never resolves it. */
function keyHint(key: string | undefined) {
  // Typed as boolean: the type guard would otherwise narrow every other key to `never`.
  const subscription: boolean = isAnthropicOAuthToken(key);
  if (subscription || !isLiteralKey(key) || key.length < 12) return undefined;
  return key.length < 20 ? `…${key.slice(-2)}` : `${key.slice(0, 4)}…${key.slice(-4)}`;
}

type ModelAccessDeps = {
  createAuth?: typeof createModelAuth;
  checkKey?: typeof checkLiteralModelKey;
  open?: typeof openDesktopBrowser;
  resolveToken?: typeof resolveOAuthToken;
  refreshQuota?: typeof refreshProviderQuota;
};

/**
 * The model list as the API sends it. A CLI with its own Device tab draws its
 * extension's icon; the icon is sent once per runtime in `runtimeIcons`, not on
 * every model row, because a CLI can list many models.
 */
export function modelListResponse(models: PickerRow[]) {
  const runtimes = getExtensionRuntime().getAgentRuntimes();
  const runtimeIcons: Record<string, string> = {};
  for (const id of new Set(models.flatMap((row) => row.runtimeName && row.runtime ? [row.runtime] : []))) {
    const extensionId = runtimes.get(id)?.extensionId;
    const icon = extensionId ? loadedExtensionIcon(extensionId) : undefined;
    if (icon) runtimeIcons[id] = icon;
  }
  return Object.keys(runtimeIcons).length ? { models, runtimeIcons } : { models };
}

/** `superadmin` is set by the access guard of a multi-user gateway, and never on a single-user one. */
export type ModelAccessEnv = { Variables: { superadmin?: Superadmin } };

export function createModelAccess(home: string, deps: ModelAccessDeps = {}) {
  const routes = new Hono<ModelAccessEnv>();
  const makeAuth = deps.createAuth ?? createModelAuth;
  const hidden = createHiddenRuntimes(home);
  const checkKey = deps.checkKey ?? checkLiteralModelKey;
  const getAuth = (choice?: z.infer<typeof modelSchema>) => makeAuth({
    home, primaryProvider: choice?.provider, primarySource: choice?.source, primaryModel: choice?.model,
  });
  /** Only a multi-user gateway has a superadmin to name. Records no value, only that it changed. */
  const audit = (superadmin: Superadmin | undefined, action: "sign_in" | "sign_out" | "key_save" | "key_remove", provider: string) => {
    if (!superadmin) return;
    recordSettingsChange({
      ...superadmin, action: `model_access.${action}`, targetType: "provider", targetId: provider,
      changes: [{ field: action.startsWith("sign") ? "oauth" : "api_key", secret: action === "sign_out" || action === "key_remove" ? "removed" : "set" }],
    });
  };
  const attempts = createOAuthAttempts(async (provider, interaction, owner) => {
    await (await getAuth()).runtime.login(provider, "oauth", interaction);
    // Pi resolves only for a saved login, which is then in use also after a late cancel.
    audit(owner, "sign_in", provider);
    modelReadiness.clear("owned", provider);
    // The usage alert leaves at the next read instead of at the next poll. Nothing waits for it.
    if (!interaction.signal?.aborted) void Promise.resolve().then(() => (deps.refreshQuota ?? refreshProviderQuota)(provider)).catch(() => {});
  }, deps.open);
  const locks = new Set<string>();
  /** One time limit for all the checks. A refresh that is still running goes on and saves its token. */
  const withStatus = async <T extends { providerId: string; type: string }>(owned: T[]) => {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<"ok">((resolve) => { timer = setTimeout(resolve, STATUS_LIMIT_MS, "ok"); });
    try {
      return await Promise.all(owned.map(async (entry) => entry.type === "oauth"
        ? { ...entry, status: await Promise.race([checkOAuthLogin(entry.providerId, path.join(home, "auth.json"), deps.resolveToken), limit]) }
        : entry));
    } finally {
      clearTimeout(timer);
    }
  };
  routes.onError((_error, c) => c.json({ error: "model_access_failed", message: "The model access request failed." }, 500));
  routes.get("/", async (c) => {
    // Read the open attempts before the logins: one that ends meanwhile is then polled, and the logins are read again.
    const open = attempts.openAttempts(c.get("superadmin"));
    const { runtime } = await getAuth();
    const { readStoredCredential } = await import("@earendil-works/pi-coding-agent");
    const owned = (await runtime.listCredentials()).flatMap((entry) => {
      const provider = runtime.getProvider(entry.providerId);
      if (!provider) return [];
      const saved = readStoredCredential(entry.providerId, path.join(home, "auth.json"));
      const hint = entry.type === "api_key" && saved?.type === "api_key" ? keyHint(saved.key) : undefined;
      return [{ ...entry, name: provider.name, ...(hint && { keyHint: hint }) }];
    });
    // The CLI runtimes of a multi-user gateway are in Server CLIs, which has its own access rule.
    const [checked, cliRuntimes] = await Promise.all([withStatus(owned), c.get("superadmin") ? [] : hidden.ids().then(readCliRuntimeStatuses)]);
    return c.json({ cliRuntimes, owned: checked, oauthProviders: Object.keys(OAUTH_HOSTS), apiKeyProviders: apiKeyProviders(runtime),
      // The login checks take seconds. A sign-in that got its code or ended meanwhile gives its link no more.
      attempts: open.map((row) => {
        const now = attempts.status(row.handle, c.get("superadmin"));
        return { ...row, authUrl: now?.authUrl, userCode: now?.userCode };
      }) });
  });
  routes.post("/oauth/:provider", async (c) => {
    const provider = c.req.param("provider");
    if (!isOAuthProvider(provider)) return c.json({ error: "unknown_provider" }, 404);
    const body = startSchema.safeParse(c.req.raw.body && !c.req.raw.bodyUsed ? await c.req.json().catch(() => undefined) : {});
    if (!body.success) return c.json({ error: "invalid_request" }, 400);
    const superadmin = c.get("superadmin");
    const open = attempts.resume(provider, superadmin);
    if (open) return c.json({ ...open, resumed: true }, 200);
    if (attempts.heldByOther(provider, superadmin)) return c.json(OTHER_SIGNING_IN, 409);
    if (provider === "anthropic" && body.data.warningAccepted !== true) return c.json({ error: "warning_required", message: CLAUDE_WARNING }, 409);
    if (locks.has(provider) || attempts.busy(provider)) return c.json({ error: "provider_busy" }, 409);
    locks.add(provider);
    try {
      const owned = await (await getAuth()).runtime.listCredentials();
      if (!body.data.replace && owned.some((entry) => entry.providerId === provider)) return c.json({ error: "replacement_required", provider }, 409);
      return c.json(attempts.start(provider, superadmin), 202);
    } finally {
      locks.delete(provider);
    }
  });
  routes.get("/oauth/attempts/:handle", (c) => {
    const attempt = attempts.status(c.req.param("handle"), c.get("superadmin"));
    return attempt ? c.json(attempt) : c.json({ error: "attempt_not_found" }, 404);
  });
  routes.post("/oauth/attempts/:handle/answer", async (c) => {
    const body = codeSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "invalid_request" }, 400);
    const superadmin = c.get("superadmin");
    // Another superadmin learns nothing about the attempt, not even that it waits for a code.
    if (superadmin && !attempts.status(c.req.param("handle"), superadmin)) return c.json({ error: "attempt_not_found" }, 404);
    const attempt = attempts.answer(c.req.param("handle"), body.data.code, superadmin);
    return attempt ? c.json(attempt) : c.json({ error: "prompt_unavailable" }, 409);
  });
  routes.post("/oauth/attempts/:handle/cancel", (c) => {
    const attempt = attempts.cancel(c.req.param("handle"), c.get("superadmin"));
    return attempt ? c.json(attempt) : c.json({ error: "attempt_not_found" }, 404);
  });
  routes.post("/api-key", async (c) => {
    const body = keySchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success || !isLiteralKey(body.data.key)) return c.json({ error: "invalid_key", message: "Enter a literal API key." }, 400);
    const { provider, key, checkOnly, replace } = body.data;
    if (isAnthropicOAuthToken(key)) {
      return c.json({ error: "subscription_credential", message: "Use Sign in with Claude for a Claude subscription, or enter an API key." }, 422);
    }
    if (API_KEY_LOGIN_REQUIRES_MORE_INPUT.has(provider)) {
      return c.json({ error: "unsupported_provider", message: "This provider needs more than an API key. Use another provider." }, 422);
    }
    if (attempts.heldByOther(provider, c.get("superadmin"))) return c.json(OTHER_SIGNING_IN, 409);
    if (locks.has(provider) || attempts.busy(provider)) return c.json({ error: "provider_busy" }, 409);
    locks.add(provider);
    try {
      const config = await readModelConfig(home);
      const { runtime } = await getAuth();
      // Five tries: the three cheapest Fireworks entries are spot routers.
      const candidates = paidModels(runtime.getModels(provider)).slice(0, 5);
      if (!candidates.length || !runtime.getProvider(provider)?.auth.apiKey?.login) return c.json({ error: "unknown_provider" }, 404);
      if (!checkOnly && !replace && (await runtime.listCredentials()).some((entry) => entry.providerId === provider)) return c.json({ error: "replacement_required", provider }, 409);
      let checked: KeyCheck = "model_failed";
      let model = candidates[0]!;
      // One limit for all the tries together.
      const signal = AbortSignal.timeout(20_000);
      for (const candidate of candidates) {
        model = candidate;
        checked = await checkKey(provider, key, model.id, home, { config }, signal);
        if (checked !== "model_failed" || signal.aborted) break;
      }
      if (checked !== "valid") return c.json({ error: "key_check_failed", message: checked === "custom_headers" ? `${platformName(getLoadedConfig()?.branding)} cannot check this key because the model config adds custom headers.` : "The API key check failed." }, 422);
      if (!checkOnly) {
        await runtime.login(provider, "api_key", {
          prompt: async (prompt) => {
            if (prompt.type !== "secret") throw new Error("The model access request failed.");
            return key;
          }, notify() {},
        });
        audit(c.get("superadmin"), "key_save", provider);
        modelReadiness.clear("owned", provider);
        modelReadiness.record("owned", provider, model.id, true);
      }
      return c.json({ provider, model: model.id, ready: true, saved: !checkOnly });
    } finally {
      locks.delete(provider);
    }
  });
  routes.post("/cli-runtimes/:id", async (c) => {
    const id = c.req.param("id");
    if (!cliRuntimeById(id)) return c.json({ error: "unknown_runtime" }, 404);
    const body = cliRuntimeSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "invalid_request" }, 400);
    const status = async () => (await readCliRuntimeStatuses(await hidden.ids())).find((entry) => entry.id === id);
    const fail = (httpStatus: 404 | 409 | 502 | 500, message: string) => c.json({ error: message, message }, httpStatus);
    if (!body.data.enabled) {
      await hidden.set(id, true);
      return c.json(await status());
    }
    if (!getExtensionRuntime().getAgentRuntimes().has(id)) {
      if (loadConfig().extensionCatalog?.enabled === false) return fail(404, "The catalog is disabled.");
      try {
        const actor = await getAuditActor(c);
        const actorUserId = actor.actorUserId ?? "local";
        const { entry, action, previousSha256 } = await installFromCatalog(loadConfig(), id, actorUserId);
        recordSettingsChange({ ...actor, actorUserId, action, targetType: "extension", targetId: entry.id,
          changes: [{ field: "sha256", before: previousSha256, after: entry.sha256 }] });
      } catch (error) {
        if (error instanceof CatalogOperationError) return fail(error.status as 404 | 409 | 502, error.message);
        if (error instanceof ExtensionOperationBusyError) return fail(409, error.message);
        return fail(409, error instanceof Error ? error.message : "The extension operation failed.");
      }
      if (!getExtensionRuntime().getAgentRuntimes().has(id)) {
        return fail(409, (loadConfig().extensions as Record<string, { enabled?: boolean } | undefined> | undefined)?.[id]?.enabled === false
          ? "The extension is installed but disabled in the gateway config."
          : "The extension was installed but its runtime did not start.");
      }
    }
    await hidden.set(id, false);
    return c.json(await status());
  });
  const modelsFor = async (runtime: Awaited<ReturnType<typeof getAuth>>["runtime"], onlyProvider?: string) =>
    (await credentialedModels(runtime, { provider: onlyProvider })).flatMap(({ provider, source, credentialType, models, native }) =>
      models.map((model) => ({
        provider, model: model.id, name: model.name, source, credentialType,
        ready: modelReadiness.isReady(source, provider, model.id), free: freeModel(model),
        ...(native && { native }),
      })));
  /** Pickers read cached CLI rows. A write passes `fresh` with the runtime ids it validates. */
  /** `singleUserOnly`: the caller may see the CLI runtimes that a multi-user gateway otherwise leaves out. The cache never holds per-user rows: this filters before it. */
  const listModels = async (options: { fresh?: Iterable<string>; singleUserOnly?: boolean } = {}): Promise<PickerRow[]> => {
    const [loginModels, runtimeModels] = await Promise.all([
      getAuth().then(({ runtime }) => modelsFor(runtime)),
      hidden.ids().then((ids) => listDeviceRuntimeModels(ids, new Set(options.fresh), options.singleUserOnly)),
    ]);
    return [...loginModels, ...runtimeModels];
  };
  routes.get("/models", async (c) => c.json(modelListResponse(await listModels())));
  routes.post("/models/check", async (c) => {
    const body = modelSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "invalid_request" }, 400);
    const { provider, model: id, source } = body.data;
    const { runtime } = await getAuth(body.data);
    const model = runtime.getModel(provider, id);
    if (!model || !pickerModel(model)) return c.json({ error: "unknown_model" }, 404);
    if (!(await modelsFor(runtime, provider)).some((row) => row.model === id && (!source || row.source === source))) return c.json({ error: "unknown_model" }, 404);
    try {
      const text = await completeModelOnce(runtime, model, "Reply with OK.", undefined, 16);
      if (text.trim()) return c.json({ provider, model: id, ready: true });
    } catch (error) {
      if (error instanceof Error && isSafeModelAccessError(error.message)) return c.json({ provider, model: id, ready: false, message: error.message }, 422);
    }
    return c.json({ provider, model: id, ready: false, message: "The model check failed." }, 422);
  });
  routes.delete("/:provider", async (c) => {
    const provider = c.req.param("provider");
    if (attempts.heldByOther(provider, c.get("superadmin"))) return c.json(OTHER_SIGNING_IN, 409);
    if (locks.has(provider) || attempts.busy(provider)) return c.json({ error: "provider_busy" }, 409);
    locks.add(provider);
    try {
      const { runtime } = await getAuth();
      if (!runtime.getProvider(provider)) return c.json({ error: "unknown_provider" }, 404);
      // The type is read before the delete: it names what the superadmin removed, or that nothing was saved.
      const { readStoredCredential } = await import("@earendil-works/pi-coding-agent");
      const saved = readStoredCredential(provider, path.join(home, "auth.json"));
      await runtime.logout(provider);
      if (saved) audit(c.get("superadmin"), saved.type === "oauth" ? "sign_out" : "key_remove", provider);
      modelReadiness.clear("owned", provider);
      return c.body(null, 204);
    } finally {
      locks.delete(provider);
    }
  });
  return { routes, getAuth, listModels };
}
