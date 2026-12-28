import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { fetchCapabilities, fetchFullHistory } from "./index";

type FetchResponse = {
  ok: boolean;
  json: () => Promise<unknown>;
};

const fetchMock = vi.fn<() => Promise<FetchResponse>>();

function expectFetchCall(url: string, init?: RequestInit) {
  expect(fetchMock).toHaveBeenCalledWith(url, {
    ...init,
    credentials: "include",
  });
}

describe("api client (history and capabilities)", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards cancellation to a view session lookup", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ messages: [], sessionId: "session" }) });
    const controller = new AbortController();
    await fetchFullHistory("agent", "main", undefined, { limit: 1 }, controller.signal);
    expectFetchCall("/api/agents/agent/history?view=full&sessionKey=main&limit=1", { signal: controller.signal });
  });

  it("preserves MCP App references in HTTP history and active-turn hydration", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({
      sessionId: "session", isStreaming: true,
      messages: [{ role: "toolResult", toolCallId: "call", toolName: "draw", content: [{ type: "text", text: "saved" }], isError: false, timestamp: 1, view: { recordId: "record", server: "fixture", tool: "draw", resourceUri: "ui://drawing" } }],
      activeTurn: { userText: "draw", userTimestamp: 1, startedAt: 2, thinking: "", text: "", toolCalls: [{ id: "call", name: "draw", arguments: {}, status: "done", view: { server: "fixture", tool: "draw", resourceUri: "ui://drawing" } }], toolResults: [{ id: "call", name: "draw", content: "saved", isError: false, view: { recordId: "record", server: "fixture", tool: "draw", resourceUri: "ui://drawing" } }] },
    }) });
    const history = await fetchFullHistory("agent", "main", "session");
    expect(history.messages[0]).toMatchObject({ view: { recordId: "record", server: "fixture", tool: "draw", resourceUri: "ui://drawing" } });
    expect(history.activeTurn?.toolCalls[0]).toMatchObject({ view: { server: "fixture", tool: "draw", resourceUri: "ui://drawing" } });
    expect(history.activeTurn?.toolResults?.[0]).toMatchObject({ view: { recordId: "record" } });
    expectFetchCall("/api/agents/agent/history?view=full&sessionId=session");
  });

  it("fetches capabilities", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        version: 2,
        extensions: { subagents: true },
        agents: ["main"],
        multiUser: false,
      }),
    });

    const res = await fetchCapabilities();

    expectFetchCall("/api/capabilities");
    expect(res.extensions.subagents).toBe(true);
  });
});
