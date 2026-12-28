export const THIS_COMPUTER_GATEWAY = "_local";
export const DEFAULT_MAIN_KEY = "main";
export const DURABLE_MAIN_SESSION_ID = "durable-main";

/** True for a host name that only this computer resolves to itself. The name has no port. */
export function isLoopbackName(name: string): boolean {
  const value = name.toLowerCase().replace(/^\[|\]$/g, "");
  return value === "localhost" || value.endsWith(".localhost") || value === "::1" || /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(value);
}

export function targetsDurableMain(enabled: boolean, sessionId: unknown): boolean {
  return enabled && (sessionId === undefined || sessionId === DURABLE_MAIN_SESSION_ID);
}

/** True for the session ids of Durable chats: the Main and private threads. The old client lists them read-only after a rollback. */
export function isDurableChatId(sessionId: unknown): sessionId is string {
  return typeof sessionId === "string" && (sessionId === DURABLE_MAIN_SESSION_ID || sessionId.startsWith("thread:"));
}

export function isPiSdk(id?: string): id is "pi" | undefined {
  return id === undefined || id === "pi";
}

export type QueueMode = "steer" | "queue" | "interrupt";
export type AgentQueueConfig = { queueMode?: QueueMode };

export function resolveQueueMode(agent: AgentQueueConfig, options: { durable: false }): Exclude<QueueMode, "steer">;
export function resolveQueueMode(agent: AgentQueueConfig, options: { durable: boolean }): QueueMode;
export function resolveQueueMode({ queueMode }: AgentQueueConfig, { durable }: { durable: boolean }): QueueMode {
  if (durable) return queueMode ?? "steer";
  return queueMode === "interrupt" ? "interrupt" : "queue";
}

export type ExtensionFrameView = {
  url: string;
  title: string;
  key: string;
};

export function parseExtensionFrameView(value: unknown): ExtensionFrameView | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { url, title, key } = value as Record<string, unknown>;
  if (typeof url !== "string" || url.length > 2048) return undefined;
  if (typeof title !== "string" || title.length < 1 || title.length > 200) return undefined;
  if (typeof key !== "string" || key.length < 1 || key.length > 200) return undefined;
  return { url, title, key };
}

/** Extension frames may navigate only within that extension's host-owned pages. */
export function isExtensionPageUrl(value: string, extensionId: string): boolean {
  const prefix = `/x/${encodeURIComponent(extensionId)}`;
  if ((!value.startsWith(`${prefix}/`) && value !== prefix) || /\\|%2f|%5c/i.test(value)) return false;
  try {
    const url = new URL(value, "https://extension.invalid");
    return url.origin === "https://extension.invalid" && (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
  } catch {
    return false;
  }
}
