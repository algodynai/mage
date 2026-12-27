// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Suspense, type JSX } from "solid-js";
import { MemoryRouter, Route } from "@solidjs/router";
import { createFakeGateways, relayPrefix } from "./remote-gateway.fixture";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "./lib/capabilities";
import { createSettingsViewHost } from "./remote-configuration.settings-view.testing";
import type { ExtensionCatalogEntry } from "./api/extensions";

vi.mock("./components/LeftNavShell", () => ({ LeftNavShell: (props: { children?: JSX.Element }) => <div>{props.children}</div> }));
vi.mock("./auth/client", () => ({ useSession: () => () => ({ isPending: false, data: null }) }));

const east = relayPrefix("east");
const agent = "assistant%40east";

const caps = (overrides: Record<string, unknown> = {}) => ({
  version: 2, extensions: { scheduler: true }, agents: ["assistant"], multiUser: true, enableCronMonitoring: true,
  user: { id: "remote-alice", name: "Alice", email: "alice@example.test", role: "admin" }, ...overrides,
});
const webhooksEntry = (): ExtensionCatalogEntry => ({
  id: "webhooks", displayName: "Webhooks", description: "Inbound webhooks", builtIn: true, enabled: false, configured: false,
  missingConfig: [], configurable: true, managedAtRoot: false, configJsonSchema: null, requiredSecrets: [], advancedConfigFields: [],
  configValues: {}, configRoutePath: "/agents/assistant/extensions/webhooks", oauth: null, tier: "bespoke-route",
});

let gateways: ReturnType<typeof createFakeGateways>;
let container: HTMLElement;
let dispose: (() => void) | undefined;
const text = () => container.textContent ?? "";
const button = (name: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim().startsWith(name));
const link = (name: string) => Array.from(container.querySelectorAll<HTMLAnchorElement>("a")).find((item) => item.textContent?.includes(name));
const nonReads = () => gateways.requests.filter((request) => request.method !== "GET");

/** Opens the settings view in the panel. */
function open(agentId: string, id = "webhooks") {
  const settings = createSettingsViewHost();
  settings.show({ kind: "extension", agentId, id });
  dispose = render(() => (
    <MemoryRouter root={(props: { children?: JSX.Element }) => <Suspense>{props.children}</Suspense>}>
      <Route path="*" component={settings.SettingsViewHost} />
    </MemoryRouter>
  ), container);
}

beforeEach(() => {
  localStorage.clear();
  setCapabilitiesForTests({ extensions: { webhooks: true }, multiUser: false });
  gateways = createFakeGateways();
  gateways.on("GET", "/api/agents", { json: [
    { id: "assistant", name: "Local Assistant" },
    { id: "assistant@east", name: "East Assistant", gateway: "east" },
  ] });
  gateways.on("GET", `${east}/api/capabilities`, { json: caps() });
  gateways.on("GET", `${east}/api/agents/${agent}/extensions`, { json: { extensions: [webhooksEntry()] } });
  gateways.on("GET", `${east}/api/agents/${agent}/webhooks`, { json: [] });
  vi.stubGlobal("fetch", gateways.fetchMock);
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetCapabilitiesForTests();
});

describe("Webhooks settings of a remote agent", () => {
  it("shows an unavailable state, with no link to the same closed route, when the remote does not load Webhooks", async () => {
    // The local gateway loads Webhooks. Only the remote capabilities decide for the remote agent.
    open("assistant@east");
    await vi.waitFor(() => expect(text()).toContain("not available"));
    expect(link("Configure")).toBeUndefined();
    expect(container.querySelector('a[href*="/extensions/webhooks"]')).toBeNull();
    expect(gateways.log().some((entry) => entry.includes("/webhooks"))).toBe(false);
    // The view enables nothing as a side effect.
    expect(nonReads()).toEqual([]);
    expect(gateways.localConfigurationRequests()).toEqual([]);
  });

  it("shows Retry when the remote capabilities fail, and clears the failure after a read that works", async () => {
    let failing = true;
    gateways.on("GET", `${east}/api/capabilities`, () => failing ? { status: 502, json: { error: "gateway_offline" } } : { json: caps({ extensions: { webhooks: true } }) });
    open("assistant@east");
    await vi.waitFor(() => expect(button("Retry")).toBeDefined());
    expect(link("Configure")).toBeUndefined();
    expect(gateways.log().some((entry) => entry.includes("/webhooks"))).toBe(false);
    failing = false;
    button("Retry")!.click();
    await vi.waitFor(() => expect(text()).not.toContain("Unable to read"));
    expect(text()).toContain("Webhooks");
    expect(text()).not.toContain("not available");
    expect(nonReads()).toEqual([]);
  });

  it("shows no unavailable state when the remote loads Webhooks and the local gateway does not", async () => {
    setCapabilitiesForTests({ extensions: {}, multiUser: false });
    gateways.on("GET", `${east}/api/capabilities`, { json: caps({ extensions: { webhooks: true } }) });
    open("assistant@east");
    await vi.waitFor(() => expect(gateways.log()).toContain(`GET ${east}/api/capabilities`));
    await vi.waitFor(() => expect(text()).toContain("Inbound webhooks"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(text()).not.toContain("not available");
    expect(gateways.localConfigurationRequests()).toEqual([]);
  });

  it("shows an unavailable state for a local agent when the local gateway does not load Webhooks", async () => {
    setCapabilitiesForTests({ extensions: {}, multiUser: false });
    gateways.on("GET", "/api/agents/assistant/extensions", { json: { extensions: [webhooksEntry()] } });
    open("assistant");
    await vi.waitFor(() => expect(text()).toContain("not available"));
    expect(link("Configure")).toBeUndefined();
  });

});
