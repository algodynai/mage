import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import { logWarn } from "../logging.js";

/** The state of Remote access: one-time links and device sessions. The file holds hashes only, never a secret. */

const LINK_MS = 10 * 60_000;
const ENDED_LINK_MS = 24 * 60 * 60_000;
export const SESSION_IDLE_MS = 400 * 24 * 60 * 60_000;
/** A session in use writes its time at most this often. */
const TOUCH_MS = 60 * 60_000;

const Link = z.object({ hash: z.string(), expiresAt: z.number(), end: z.enum(["used", "expired"]).optional(), endedAt: z.number().optional() });
const Session = z.object({ id: z.string(), lastUsedAt: z.number() });
/** `used` stays true after the first host name. */
const State = z.object({ used: z.boolean(), hostName: z.string().nullable(), links: z.array(Link), sessions: z.array(Session) })
  .refine((state) => state.used || state.hostName === null, "A host name means that Remote access was used");

type Link = z.infer<typeof Link>;
type Session = z.infer<typeof Session>;
type State = z.infer<typeof State>;

export type LinkStatus = { state: "open" | "used" | "expired"; expiresAt: string };
export type RemoteAccessStore = ReturnType<typeof createRemoteAccessStore>;

/** The session ID of a socket from a base URL, which works only until the first host name. */
export const LEGACY_SESSION = "legacy";

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

function read(file: string): State {
  try {
    return State.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch (error) {
    // A damaged file must not look like a gateway that never used Remote access. Each device signs in again.
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    if (!missing) logWarn("Remote access state is not readable", { file });
    return { used: !missing, hostName: null, links: [], sessions: [] };
  }
}

export function createRemoteAccessStore(file: string, now: () => number = Date.now) {
  let state: State | undefined;
  const listeners = new Set<(sessionIds: string[]) => void>();

  function save(next: State): void {
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temporary, file);
  }

  function ended(sessions: Session[]): void {
    if (sessions.length === 0) return;
    for (const listener of listeners) listener(sessions.map((session) => session.id));
  }

  function endOpenLinks(current: State): void {
    for (const link of current.links) {
      if (!link.end) Object.assign(link, { end: "expired", endedAt: now() });
    }
  }

  /** The state with expired links and idle sessions taken out. */
  function current(): State {
    const value = (state ??= read(file));
    const time = now();
    const links = value.links.length;
    for (const link of value.links) {
      if (!link.end && time >= link.expiresAt) Object.assign(link, { end: "expired", endedAt: link.expiresAt });
    }
    value.links = value.links.filter((link) => !link.end || time - link.endedAt! < ENDED_LINK_MS);
    const idle = value.sessions.filter((session) => time - session.lastUsedAt >= SESSION_IDLE_MS);
    if (idle.length > 0) value.sessions = value.sessions.filter((session) => !idle.includes(session));
    if (idle.length > 0 || links !== value.links.length) save(value);
    ended(idle);
    return value;
  }

  function endSessions(match: (session: Session) => boolean): void {
    const value = current();
    const gone = value.sessions.filter(match);
    value.sessions = value.sessions.filter((session) => !match(session));
    save(value);
    ended(gone);
  }

  return {
    /** Takes the configured host name. A change ends each session and the open link. */
    useHostName(hostName: string | null): void {
      const value = current();
      if (value.hostName === hostName) return;
      const firstName = !value.used && hostName !== null;
      value.hostName = hostName;
      value.used ||= hostName !== null;
      endOpenLinks(value);
      endSessions(() => true);
      if (firstName) ended([{ id: LEGACY_SESSION, lastUsedAt: now() }]);
    },

    everUsed: (): boolean => current().used,

    /** A new link ends the old one. */
    createLink(): { secret: string; expiresAt: string } {
      const value = current();
      const secret = randomBytes(16).toString("base64url");
      const expiresAt = now() + LINK_MS;
      endOpenLinks(value);
      value.links.push({ hash: hashOf(secret), expiresAt });
      save(value);
      return { secret, expiresAt: new Date(expiresAt).toISOString() };
    },

    /** The newest link. */
    link(): LinkStatus | null {
      const link = current().links.at(-1);
      return link ? { state: link.end ?? "open", expiresAt: new Date(link.expiresAt).toISOString() } : null;
    },

    /**
     * Uses a link once and gives a session token. `previous` is the token that the device has now.
     * The call is synchronous, so two devices with one link get one session.
     */
    signIn(secret: string, previous?: string): { token: string } | { error: "link_used" | "link_expired" } {
      const value = current();
      const hash = hashOf(secret);
      const link = value.links.find((item) => item.hash === hash);
      if (!link || link.end) return { error: link?.end === "used" ? "link_used" : "link_expired" };
      Object.assign(link, { end: "used", endedAt: now() });
      const token = randomBytes(32).toString("base64url");
      value.sessions.push({ id: hashOf(token), lastUsedAt: now() });
      const replaced = previous === undefined ? undefined : hashOf(previous);
      endSessions((session) => session.id === replaced);
      return { token };
    },

    /** The session ID of a token that works, or undefined. */
    session(token: string): string | undefined {
      const value = current();
      const id = hashOf(token);
      const session = value.sessions.find((item) => item.id === id);
      if (!session) return undefined;
      if (now() - session.lastUsedAt >= TOUCH_MS) {
        session.lastUsedAt = now();
        save(value);
      }
      return id;
    },

    isActive: (sessionId: string): boolean =>
      sessionId === LEGACY_SESSION ? !current().used : current().sessions.some((session) => session.id === sessionId),

    devices: (): number => current().sessions.length,

    signOut: (sessionId: string): void => endSessions((session) => session.id === sessionId),

    /** Also ends the open link. */
    signOutAll(): void {
      endOpenLinks(current());
      endSessions(() => true);
    },

    onSessionsEnded(listener: (sessionIds: string[]) => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
