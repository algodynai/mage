// The token of a board page. It names one person and one project, and it ends after 8 hours.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Project } from "./store.js";

const TTL_MS = 8 * 60 * 60 * 1000;
const sign = (key: Buffer, payload: string) => createHmac("sha256", key).update(payload).digest("base64url");

export function boardToken(key: Buffer, { owner, id }: Project): string {
  const payload = Buffer.from(JSON.stringify([owner, id, Date.now() + TTL_MS])).toString("base64url");
  return `${payload}.${sign(key, payload)}`;
}

/** The owner that a genuine token of this project names, or nothing. */
export function boardTokenOwner(key: Buffer, token: unknown, project: string): string | undefined {
  if (typeof token !== "string") return undefined;
  const [payload = "", signature = "", extra] = token.split(".");
  const [given, expected] = [Buffer.from(signature), Buffer.from(sign(key, payload))];
  if (extra !== undefined || given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  const [owner, id, expires] = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as [string, string, number];
  return id === project && Date.now() < expires ? owner : undefined;
}
