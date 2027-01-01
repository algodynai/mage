import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { GatewayConfig } from "@mage/shared";
import { z } from "zod";
import { CONFIG_DIR, loadConfig } from "../config/index.js";

export type ContextDetailsLevel = "off" | "superadmin" | "admin" | "anyone";

export const contextDetailsBody = z.object({ level: z.enum(["off", "superadmin", "admin", "anyone"]) }).strict();

const file = () => path.join(CONFIG_DIR, "context-details.json");

function readSaved(): ContextDetailsLevel | undefined {
  try {
    return contextDetailsBody.parse(JSON.parse(fs.readFileSync(file(), "utf8"))).level;
  } catch {
    return undefined;
  }
}

/** Config wins and locks; else the saved file (read on every call, so a save applies at once); else superadmin. */
export function readContextDetailsMode(config: GatewayConfig = loadConfig()): { mode: ContextDetailsLevel; source: "default" | "ui" | "config"; locked: boolean } {
  const fromConfig = config.contextDetails?.multiUser;
  if (fromConfig !== undefined) return { mode: fromConfig === false ? "off" : fromConfig, source: "config", locked: true };
  const saved = readSaved();
  return saved ? { mode: saved, source: "ui", locked: false } : { mode: "superadmin", source: "default", locked: false };
}

export function writeContextDetailsMode(level: ContextDetailsLevel): void {
  const target = file();
  const temp = `${target}.${randomUUID()}.tmp`;
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  try {
    fs.writeFileSync(temp, `${JSON.stringify({ level })}\n`, { mode: 0o600 });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Whether an account role is at or above the level. */
export function contextDetailsAllowed(mode: ContextDetailsLevel, role: string | undefined): boolean {
  if (mode === "off" || !role) return false;
  if (mode === "anyone") return true;
  return role === "superadmin" || (mode === "admin" && role === "admin");
}
