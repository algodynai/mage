// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { fireEvent, getByLabelText, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { mountExtensionsPanel } from "./ExtensionSettings.test-harness";
import type { Requester } from "../../lib/requester";

const requester: Requester = {
  gateway: "studio", ready: true, unknown: false, multiUser: false,
  localClis: false, enableCronMonitoring: false, retry: () => undefined,
  isStaff: false, isSuperadmin: false, isExtensionEnabled: () => false,
};
const exa = {
  id: "exa", displayName: "Exa", description: "Search the web", enabled: true, configured: true, tier: "auto-form",
  configValues: {}, requiredSecrets: ["apiKey"],
  configJsonSchema: { type: "object", properties: { apiKey: { type: "string", title: "API key" }, region: { type: "string" } } },
};
let dispose: (() => void) | undefined;
let root: HTMLElement;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** A gateway with `entry` as its only extension. Writes are recorded, and they change the list. */
function mount(entry: Record<string, unknown> = exa, who: Requester = requester) {
  const writes: [string, string, unknown][] = [];
  let current = entry;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      writes.push(["PATCH", path, body]);
      current = { ...current, enabled: body.enabled ?? current.enabled, configured: true, configValues: { apiKey: "$env:EXA", ...body.config } };
      return Response.json({ extensions: [current] });
    }
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.endsWith("/connections")) return Response.json({ connections: [{ kind: "extension", id: "exa", name: "exa", team: true, personal: false }] });
    return Response.json({ extensions: [current] });
  });
  root = document.createElement("div");
  document.body.append(root);
  dispose = mountExtensionsPanel(root, who);
  return writes;
}
const find = <T,>(read: () => T) => waitFor(read);
const openRow = async () => fireEvent.click(await find(() => getByRole(root, "button", { name: "Configure Exa" })));
const backButton = (name = "Extensions") => getByRole(root.querySelector("header")!, "button", { name });

test("a row opens its settings in place, and Back returns to the row and tab", async () => {
  mount();
  fireEvent.click(await find(() => getByRole(root, "switch", { name: "Exa" })));
  expect(queryByRole(root, "heading", { name: "Exa" })).toBeNull();
  await openRow();
  const name = await find(() => getByRole(root, "heading", { name: "Exa" }));
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(queryByRole(root, "tablist", { name: "Show" })).toBeNull();
  expect(root.textContent).toContain("Search the web");
  fireEvent.click(backButton());
  await waitFor(() => expect(document.activeElement).toBe(getByRole(root, "button", { name: "Configure Exa" })));

  fireEvent.click(getByRole(root, "tab", { name: "Connections" }));
  await openRow();
  await find(() => getByRole(root, "heading", { name: "Exa" }));
  fireEvent.keyDown(getByRole(root, "heading", { name: "Exa" }), { key: "Escape" });
  expect(getByRole(root, "tab", { name: "Connections" }).getAttribute("aria-selected")).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(getByRole(root, "button", { name: "Configure Exa" })));
});

test("Save sends the changed settings to the gateway of the agent, and Discard restores them", async () => {
  const writes = mount({ ...exa, configValues: { apiKey: "$env:EXA", region: "eu" } });
  await openRow();
  const region = await find(() => getByLabelText(root, "Region") as HTMLInputElement);
  const save = () => getByRole(root, "button", { name: "Save" });
  const discard = () => getByRole(root, "button", { name: "Discard" });
  expect([save().hasAttribute("disabled"), discard().hasAttribute("disabled")]).toEqual([true, true]);
  fireEvent.input(region, { target: { value: "us" } });
  fireEvent.click(discard());
  expect(region.value).toBe("eu");
  expect(save().hasAttribute("disabled")).toBe(true);
  fireEvent.input(region, { target: { value: "us" } });
  fireEvent.click(save());
  await waitFor(() => expect(root.textContent).toContain("Saved"));
  expect(writes).toEqual([["PATCH", "/api/relay/gateways/studio/api/agents/pif/extensions/exa", { enabled: true, config: { region: "us" }, secrets: {} }]]);
  expect(save().hasAttribute("disabled")).toBe(true);
  fireEvent.click(backButton());
});

test("a typed API key asks before Back, and Discard asks once", async () => {
  mount();
  await openRow();
  const key = await find(() => getByLabelText(root, /^API key/) as HTMLInputElement);
  fireEvent.input(key, { target: { value: "secret-1" } });
  const prompt = () => within(getByRole(document.body, "alertdialog", { name: "Discard unsaved changes?" }));
  fireEvent.click(backButton());
  fireEvent.click(prompt().getByRole("button", { name: "Keep editing" }));
  expect((getByLabelText(root, /^API key/) as HTMLInputElement).value).toBe("secret-1");
  fireEvent.keyDown(getByLabelText(root, /^API key/), { key: "Escape" });
  fireEvent.click(prompt().getByRole("button", { name: "Discard" }));
  await find(() => getByRole(root, "button", { name: "Configure Exa" }));
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
});

test("an extension with only optional fields can be added without a change", async () => {
  const writes = mount({ ...exa, enabled: false, configured: false, requiredSecrets: [], configJsonSchema: { type: "object", properties: { region: { type: "string" } } } });
  fireEvent.click(await find(() => getByRole(root, "button", { name: "Add Exa" })));
  await find(() => getByRole(root, "heading", { name: "Exa" }));
  fireEvent.click(await find(() => getByRole(root, "button", { name: "Save" })));
  await waitFor(() => expect(writes).toEqual([["PATCH", "/api/relay/gateways/studio/api/agents/pif/extensions/exa", { enabled: true, config: {}, secrets: {} }]]));
  fireEvent.click(await find(() => getByRole(root, "button", { name: "Done" })));
  await find(() => getByRole(root, "switch", { name: "Exa" }));
});

test("a member without team rights reads team settings and gets no Save", async () => {
  mount({ ...exa, canConfigureTeam: false, personalSecretFields: [], configValues: { apiKey: "$env:EXA", region: "eu" } },
    { ...requester, multiUser: true, user: { id: "lea" } as Requester["user"] });
  await openRow();
  fireEvent.click(await find(() => getByRole(root, "radio", { name: "Whole team" })));
  await waitFor(() => expect((getByLabelText(root, "Region") as HTMLInputElement).disabled).toBe(true));
  expect(queryByRole(root, "button", { name: "Save" })).toBeNull();
});

test("switching Just me / Whole team with a typed key asks first", async () => {
  mount({ ...exa, personalSecretFields: [] }, { ...requester, multiUser: true, user: { id: "lea" } as Requester["user"] });
  await openRow();
  const key = await find(() => getByLabelText(root, /^API key/) as HTMLInputElement);
  const picked = () => getByRole(root, "radio", { checked: true }).textContent;
  const before = picked();
  const other = before === "Just me" ? "Whole team" : "Just me";
  fireEvent.input(key, { target: { value: "secret-1" } });
  fireEvent.click(getByRole(root, "radio", { name: other }));
  const prompt = () => within(getByRole(document.body, "alertdialog", { name: "Discard unsaved changes?" }));
  fireEvent.click(prompt().getByRole("button", { name: "Keep editing" }));
  expect(picked()).toBe(before);
  fireEvent.click(getByRole(root, "radio", { name: other }));
  fireEvent.click(prompt().getByRole("button", { name: "Discard" }));
  expect(picked()).toBe(other);
});

test("an account sign-in connects in a popup and disconnects without leaving the panel", async () => {
  let connected = false;
  const linear = { id: "linear", displayName: "Linear", description: "Issues", enabled: true, configured: true, tier: "toggle-only",
    configValues: {}, oauth: { provider: "linear", scopes: ["read"] }, oauthConnected: true };
  const calls: string[] = [];
  const open = vi.fn(() => ({ closed: false, close() {}, location: { href: "" }, focus() {} }));
  vi.stubGlobal("open", open);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path.endsWith("/top-extensions")) return Response.json({ extensions: [], mcp: [], system: { extensions: [], mcp: [] } });
    if (path.includes("disconnect") || init?.method === "DELETE") { connected = false; return Response.json({ ok: true }); }
    if (path.includes("oauth")) return Response.json({ connected, state: connected ? "connected" : "disconnected", account: connected ? "lea@example.test" : undefined, scopes: connected ? ["read"] : [], url: "https://provider.example/authorize" });
    return Response.json({ extensions: [linear] });
  });
  root = document.createElement("div");
  document.body.append(root);
  dispose = mountExtensionsPanel(root, requester);
  fireEvent.click(await find(() => getByRole(root, "button", { name: "Configure Linear" })));
  await find(() => expect(root.textContent).toContain("No account connected"));
  expect(queryByRole(root, "switch")).toBeNull();
  fireEvent.click(getByRole(root, "button", { name: "Connect Linear" }));
  expect(open).toHaveBeenCalled();
  await find(() => getByRole(root, "button", { name: "Cancel" }));
  fireEvent.click(getByRole(root, "button", { name: "Cancel" }));
  connected = true;
  window.dispatchEvent(new Event("focus"));
  await find(() => expect(root.textContent).toContain("lea@example.test"));
  expect(root.textContent).toContain("Connected");
  expect(queryByRole(root, "button", { name: "Refresh" })).toBeNull();
  fireEvent.click(getByRole(root, "button", { name: "Disconnect" }));
  await find(() => expect(root.textContent).toContain("No account connected"));
});

/** Reads of the extension list fail after the first write. */
function failReadsAfterWrite() {
  const gateway = fetch;
  let written = false;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "PATCH") written = true;
    else if (written && path.endsWith("/extensions")) return new Response(null, { status: 503 });
    return gateway(path, init);
  });
}

test("a failed read after the switch keeps the typed key", async () => {
  mount({ ...exa, tier: "auto-form", teamOnly: true });
  failReadsAfterWrite();
  await openRow();
  fireEvent.input(await find(() => getByLabelText(root, /^API key/)), { target: { value: "secret-1" } });
  fireEvent.click(getByRole(root, "switch", { name: "Exa" }));
  await find(() => getByRole(root, "button", { name: "Try again" }));
  expect((getByLabelText(root, /^API key/) as HTMLInputElement).value).toBe("secret-1");
});

test("Save is off after an extension is added, also when the list cannot be read again", async () => {
  mount({ ...exa, enabled: false, configured: false, requiredSecrets: [], configJsonSchema: { type: "object", properties: { region: { type: "string" } } } });
  failReadsAfterWrite();
  fireEvent.click(await find(() => getByRole(root, "button", { name: "Add Exa" })));
  fireEvent.click(await find(() => getByRole(root, "button", { name: "Save" })));
  await find(() => expect(root.textContent).toContain("Saved"));
  expect(getByRole(root, "button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
});
