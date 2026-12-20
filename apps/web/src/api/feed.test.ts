import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchTeamRunDetail, fetchTeamRunWindow } from "./feed";

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ items: [] })));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("team run reads", () => {
  it("pages a team run window with the same selectors as a run window", async () => {
    await fetchTeamRunWindow("agent/a", "job:j:1", 50, new AbortController().signal, { before: "m_9" });
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/agents/agent%2Fa/team-runs/feed?run=job%3Aj%3A1&limit=50&before=m_9");
  });

  it("reads one team run message by id", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "m_2", toolCalls: [] })));
    expect(await fetchTeamRunDetail("agent/a", "job:j:1", "m_2", new AbortController().signal)).toEqual({ id: "m_2", toolCalls: [] });
    expect(String(fetchMock.mock.calls[0]![0])).toBe("/api/agents/agent%2Fa/team-runs/messages/m_2?run=job%3Aj%3A1");
  });
});
