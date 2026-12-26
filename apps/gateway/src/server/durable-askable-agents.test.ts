import { expect, it } from "vitest";
import { startDurableTestGateway } from "../test-utils/durable-gateway.js";

type Gateway = Awaited<ReturnType<typeof startDurableTestGateway>>;
type Askable = { agents: Array<{ id: string; name: string; role?: string; working?: true }>; instructions: string };

const scout = { id: "scout", model: { provider: "faux", model: "fixture" }, extraYaml: "role: Counts garden beds\n" };
const bird = { id: "bird", model: { provider: "faux", model: "fixture" }, extraYaml: "role: Watches the sky\n" };

async function askable(gateway: Gateway, user: "local" | "alice" | "bob") {
  const response = await gateway.request(user, "/api/agents/pilot/askable-agents");
  return { status: response.status, body: await response.json() as Askable };
}

const block = (prompt: string) => prompt.slice(prompt.indexOf("<available_agents>"), prompt.indexOf("</available_agents>") + "</available_agents>".length);

it("lists the agents that an agent can ask, with the same block as its instructions", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout, bird] });
  try {
    const hidden = await gateway.request("alice", "/api/admin/forks/bird/visibility", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ public: false }),
    });
    expect(hidden.status).toBe(200);
    const listed = await askable(gateway, "bob");
    expect(listed.status).toBe(200);
    expect(listed.body.agents).toEqual([{ id: "scout", name: "scout", role: "Counts garden beds" }]);

    gateway.script("Noted.");
    expect((await gateway.send("bob", "Hello.", { clientSendId: "hello" })).status).toBe(202);
    await gateway.waitForIdle("bob");
    expect(listed.body.instructions).toBe(block(gateway.prompt(0)));
    expect(listed.body.instructions).toContain(
      "When the user writes @ and one of these ids, bring that agent in with ask_agent. If you think that asking it will not help, say why and ask the user to confirm first. Never ignore a mention silently.",
    );

    await gateway.setDurableMode("bob", false);
    expect((await askable(gateway, "bob")).status).toBe(404);
  } finally {
    await gateway.close();
  }
}, 90_000);

it("marks an agent as working only for the viewer of its live run", async () => {
  const gateway = await startDurableTestGateway({ multiUser: true, additionalAgents: [scout] });
  try {
    let during: Array<Awaited<ReturnType<typeof askable>>> = [];
    gateway.script(
      { tool: "ask_agent", args: { action: "start", agent: "scout", message: "Count the pears." } },
      async () => {
        during = [await askable(gateway, "alice"), await askable(gateway, "bob")];
        return "Seven.";
      },
      "Scout counted seven.",
    );
    expect((await gateway.send("alice", "Ask scout.", { clientSendId: "ask" })).status).toBe(202);
    await gateway.waitForIdle("alice");
    expect(during.map(({ body }) => body.agents[0]?.working)).toEqual([true, undefined]);
    expect((await askable(gateway, "alice")).body.agents[0]?.working).toBeUndefined();
  } finally {
    await gateway.close();
  }
}, 90_000);
