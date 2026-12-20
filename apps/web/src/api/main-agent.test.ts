import { afterEach, expect, it, vi } from "vitest";
import { fetchMainAgentOptions } from "./main-agent";

afterEach(() => vi.unstubAllGlobals());

it("offers only agents of this gateway as main-agent choices", async () => {
  const preference = { mainAgentId: null, accessible: false, pickerDismissedAt: null };
  const agents = [
    { id: "pif", name: "Pif" },
    { id: "dale@mac-studio", name: "Dale", gateway: "mac-studio" },
    { id: "iris", name: "Iris" },
  ];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).endsWith("/me/main-agent") ? preference : agents), {
    headers: { "content-type": "application/json" },
  })));

  const options = await fetchMainAgentOptions();

  expect(options.agents.map((agent) => agent.name)).toEqual(["Pif", "Iris"]);
  expect(options.preference).toEqual(preference);
});
