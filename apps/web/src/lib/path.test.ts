import { describe, expect, it } from "vitest";
import { chatRouteSession, mainChatReadingAgentId, runRouteAgentId } from "./path";

describe("chatRouteSession", () => {
  it("reads agent and session from a chat url", () => {
    expect(chatRouteSession("/chat/my%20agent", "?session=s1")).toEqual({ agentId: "my agent", sessionId: "s1" });
  });

  it("returns nothing for other routes or a missing session", () => {
    expect(chatRouteSession("/agents/x", "")).toEqual({ agentId: undefined, sessionId: undefined });
    expect(chatRouteSession("/chat/a", "")).toEqual({ agentId: "a", sessionId: undefined });
  });
});

it("does not count an older chat session as reading Main", () => {
  expect(mainChatReadingAgentId("/chat/a", "?session=older-chat")).toBeUndefined();
});

it("selects the decoded agent on run routes without selecting a chat session", () => {
  expect(runRouteAgentId("/agents/pom%40ams/schedules/j/runs")).toBe("pom@ams");
  expect(runRouteAgentId("/agents/pom%40ams/webhooks/h/runs/r")).toBe("pom@ams");
  expect(runRouteAgentId("/agents/pom%40ams/edit")).toBeUndefined();
  expect(mainChatReadingAgentId("/agents/pom%40ams/schedules/j/runs", "")).toBeUndefined();
});
