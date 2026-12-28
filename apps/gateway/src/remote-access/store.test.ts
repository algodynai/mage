import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createRemoteAccessStore } from "./store.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

let directory: string;
let file: string;
let time: number;
const open = () => createRemoteAccessStore(file, () => time);

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "mage-remote-access-"));
  file = path.join(directory, "remote-access.json");
  time = Date.parse("2026-01-01T00:00:00Z");
});
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

function signIn(store: ReturnType<typeof open>): string {
  const result = store.signIn(store.createLink().secret);
  if (!("token" in result)) throw new Error(result.error);
  return result.token;
}

it("works a link for 10 minutes and tells its state", () => {
  const store = open();
  store.useHostName("desk.example");
  expect(store.link()).toBeNull();
  const first = store.createLink();
  expect(first.expiresAt).toBe("2026-01-01T00:10:00.000Z");
  time += 10 * MINUTE - 1;
  expect(store.link()).toEqual({ state: "open", expiresAt: first.expiresAt });
  time += 1;
  expect(store.link()).toEqual({ state: "expired", expiresAt: first.expiresAt });
  expect(store.signIn(first.secret)).toEqual({ error: "link_expired" });
});

it("tells a used link from a replaced one, also after a restart, for 24 hours", () => {
  const replaced = open().createLink();
  const used = open().createLink();
  expect(open().signIn(used.secret)).toHaveProperty("token");
  expect(open().signIn(used.secret)).toEqual({ error: "link_used" });
  expect(open().signIn(replaced.secret)).toEqual({ error: "link_expired" });
  time += DAY;
  expect(open().signIn(used.secret)).toEqual({ error: "link_expired" });
});

it("keeps one newest link for each owner", () => {
  const store = open();
  const first = store.createLink("alice");
  const bob = store.createLink("bob");
  const second = store.createLink("alice");
  expect(store.useLink(first.secret)).toEqual({ error: "link_expired" });
  expect(store.linkOwner(bob.secret)).toEqual({ owner: "bob" });
  expect(store.useLink(bob.secret)).toEqual({ owner: "bob" });
  expect(store.useLink(bob.secret)).toEqual({ error: "link_used" });
  expect(store.link("bob")?.state).toBe("used");
  expect(store.link("alice")?.state).toBe("open");
  store.endLink("bob");
  expect(store.linkOwner(second.secret)).toEqual({ owner: "alice" });
  store.endLink("alice");
  expect(store.link("alice")?.state).toBe("expired");
});

it("uses a link of a user only for users, and a link of this computer only for this computer", () => {
  const store = open();
  const user = store.createLink("alice");
  const computer = store.createLink();
  expect(store.signIn(user.secret)).toEqual({ error: "link_expired" });
  expect(store.useLink(computer.secret)).toEqual({ error: "link_expired" });
  expect(store.link()?.state).toBe("open");
});

it("keeps the sessions on disk as hashes in a private file", () => {
  const store = open();
  const link = store.createLink();
  const result = store.signIn(link.secret) as { token: string };
  expect(open().session(result.token)).toBeDefined();
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  const saved = fs.readFileSync(file, "utf8");
  expect(saved).not.toContain(link.secret);
  expect(saved).not.toContain(result.token);
});

it("drops a session that no request used for 400 days", () => {
  const store = open();
  const used = signIn(store);
  signIn(store);
  expect(store.devices()).toBe(2);
  time += 399 * DAY;
  expect(store.session(used)).toBeDefined();
  time += DAY;
  expect(store.devices()).toBe(1);
  time += 400 * DAY;
  expect(store.session(used)).toBeUndefined();
  expect(store.devices()).toBe(0);
});

it.each(["not JSON", "{}", "null", '{"used":true,"links":[],"sessions":{}}', '{"hostName":null,"links":[],"sessions":[]}', '{"used":false,"hostName":null,"links":[null],"sessions":[]}', '{"used":false,"hostName":"desk.example","links":[],"sessions":[]}'])("reads the damaged file %s as used and signed out, so no address opens again", (content) => {
  fs.writeFileSync(file, content);
  expect(open().everUsed()).toBe(true);
  expect(open().devices()).toBe(0);
});
