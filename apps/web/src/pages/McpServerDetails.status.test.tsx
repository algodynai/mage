// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { render } from "solid-js/web";
import { createStore } from "solid-js/store";
import { getByRole, queryByRole } from "@testing-library/dom";
import { McpServerDetails } from "./McpServerDetails";
import { useRequester } from "../lib/requester";
import { createExtensionsView } from "../components/chat/extensions-view";

vi.mock("../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: { user: { id: "alice" } } }) }));
const route = createStore({ agentId: "fast-details", serverName: "docs" });
const json = (value: unknown) => new Response(JSON.stringify(value));
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const docs = { name: "docs", title: "Docs", type: "http", url: "https://docs.test/mcp", auth: "oauth", state: "disconnected", personalState: "connected", teamState: "disconnected", personalAccount: "alice@example.test", status: "pending", readOnly: true };
let dispose: (() => void) | undefined;
let toggleState: { checked: boolean; change: (next: boolean) => void } | undefined;
/** The settings view, with the properties that the Extensions panel gives it. */
function SettingsView() {
  const requester = useRequester(() => undefined);
  return <McpServerDetails panel={{
    get id() { return route[0].agentId; },
    get name() { return route[0].serverName; },
    gateway: undefined, agentName: "Pif", requester, view: createExtensionsView(), toggle: () => toggleState, onChanged: () => {},
  }} />;
}
const radio = (name: string) => getByRole(document.body, "radio", { name });
beforeEach(() => { toggleState = undefined; route[1]({ agentId: "fast-details", serverName: "docs" }); });
beforeEach(() => setCapabilitiesForTests({ multiUser: true }));
afterEach(resetCapabilitiesForTests);
afterEach(() => { dispose?.(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("shows a connected single-user MCP server without scope tabs or usage notes", async () => {
  setCapabilitiesForTests({ multiUser: false });
  vi.stubGlobal("fetch", () => Promise.resolve(json({
    servers: [{ ...docs, shared: true, enabled: true, teamState: "connected", teamAccount: "me@example.test" }],
    canConfigureTeam: true,
  })));
  toggleState = { checked: true, change: () => {} };
  dispose = render(() => <SettingsView />, document.body);
  await tick();
  await tick();

  expect(getByRole(document.body, "switch", { name: "Docs" })).toBeDefined();
  expect(getByRole(document.body, "button", { name: "Disconnect" })).toBeDefined();
  expect(document.body.textContent).toContain("me@example.test");
  expect(queryByRole(document.body, "radiogroup")).toBeNull();
  expect(document.body.textContent).not.toContain("Used by everyone on this agent");
});

it.each([
  { personalState: "connected", label: "Connected", reconnect: false },
  { personalState: "needs_reconnect", label: "Reconnect", reconnect: true },
])("paints a fast $personalState personal grant before live status and preserves it through an outage and retry", async ({ personalState, label, reconnect }) => {
  const configured = { ...docs, personalState };
  const paintedAtStatusStart: boolean[] = [];
  const live = Promise.withResolvers<Response>();
  const requests: string[] = [];
  let outcome: Response | Promise<Response> = live.promise;
  vi.stubGlobal("fetch", (input: string) => {
    requests.push(input);
    if (input === "/api/mcp/servers?agent=fast-details&live=0&server=docs") return Promise.resolve(json({ servers: [configured], canConfigureTeam: false }));
    if (input === "/api/mcp/servers?agent=fast-details&server=docs") {
      paintedAtStatusStart.push(!!queryByRole(document.body, "heading", { name: "Docs" }) && !!queryByRole(document.body, "button", { name: reconnect ? "Reconnect" : "Disconnect" }));
      return Promise.resolve(outcome);
    }
    throw new Error(`Unexpected request ${input}`);
  });
  dispose = render(() => <SettingsView />, document.body);
  await tick(); await tick();
  expect(getByRole(document.body, "heading", { name: "Docs" })).toBeTruthy();
  expect(radio("Just me").getAttribute("aria-checked")).toBe("true");
  expect(getByRole(document.body, "button", { name: "Disconnect" })).toBeTruthy();
  expect(!!queryByRole(document.body, "button", { name: "Reconnect" })).toBe(reconnect);
  if (!reconnect) expect(document.body.textContent).toContain("alice@example.test");
  expect(paintedAtStatusStart).toEqual([true]);
  expect(requests).toEqual(["/api/mcp/servers?agent=fast-details&live=0&server=docs", "/api/mcp/servers?agent=fast-details&server=docs"]);

  live.resolve(json({ servers: [{ ...configured, state: "unreachable", status: undefined }], canConfigureTeam: false }));
  await tick();
  expect(document.body.textContent).toContain("Unreachable");
  expect(getByRole(document.body, "button", { name: "Disconnect" })).toBeTruthy();
  expect(!!queryByRole(document.body, "button", { name: "Reconnect" })).toBe(reconnect);
  expect(radio("Just me").getAttribute("aria-checked")).toBe("true");
  expect(!!queryByRole(document.body, "button", { name: label === "Reconnect" ? "Reconnect" : "Disconnect" })).toBe(true);

  outcome = new Response("Unavailable", { status: 503 });
  getByRole(document.body, "button", { name: "Retry" }).click();
  await tick();
  expect(document.body.textContent).toContain("Failed to check status.");
  outcome = json({ servers: [{ ...configured, state: "connected", status: undefined }], canConfigureTeam: false });
  getByRole(document.body, "button", { name: "Retry" }).click();
  await tick();
  expect(document.body.textContent).not.toContain("Failed to check status.");
  expect(document.body.textContent).not.toContain("Unreachable");
  expect(queryByRole(document.body, "status")).toBeNull();
  expect(radio("Just me").getAttribute("aria-checked")).toBe("true");
  expect(!!queryByRole(document.body, "button", { name: label === "Reconnect" ? "Reconnect" : "Disconnect" })).toBe(true);
  expect(requests.filter((request) => request.includes("live=0"))).toHaveLength(1);
});

it("leaves a disabled shared server available for managers to enable without checking it on focus or OAuth return", async () => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", (input: string) => {
    requests.push(input);
    return Promise.resolve(json({ servers: [{ ...docs, shared: true, enabled: false }], canConfigureTeam: true }));
  });
  toggleState = { checked: false, change: () => {} };
  dispose = render(() => <SettingsView />, document.body);
  await tick(); await tick();
  expect(getByRole(document.body, "switch", { name: "Docs" })).toBeTruthy();
  expect(document.body.textContent).not.toContain("Checking…");
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new MessageEvent("message", { data: { type: "mage-oauth", extension: "mcp" } }));
  await tick();
  expect(requests).toEqual(["/api/mcp/servers?agent=fast-details&live=0&server=docs"]);
  expect(document.body.textContent).not.toContain("Checking…");
});

it("ignores older overlapping checks and resets the selected credential scope when navigating to another agent", async () => {
  const old = Promise.withResolvers<Response>();
  const newest = Promise.withResolvers<Response>();
  let checks = 0;
  vi.stubGlobal("fetch", (input: string) => {
    if (input === "/api/mcp/servers?agent=fast-details&live=0&server=docs") return Promise.resolve(json({ servers: [{ ...docs, personalState: "disconnected", teamState: "connected" }] }));
    if (input === "/api/mcp/servers?agent=fast-details&server=docs") return ++checks === 1 ? old.promise : newest.promise;
    if (input === "/api/mcp/servers?agent=other-agent&live=0&server=docs") return Promise.resolve(json({ servers: [{ ...docs, title: "Other Docs" }] }));
    if (input === "/api/mcp/servers?agent=other-agent&server=docs") return new Promise<Response>(() => {});
    throw new Error(`Unexpected request ${input}`);
  });
  dispose = render(() => <SettingsView />, document.body);
  await tick(); await tick();
  expect(radio("Whole team").getAttribute("aria-checked")).toBe("true");
  window.dispatchEvent(new Event("focus"));
  newest.resolve(json({ servers: [{ ...docs, state: "connected", status: undefined, personalState: "disconnected", teamState: "connected" }] }));
  await tick();
  old.resolve(json({ servers: [{ ...docs, state: "unreachable", status: undefined, title: "Old Docs" }] }));
  await tick();
  expect(document.body.textContent).not.toContain("Unreachable");
  expect(queryByRole(document.body, "heading", { name: "Old Docs" })).toBeNull();
  route[1]("agentId", "other-agent");
  await tick(); await tick();
  expect(getByRole(document.body, "heading", { name: "Other Docs" })).toBeTruthy();
  expect(radio("Just me").getAttribute("aria-checked")).toBe("true");
  expect(getByRole(document.body, "button", { name: "Disconnect" })).toBeTruthy();
});
