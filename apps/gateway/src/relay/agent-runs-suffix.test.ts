import { expect, it, vi } from "vitest";
import { conversationAgentFilter, suffixAgentConversations } from "./agent-conversations.js";
import { suffixAgentIds } from "./remote.js";

vi.mock("node:os", async (original) => {
  const os = await original<{ default: object }>();
  return { default: { ...os.default, hostname: () => "orchard-desktop.local" } };
});
vi.mock("../config/index.js", async (original) => ({
  ...await original<typeof import("../config/index.js")>(),
  getAgent: (id: string) => id === "scout" ? { id, avatar: "🦉" } : id === "iris" || id === "lode@home" ? { id } : undefined,
}));

it("suffixes every agent ID of a remote agent run detail", () => {
  const detail = {
    agentId: "pom", callerAgentId: "lead", waitingFor: [{ agentId: "sam" }], origin: { agentId: "lead" },
    steps: { items: [{ agentId: "x" }], live: null },
  };

  expect(suffixAgentIds(detail, "Mac-Studio")).toEqual({
    agentId: "pom@Mac-Studio", callerAgentId: "lead@Mac-Studio", waitingFor: [{ agentId: "sam@Mac-Studio" }],
    origin: { agentId: "lead@Mac-Studio" }, steps: { items: [{ agentId: "x@Mac-Studio" }], live: null },
  });
});

it("suffixes the askable agents of a linked gateway and keeps its instructions", () => {
  const body = {
    agents: [{ id: "gordon", name: "Gordon", avatar: "/api/agents/gordon/avatar" }, { id: "lode", name: "Lode" }],
    instructions: "<available_agents>\n- gordon: Gordon\n</available_agents>",
  };

  expect(suffixAgentIds(body, "Mac-Studio")).toEqual({
    agents: [
      { id: "gordon@Mac-Studio", name: "Gordon", avatar: "/api/agents/gordon%40Mac-Studio/avatar", gateway: "Mac-Studio" },
      { id: "lode@Mac-Studio", name: "Lode", gateway: "Mac-Studio" },
    ],
    instructions: "<available_agents>\n- gordon: Gordon\n</available_agents>",
  });
});

it("suffixes the agent IDs and avatar URLs of the path, the nested runs and the caller", () => {
  const avatar = (id: string) => `/api/agents/${id}/avatar?v=1`;
  const detail = {
    callerAgentId: "lead", callerAvatar: avatar("lead"), user: { name: "Thinh" }, stoppedBy: "Thinh",
    path: [{ agentId: "lead", name: "Lead", avatar: avatar("lead") }],
    children: [{ agentId: "sam", callerAgentId: "pom", callerAvatar: avatar("pom") }],
  };
  const suffixed = (id: string) => `/api/agents/${id}%40Mac-Studio/avatar?v=1`;

  expect(suffixAgentIds(detail, "Mac-Studio")).toEqual({
    callerAgentId: "lead@Mac-Studio", callerAvatar: suffixed("lead"), user: { name: "Thinh" }, stoppedBy: "Thinh",
    path: [{ agentId: "lead@Mac-Studio", name: "Lead", avatar: suffixed("lead") }],
    children: [{ agentId: "sam@Mac-Studio", callerAgentId: "pom@Mac-Studio", callerAvatar: suffixed("pom") }],
  });
});

it("keeps the agents of this computer local in the runs of a linked agent", () => {
  const body = {
    items: [{
      agentId: "scout@orchard-desktop", gateway: "orchard-desktop", callerAgentId: "pom", name: "Lode",
      waitingFor: [{ agentId: "iris@orchard-desktop", name: "Connie" }],
    }],
    working: [{ agentId: "scout@orchard-desktop", name: "Lode", avatar: "🌍" }],
  };

  expect(suffixAgentIds(body, "Mac-Studio")).toEqual({
    items: [{ agentId: "scout", callerAgentId: "pom@Mac-Studio", name: "Lode", avatar: "🦉", waitingFor: [{ agentId: "iris", name: "Connie" }] }],
    working: [{ agentId: "scout", name: "Lode", avatar: "🦉" }],
  });
});

it("keeps the name of an askable agent of this computer, with its local avatar", () => {
  const body = {
    agents: [{ id: "scout@orchard-desktop", name: "Lode", gateway: "orchard-desktop" }, { id: "grug", name: "Grug" }],
    instructions: "text",
  };

  expect(suffixAgentIds(body, "Mac-Studio")).toEqual({
    agents: [
      { id: "scout@orchard-desktop", name: "Lode", gateway: "orchard-desktop", avatar: "🦉" },
      { id: "grug@Mac-Studio", name: "Grug", gateway: "Mac-Studio" },
    ],
    instructions: "text",
  });
});

it("keeps the local avatar of a caller that is an agent of this computer", () => {
  const body = { agentId: "pom", callerAgentId: "scout@orchard-desktop", callerAvatar: "/api/agents/scout%40orchard-desktop/avatar" };

  expect(suffixAgentIds(body, "Mac-Studio")).toEqual({ agentId: "pom@Mac-Studio", callerAgentId: "scout", callerAvatar: "🦉" });
});

it("names the agents, the room and the room avatars of a relayed conversation list, and keeps the user", () => {
  const roomAvatar = "/api/rooms/launch/agent-avatar?agent=grug";
  const body = {
    running: [{
      id: "c1", origin: { agentId: "pom", name: "Pom", avatar: roomAvatar, room: { id: "launch", name: "Launch review" } },
      runs: [{ id: "r1", conversationId: "c1", agentId: "grug", callerAgentId: "pom", avatar: roomAvatar, origin: { kind: "room", agentId: "pom", roomId: "launch" } }],
    }],
    items: [],
    agents: [{ agentId: "pom", name: "Pom", working: true }, { agentId: "scout@orchard-desktop", name: "Lode" }],
    live: ["c1"],
    first: { id: "first", conversationId: "c1", agentId: "pom", callerAgentId: "user" },
    children: [{ id: "r2", conversationId: "c1", agentId: "grug", origin: { kind: "room", agentId: "pom", room: "Launch review" } }],
  };
  const relayed = `/api/relay/gateways/Mac-Studio${roomAvatar}`;

  expect(suffixAgentConversations(body, "Mac-Studio")).toEqual({
    running: [{
      id: "c1",
      origin: { agentId: "pom@Mac-Studio", name: "Pom", avatar: relayed, room: { id: "launch@Mac-Studio", name: "Launch review" } },
      runs: [{
        id: "r1", conversationId: "c1", agentId: "grug@Mac-Studio", gateway: "Mac-Studio", callerAgentId: "pom@Mac-Studio", avatar: relayed,
        origin: { kind: "room", agentId: "pom@Mac-Studio", roomId: "launch@Mac-Studio" },
      }],
    }],
    items: [],
    agents: [{ agentId: "pom@Mac-Studio", name: "Pom", working: true, gateway: "Mac-Studio" }, { agentId: "scout", name: "Lode", avatar: "🦉" }],
    live: ["c1"],
    first: { id: "first", conversationId: "c1", agentId: "pom@Mac-Studio", gateway: "Mac-Studio", callerAgentId: "user" },
    children: [{
      id: "r2", conversationId: "c1", agentId: "grug@Mac-Studio", gateway: "Mac-Studio",
      origin: { kind: "room", agentId: "pom@Mac-Studio", room: "Launch review" },
    }],
  });
});

it("gives the agent filter the name that the linked gateway knows", () => {
  expect(["pom@Mac-Studio", "lode", "lode@Third"].map((agent) => conversationAgentFilter(agent, "Mac-Studio")))
    .toEqual(["pom", "lode@orchard-desktop", "lode@Third"]);
});

it("names a local agent whose ID holds `@` as an agent of this computer", () => {
  expect(conversationAgentFilter("lode@home", "Mac-Studio")).toBe("lode@home@orchard-desktop");
});
