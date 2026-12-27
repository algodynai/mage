import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { GatewayConfig } from "@mage/shared";
import type { Context } from "hono";
import { z } from "zod";
import { diffSettings } from "../audit/diff.js";
import { getAuditActor, recordSettingsChange } from "../audit/store.js";
import { CONFIG_DIR, getRawLoadedConfig, loadConfig } from "../config/index.js";
import { isEnvRef, envRefName, resolveEnvRefSync } from "../config/secrets.js";
import { writeConfig } from "./subagents-settings.js";

const DEFAULT_URL = "https://cloud.langfuse.com";
const SECRET_ENV = "LANGFUSE_SECRET_KEY";
const CHECK_TIMEOUT_MS = 10_000;

/** Each field and the variables that give it when `mage.json` does not. The SDK also reads `LANGFUSE_BASEURL`. */
const variables = {
  publicKey: ["LANGFUSE_PUBLIC_KEY"],
  secretKey: [SECRET_ENV],
  baseUrl: ["LANGFUSE_BASE_URL", "LANGFUSE_BASEURL"],
};
type Field = keyof typeof variables;
const fieldNames = Object.keys(variables) as Field[];

const value = z.string().trim().refine((text) => !text.startsWith("$env:") && !text.startsWith("$secret:")).optional();
const Body = z.strictObject({
  enabled: z.boolean().optional(),
  settings: z.strictObject({ publicKey: value, secretKey: value, baseUrl: value }).optional(),
}).refine((body) => body.enabled !== undefined || body.settings !== undefined);

const withoutEndSlashes = (url: string) => url.replace(/\/+$/, "");

/** The settings in use, and the fields that the environment sets outside `$MAGE_HOME/.env`. */
function current() {
  const loaded = loadConfig();
  const saved = getRawLoadedConfig()?.extensions?.langfuse;
  const envPath = path.join(CONFIG_DIR, ".env");
  const dotenv: Record<string, string | undefined> = fs.existsSync(envPath) ? parseEnv(fs.readFileSync(envPath, "utf8")) : {};
  const fromEnvironment = (name: string) => !!process.env[name] && dotenv[name] !== process.env[name];
  const values: Partial<Record<Field, string>> = {};
  const locked: Field[] = [];
  for (const field of fieldNames) {
    const reference = saved?.[field];
    let variable = isEnvRef(reference) ? envRefName(reference) : undefined;
    let text = isEnvRef(reference) ? resolveEnvRefSync(reference, process.env) : reference;
    if (!text) {
      variable = variables[field].find((name) => process.env[name]);
      text = variable ? process.env[variable] : undefined;
    }
    values[field] = text;
    if (variable && values[field] && fromEnvironment(variable)) locked.push(field);
  }
  // A secret key that Mage saves would lose to this variable after a restart.
  if (fromEnvironment(SECRET_ENV)) locked.push("secretKey");
  return { ...values, baseUrl: values.baseUrl || DEFAULT_URL, enabled: isOn(loaded),
    locked: fieldNames.filter((field) => locked.includes(field)) };
}

const isOn = ({ extensions }: GatewayConfig) => !!extensions?.langfuse && extensions.langfuse.enabled !== false;

export function readLangfuse() {
  const { enabled, publicKey, secretKey, baseUrl, locked } = current();
  return {
    state: enabled ? "on" : publicKey && secretKey ? "off" : "needs_setup",
    host: URL.canParse(baseUrl) && new URL(baseUrl).host || baseUrl,
    settings: { publicKey, secretKeySet: !!secretKey, baseUrl, locked },
  };
}

/** Ask Langfuse for the project of these keys. Redirects are not followed, because the trace exporter does not. */
async function checkKeys(publicKey: string, secretKey: string, baseUrl: string) {
  try {
    const response = await fetch(`${baseUrl}/api/public/projects`, {
      headers: { Authorization: `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}` },
      redirect: "manual",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (response.status === 200 && Array.isArray((await response.json() as { data?: unknown } | null)?.data)) return;
    await response.body?.cancel().catch(() => undefined);
    return response.status === 401 || response.status === 403 ? "langfuse_refused" : "langfuse_unreachable";
  } catch {
    return "langfuse_unreachable";
  }
}

export async function saveLangfuse(c: Context) {
  const parsed = Body.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
  const { enabled, settings } = parsed.data;
  try {
    const actor = await getAuditActor(c);
    const before = current();
    const changes: Partial<Record<Field, string>> = {};
    for (const field of fieldNames) {
      let next = settings?.[field];
      let previous = before[field];
      if (field === "baseUrl") {
        next &&= withoutEndSlashes(next);
        previous &&= withoutEndSlashes(previous);
      }
      // A public key or server equal to the one in use is not a change. Each secret key is one.
      if (next && (field === "secretKey" || next !== previous)) changes[field] = next;
    }
    const field = fieldNames.find((name) => changes[name] && before.locked.includes(name));
    if (field) return c.json({ error: "locked", field }, 400);

    const { publicKey, secretKey, baseUrl } = { ...before, ...changes };
    if (enabled && !(publicKey && secretKey)) return c.json({ error: "needs_setup" }, 400);
    if ((settings || enabled) && publicKey && secretKey) {
      const error = await checkKeys(publicKey, secretKey, withoutEndSlashes(baseUrl));
      if (error) return c.json({ error }, 400);
    }

    await writeConfig((config) => {
      const { secretKey: newSecret, ...plain } = changes;
      const saved = config.extensions?.langfuse;
      config.extensions = { ...config.extensions, langfuse: {
        ...saved, ...plain, ...(newSecret ? { secretKey: `$env:${SECRET_ENV}` } : {}),
        // A key without `enabled` means on, so it is always written.
        enabled: enabled ?? isOn(loadConfig()),
      } };
      return newSecret ? { [SECRET_ENV]: newSecret } : undefined;
    });

    const audited = ({ enabled, publicKey, secretKey, baseUrl }: ReturnType<typeof current>) => ({ enabled, publicKey, secretKey, baseUrl });
    const audit = diffSettings(audited(before), audited(current()), ["secretKey"]);
    if (audit.length) {
      recordSettingsChange({ ...actor, actorUserId: actor.actorUserId ?? "local", action: "features.update",
        targetType: "feature", targetId: "langfuse", changes: audit });
    }
    return c.json(readLangfuse());
  } catch (error) {
    return c.json({ error: "apply_failed", message: error instanceof Error ? error.message : String(error) }, 500);
  }
}
