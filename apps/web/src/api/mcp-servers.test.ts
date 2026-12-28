import { afterEach, describe, expect, it, vi } from "vitest";
import { OAuthClientRequiredError, fetchMcpOAuthStatus } from "./mcp-oauth-client";
import { addMcpServer, fetchMcpServer, fetchMcpServersFast, removeMcpServer, refreshMcpServerIcon, refreshMcpCatalogIcon } from "./mcp-servers";

afterEach(() => vi.unstubAllGlobals());

it("loads configuration without live checks, then the live status of one server", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ servers: [{ name: "docs", title: "Docs", status: "pending" }, { name: "notes" }], canConfigureTeam: false })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ servers: [{ name: "docs", title: "Live Docs", state: "connected" }], canConfigureTeam: false })));
  vi.stubGlobal("fetch", fetch);
  expect((await fetchMcpServersFast("fast agent")).servers[0]?.title).toBe("Docs");
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/mcp/servers?agent=fast%20agent&live=0");
  expect(await fetchMcpServer("fast agent", "docs")).toEqual({ servers: [{ name: "docs", title: "Live Docs", state: "connected" }], canConfigureTeam: false });
  expect(fetch.mock.calls[1]?.[0]).toBe("/api/mcp/servers?agent=fast%20agent&server=docs");
});

it("fetches only the requested server", async () => {
  const one = { servers: [{ name: "webflow" }], canConfigureTeam: true };
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(one)));
  vi.stubGlobal("fetch", fetch);
  expect(await fetchMcpServer("one-server", "webflow")).toEqual(one);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/mcp/servers?agent=one-server&server=webflow");
});

describe("removeMcpServer", () => {
  it("explains that only admins can remove on 403", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Team configuration is unavailable", { status: 403 })));
    await expect(removeMcpServer("scribe", "docs")).rejects.toThrow("Only admins can remove this MCP server.");
  });

  it("keeps the generic message for other failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
    await expect(removeMcpServer("scribe", "docs")).rejects.toThrow("Failed to remove MCP server.");
  });
});


it("refreshes a user server icon with an encoded name", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "updated", server: { name: "docs", iconUrl: "https://new.test/icon.png" } })));
  vi.stubGlobal("fetch", fetch);
  expect(await refreshMcpServerIcon("refresh agent", "docs / notes")).toEqual({ status: "updated", server: { name: "docs", iconUrl: "https://new.test/icon.png" } });
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/mcp/servers/icon/refresh?agent=refresh%20agent&server=docs%20%2F%20notes");
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
});


it("refreshes a catalog icon with an encoded name and returns every status", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "not_connected", server: { name: "docs / notes", url: "https://docs.test/mcp", iconUrl: "https://docs.test/favicon.ico" } })));
  vi.stubGlobal("fetch", fetch);
  expect(await refreshMcpCatalogIcon("docs / notes")).toEqual({ status: "not_connected", server: { name: "docs / notes", url: "https://docs.test/mcp", iconUrl: "https://docs.test/favicon.ico" } });
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/mcp/catalog/icon/refresh?server=docs%20%2F%20notes");
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
});


it.each([
  ["user", () => refreshMcpServerIcon("error-agent", "docs")],
  ["catalog", () => refreshMcpCatalogIcon("docs")],
])("reports the response text for a failed %s icon refresh", async (_kind, refresh) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Refresh denied", { status: 403 })));
  await expect(refresh()).rejects.toThrow("Refresh denied");
});

describe("addMcpServer with a non-DCR server", () => {
  const body = { error: "oauth_client_required", message: "no DCR", name: "slack", redirectUri: "https://gw.test/api/mcp/oauth/callback", displayName: "Slack", iconUrl: "/icons/slack.svg" };

  it("turns the 422 answer into a typed error with the redirect URL", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 422 })));
    const error = await addMcpServer("a", "https://slack.test/mcp", "team").catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OAuthClientRequiredError);
    expect(error).toMatchObject({ name: "slack", displayName: "Slack", iconUrl: "/icons/slack.svg", redirectUri: body.redirectUri });
  });

  it("keeps the plain text of any other failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Server already added", { status: 409 })));
    await expect(addMcpServer("a", "https://x.test/mcp", "team")).rejects.toThrow("Server already added");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "other" }), { status: 422 })));
    await expect(addMcpServer("a", "https://x.test/mcp", "team")).rejects.not.toBeInstanceOf(OAuthClientRequiredError);
  });

  it("sends the OAuth app and no return path on request", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ server: { name: "slack" }, authorizationUrl: "https://p.test/a" })));
    vi.stubGlobal("fetch", fetch);
    await addMcpServer("a", "https://slack.test/mcp", "team", undefined, undefined, { clientId: "cid-1", clientSecret: "shh-1" });
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toEqual({ url: "https://slack.test/mcp", credentialScope: "team", oauth: { clientId: "cid-1", clientSecret: "shh-1" } });
  });
});

it("reads failed attempts next to the server rows of the status", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
    servers: [{ name: "slack", url: "https://slack.test/mcp", auth: "oauth", state: "disconnected" }],
    failedAttempts: [{ url: "https://slack.test/mcp", kind: "client", at: 5 }],
  }))));
  expect(await fetchMcpOAuthStatus("a", "team")).toEqual({
    servers: [{ name: "slack", url: "https://slack.test/mcp", auth: "oauth", state: "disconnected" }],
    failedAttempts: [{ url: "https://slack.test/mcp", kind: "client", at: 5 }],
  });
});

it("reads no failed attempts from an older extension", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ servers: [] }))));
  expect((await fetchMcpOAuthStatus("a", "team")).failedAttempts).toEqual([]);
});
