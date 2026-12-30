import { expect, it, vi } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type User = Parameters<Gateway["request"]>[0];

function send(gateway: Gateway, user: User, pathname: string, method: string, body: object) {
  return gateway.request(user, pathname, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

const rooms = async (gateway: Gateway, user: User) => (await (await gateway.request(user, "/api/rooms")).json()).items;

/** Alice owns the room, Bob can chat in it, Carol has no share. */
async function sharedRoom(gateway: Gateway) {
  const created = await send(gateway, "alice", "/api/rooms", "POST", { name: "Orchard" });
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  const path = "/api/rooms/" + id;
  expect((await send(gateway, "alice", path + "/members", "POST", { userId: gateway.accountId("bob"), mode: "write" })).status).toBe(200);
  return { id, path };
}

it("lets only the owner rename a room, within the name limits, and keeps the name after a restart", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, enableDurableMode: false });
  try {
    const { id, path } = await sharedRoom(gateway);
    expect(await rooms(gateway, "bob")).toMatchObject([{ name: "Orchard", unread: false }]);
    const rename = (user: User, name: unknown) => send(gateway, user, path, "PATCH", { name });

    const renamed = await rename("alice", "  Apple orchard  ");
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual(
      { id, name: "Apple orchard", role: "owner", ownerUserId: gateway.accountId("alice"), archived: false });
    expect((await rename("bob", "Bob's orchard")).status).toBe(403);
    expect((await rename("carol", "Carol's orchard")).status).toBe(404);
    for (const name of ["", "   ", "a".repeat(201), 7, undefined]) expect((await rename("alice", name)).status).toBe(400);

    expect(await rooms(gateway, "bob")).toMatchObject([{ name: "Apple orchard", unread: false, working: false }]);
    expect((await (await gateway.request("bob", path + "/feed")).json()).items).toEqual([]);
    expect((await rename("alice", "a".repeat(200))).status).toBe(200);

    await gateway.restart();
    expect(await rooms(gateway, "bob")).toMatchObject([{ name: "a".repeat(200) }]);
  } finally {
    await gateway.close();
  }
}, 40_000);

it("tells the people of a room about the new name, and nobody else", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, enableDurableMode: false });
  try {
    const { path } = await sharedRoom(gateway);
    const [member, outsider] = [await gateway.socket("bob"), await gateway.socket("carol")];
    for (const socket of [member, outsider]) {
      socket.send({ type: "subscribeStatus" });
      await socket.flush();
    }
    const nudges = (socket: typeof member) => socket.events.filter(({ type }) => type === "room_activity");
    expect(nudges(member)).toEqual([]);

    expect((await send(gateway, "alice", path, "PATCH", { name: "Apple orchard" })).status).toBe(200);
    await vi.waitFor(() => expect(nudges(member)).toEqual([{ type: "room_activity" }]));
    await outsider.flush();
    expect(nudges(outsider)).toEqual([]);
  } finally {
    await gateway.close();
  }
}, 40_000);
