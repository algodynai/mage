import fs from "node:fs/promises";
import path from "node:path";
import type { AgentContextDetails, AgentMemory } from "@mage/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

// ALG-1305 seam (approved with the issue's Testing Decisions): the level, over HTTP with real accounts.
type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = "alice" | "bob" | "carol";
const adminPath = "/api/admin/context-details";
const agent = "/api/agents/pilot";

const json = (method: string, body: unknown, headers: Record<string, string> = {}) => ({
  method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
});

describe("who can see context and cost on a multi-user gateway", () => {
  let gateway: Gateway;
  // alice signs up first, so she is the superadmin. carol is an admin and bob is a member.
  const put = (user: User, level: unknown, headers?: Record<string, string>) => gateway.request(user, adminPath, json("PUT", { level }, headers));
  const read = async (user: User) => (await gateway.request(user, adminPath)).json();
  /** The status of the data route, and the field of the memory route that tells the web app. */
  async function access(user: User) {
    const response = await gateway.request(user, agent + "/context");
    const memory = await (await gateway.request(user, agent + "/memory")).json() as AgentMemory;
    return [response.status, memory.contextDetails];
  }
  const allowed = [200, true];
  const refused = [403, undefined];

  beforeAll(async () => {
    gateway = await startDurableTestGateway({ multiUser: true });
    await gateway.setDurableMode("carol", true);
    const promoted = await gateway.request("alice", "/api/admin/users/" + gateway.accountId("carol"), json("PATCH", { role: "admin" }));
    expect(promoted.status).toBe(200);
  }, 30_000);
  afterAll(async () => { await gateway.close(); });

  it("shows the numbers to superadmins only by default", async () => {
    expect(await read("alice")).toEqual({ mode: "superadmin", source: "default", locked: false });
    expect([await access("alice"), await access("carol"), await access("bob")]).toEqual([allowed, refused, refused]);
  });

  it.each([
    ["off", [refused, refused, refused]],
    ["superadmin", [allowed, refused, refused]],
    ["admin", [allowed, allowed, refused]],
    ["anyone", [allowed, allowed, allowed]],
  ])("applies the level %s to the next request", async (level, expected) => {
    expect(await (await put("alice", level)).json()).toEqual({ mode: level, source: "ui", locked: false });
    expect([await access("alice"), await access("carol"), await access("bob")]).toEqual(expected);
  });

  it("refuses the caller before it looks for the agent or the chat", async () => {
    await put("alice", "superadmin");
    expect((await gateway.request("bob", "/api/agents/missing/context")).status).toBe(403);
    await gateway.setDurableMode("bob", false);
    try {
      expect((await gateway.request("bob", agent + "/context")).status).toBe(403);
    } finally {
      await gateway.setDurableMode("bob", true);
    }
  });

  it("gives a person with access no thread of another person", async () => {
    await put("alice", "anyone");
    const created = await gateway.request("bob", agent + "/threads", json("POST", {}));
    const { id } = await created.json() as { id: string };
    expect((await gateway.request("bob", agent + "/context?thread=" + id)).status).toBe(200);
    expect((await gateway.request("alice", agent + "/context?thread=" + id)).status).toBe(404);
    const own = await (await gateway.request("bob", agent + "/context?thread=" + id)).json() as AgentContextDetails;
    expect(own.counted.count).toBe(0);
  });

  it("lets only a superadmin read or change the level, and logs the change", async () => {
    await put("alice", "superadmin");
    for (const user of ["carol", "bob"] as const) {
      expect((await gateway.request(user, adminPath)).status).toBe(403);
      expect((await put(user, "anyone")).status).toBe(403);
    }
    const invalid = await put("alice", "everyone");
    expect([invalid.status, await invalid.json()]).toEqual([400, { error: "invalid_mode" }]);
    expect((await put("alice", "anyone", { Origin: "https://elsewhere.example.test" })).status).toBe(403);
    expect(await read("alice")).toMatchObject({ mode: "superadmin" });

    await put("alice", "admin");
    const audit = await (await gateway.request("alice", "/api/audit/settings?action=context_details.update")).json();
    expect(audit.entries[0]).toMatchObject({
      actorUserId: gateway.accountId("alice"), changes: [{ field: "mode", before: "superadmin", after: "admin" }],
    });
  });

  it("locks the level that mage.json sets", async () => {
    const file = path.join(gateway.home, "mage.json");
    const config = JSON.parse(await fs.readFile(file, "utf8"));
    await fs.writeFile(file, JSON.stringify({ ...config, contextDetails: { multiUser: false } }));
    (await import("../config/index.js")).reloadConfig();
    expect(await read("alice")).toEqual({ mode: "off", source: "config", locked: true });
    const locked = await put("alice", "anyone");
    expect([locked.status, await locked.json()]).toEqual([403, { error: "mode_locked" }]);
    expect(await access("alice")).toEqual(refused);
  });
});

it("gives a single-user gateway the numbers with no setting", async () => {
  const gateway = await startDurableTestGateway();
  try {
    expect((await gateway.request("local", agent + "/context")).status).toBe(200);
    expect(await (await gateway.request("local", agent + "/memory")).json()).toMatchObject({ contextDetails: true });
    expect((await gateway.request("local", adminPath)).status).toBe(403);
    expect((await gateway.request("local", adminPath, json("PUT", { level: "off" }))).status).toBe(403);
  } finally {
    await gateway.close();
  }
}, 30_000);
