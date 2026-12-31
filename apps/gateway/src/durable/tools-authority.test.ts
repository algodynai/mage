import type { ConversationId } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { createDurableTools, DurableAccessDenied } from "./tools.js";

const agents = vi.hoisted(() => [{ id: "pilot", name: "Pilot", sandbox: { enabled: true, durable: true } }]);
vi.mock("../config/index.js", async (original) => ({
  ...await original<typeof import("../config/index.js")>(),
  loadConfig: () => ({ agents }),
  getAgent: (id: string) => agents.find((agent) => agent.id === id),
}));
vi.mock("../durable-mode/resolve.js", () => ({ durableModeFor: async () => true, durableAgentEligible: () => true }));

// A thread can be deleted while its access check waits. Its conversation must not read as Main then.
it("refuses a conversation whose thread is deleted during the access check", async () => {
  let thread: { owner: string; ref: string } | undefined = { owner: "local", ref: "thread:orchard" };
  const tools = createDurableTools(...[
    "pilot", { isEnabled: () => false }, {}, () => thread?.owner, () => thread?.ref ?? "durable-main", () => false, () => true,
    () => undefined, () => undefined, () => {}, async () => undefined,
    ...Array<undefined>(14).fill(undefined),
    async () => { thread = undefined; return undefined; },
  ] as unknown as Parameters<typeof createDurableTools>);
  await expect(tools.authority(1 as ConversationId)).rejects.toThrow(DurableAccessDenied);
});
