import { afterEach, describe, expect, it, vi } from "vitest";
import { disconnectOAuth, fetchOAuthStatus, oauthAuthorizeUrl, startLocalOAuth, type OAuthStartTarget } from "./oauth";
import { fetchOAuthScopeState } from "./extensions";

afterEach(() => vi.unstubAllGlobals());

describe("host OAuth api", () => {
  it("loads full status for a scope", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ connected: true, provider: "google", account: "a@b.c", scopes: ["x"] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const status = await fetchOAuthStatus("my agent", "google", "team");
    expect(fetchMock).toHaveBeenCalledWith("/api/oauth/google/status?agent=my%20agent&scope=team", { credentials: "include" });
    expect(status.account).toBe("a@b.c");
  });

  it("reads a failed status as disconnected", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    expect(await fetchOAuthStatus("a", "google", "personal")).toEqual({ connected: false, provider: "google" });
    expect(await fetchOAuthScopeState("a", "google", "personal")).toBe("disconnected");
  });

  it("derives scope state from state or connected", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ connected: true, provider: "g" }) }));
    expect(await fetchOAuthScopeState("a", "g", "team")).toBe("connected");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ state: "needs_reconnect", connected: false, provider: "g" }) }));
    expect(await fetchOAuthScopeState("a", "g", "team")).toBe("needs_reconnect");
  });

  it("posts disconnect without checking status", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal("fetch", fetchMock);
    await expect(disconnectOAuth("a", "google", "personal")).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith("/api/oauth/google/disconnect?agent=a&scope=personal", { method: "POST", credentials: "include" });
  });

  it("builds authorize urls, omitting empty scopes", () => {
    expect(oauthAuthorizeUrl("a", "google", "personal", ["s1", "s2"])).toBe(
      "/api/oauth/google/authorize?agent=a&scopes=s1%2Cs2&scope=personal"
    );
    expect(oauthAuthorizeUrl("a", "google", "team", [])).toBe("/api/oauth/google/authorize?agent=a&scope=team");
  });
});

describe("start of a local grant", () => {
  const PROVIDER = "https://provider.example.test/authorize?state=abc";
  const answer = (response: Response) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it.each([
    ["a core provider", { kind: "core", provider: "google", scopes: ["mail", "drive"] } as OAuthStartTarget, "/api/oauth/google/authorize?agent=my+agent&scopes=mail%2Cdrive&scope=team"],
    ["an MCP server", { kind: "mcp", server: "docs" } as OAuthStartTarget, "/api/mcp/oauth/authorize?agent=my+agent&server=docs&scope=team"],
  ])("returns the provider URL of %s", async (_name, target, url) => {
    const fetchMock = answer(Response.json({ authorizationUrl: PROVIDER }));
    expect(await startLocalOAuth("my agent", "team", target)).toBe(PROVIDER);
    expect(fetchMock).toHaveBeenCalledWith(url, { headers: { Accept: "application/json" }, redirect: "manual", signal: undefined, credentials: "include" });
  });

  it("asks for an update when an old MCP extension answers with a redirect", async () => {
    // What a browser gives for `redirect: "manual"`: no status and no address.
    answer({ type: "opaqueredirect", ok: false, status: 0 } as Response);
    await expect(startLocalOAuth("a", "team", { kind: "mcp", server: "docs" })).rejects.toThrow("Update the MCP extension, then try again.");
  });

  it.each([
    ["the message of the core route", { kind: "core", provider: "google" } as const, Response.json({ error: "authorize_failed", message: "Google is not configured." }, { status: 400 }), "Google is not configured."],
    ["the text of the MCP route", { kind: "mcp", server: "docs" } as const, new Response("Team connections are unavailable", { status: 403 }), "Team connections are unavailable"],
    ["a general text for an empty answer", { kind: "mcp", server: "docs" } as const, new Response("", { status: 500 }), "Failed to start the connection."],
    ["a general text for a JSON answer with no message", { kind: "core", provider: "google" } as const, Response.json({ error: "missing_agent" }, { status: 400 }), "Failed to start the connection."],
    ["a general text for the JSON refusal of the gateway on the MCP route", { kind: "mcp", server: "docs" } as OAuthStartTarget, Response.json({ error: "forbidden" }, { status: 403 }), "Failed to start the connection."],
    ["a general text for an HTML page", { kind: "mcp", server: "docs" } as const, new Response("<!doctype html><h1>Bad gateway</h1>", { status: 502, headers: { "content-type": "text/html" } }), "Failed to start the connection."],
    ["a general text for an answer with no address", { kind: "mcp", server: "docs" } as const, Response.json({}), "Failed to start the connection."],
  ])("refuses with %s", async (_name, target, response, message) => {
    answer(response);
    await expect(startLocalOAuth("a", "team", target)).rejects.toThrow(new Error(message));
  });
});
