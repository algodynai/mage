import { describe, expect, it, vi } from "vitest";
import { sectionForPath } from "./sections";

describe("sectionForPath", () => {
  it.each([
    ["/", "chats", "Chats"],
    ["/chat/sage", "chats", "Chats"],
    ["/chat/sage@east/threads", "chats", "Chats"],
    ["/rooms/r1", "chats", "Chats"],
    ["/rooms/east/r1", "chats", "Chats"],
    ["/p/proj", "chats", "Chats"],
    ["/shared/tok", "chats", "Chats"],
    ["/archive", "chats", "Chats"],
    ["/teams", "chats", "Chats"],
    ["/some-extension-route", "chats", "Chats"],
    ["/agents", "agents", "Agents"],
    ["/agents/new", "agents", "Agents"],
    ["/agents/sage/edit", "agents", "Agents"],
    ["/agents/sage/schedules/j/runs", "chats", "Chats"],
    ["/agents/pif/webhooks/revolut-statement/runs", "chats", "Chats"],
    ["/agents/sage/webhooks/h/runs/r", "chats", "Chats"],
    ["/projects", "chats", "Chats"],
    ["/projects/ALG-1", "chats", "Chats"],
    ["/orchestrator", "orchestrator", "Orchestrator"],
    ["/orchestrator/run", "orchestrator", "Orchestrator"],
    ["/skills", "skills", "Skills"],
    ["/skills/pdf", "skills", "Skills"],
    ["/dashboards", "dashboards", "Dashboards"],
    ["/artifacts", "artifacts", "Artifacts"],
    ["/remote-dashboards/east/d1", "dashboards", "Dashboards"],
    ["/settings", "settings", "Settings"],
    ["/settings/general", "settings", "Settings"],
    ["/settings/local-clis", "settings", "Settings"],
    ["/settings/admin/users", "settings", "Settings"],
    // Old URLs redirect, and must not flash the Chats sidebar first.
    ["/admin/users", "settings", "Settings"],
    ["/account/connections", "settings", "Settings"],
    ["/remote-gateways", "settings", "Settings"],
  ])("%s belongs to %s", (path, id, title) => {
    expect(sectionForPath(path)).toEqual({ id, title });
  });

  it("classifies an already stripped route under an /agents deployment base", async () => {
    vi.stubEnv("BASE_URL", "/agents/");
    vi.resetModules();
    try {
      const { sectionForPath: sectionUnderBase } = await import("./sections");
      const { runRouteAgentId } = await import("./path");
      expect(sectionUnderBase("/agents/pom%40ams/schedules/j/runs").id).toBe("chats");
      expect(runRouteAgentId("/agents/agents/pom%40ams/schedules/j/runs")).toBe("pom@ams");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("does not match a longer first segment", () => {
    expect(sectionForPath("/agentsmith").id).toBe("chats");
    expect(sectionForPath("/skillset").id).toBe("chats");
  });
});
