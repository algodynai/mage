// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { getByRole, queryByRole } from "@testing-library/dom";
import type { ExtensionCatalogEntry } from "../api/extensions";

const {
  fetchAgentExtensionsMock,
  useSessionMock,
  patchAgentExtensionMock,
} = vi.hoisted(() => ({
  patchAgentExtensionMock: vi.fn(),
  fetchAgentExtensionsMock: vi.fn(),
  useSessionMock: vi.fn(),
}));

vi.mock("../api/extensions", async () => {
  const actual =
    await vi.importActual<typeof import("../api/extensions")>(
      "../api/extensions"
    );
  return {
    ...actual,
    fetchAgentExtensions: fetchAgentExtensionsMock,
    patchAgentExtension: patchAgentExtensionMock,
  };
});

vi.mock("../auth/client", () => ({ useSession: useSessionMock }));

vi.mock("@solidjs/router", () => ({ useParams: () => ({}) }));

import { ExtensionDetails } from "./ExtensionDetails";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { useRequester } from "../lib/requester";
import { createExtensionsView } from "../components/chat/extensions-view";
import { createFakePopup } from "../remote-gateway.fixture";

function entry(
  partial: Partial<ExtensionCatalogEntry> = {}
): ExtensionCatalogEntry {
  return {
    id: "exa",
    displayName: "Exa",
    description: "Exa web search",
    builtIn: false,
    enabled: true,
    configured: true,
    missingConfig: [],
    configurable: true,
    managedAtRoot: false,
    configJsonSchema: null,
    requiredSecrets: [],
    advancedConfigFields: [],
    configValues: {},
    configRoutePath: null,
    oauth: null,
    tier: "toggle-only",
    ...partial,
  };
}

function setSession(role: string | null) {
  setCapabilitiesForTests({ multiUser: role !== null });
  useSessionMock.mockReturnValue(() => ({
    isPending: false,
    data: role ? { user: { role } } : { user: {} },
  }));
}

let container: HTMLElement;
let dispose: () => void;
let popup: ReturnType<typeof createFakePopup>;

/** The settings view, with the properties that the Extensions panel gives it. */
function SettingsView(props: { agentId: string; extensionId: string }) {
  const requester = useRequester(() => undefined);
  return <ExtensionDetails extensionId={props.extensionId} requester={requester} panel={{
    id: props.agentId, gateway: undefined, view: createExtensionsView(),
    notAdded: () => false, toggle: () => undefined, onChanged: () => {},
  }} />;
}

async function mount(agentId: string, extensionId: string) {
  dispose = render(() => <SettingsView agentId={agentId} extensionId={extensionId} />, container);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}
/** The address that the sign-in popup opened, without the origin. */
const signInUrl = () => {
  if (!popup.location.href) return "";
  const url = new URL(popup.location.href);
  return url.pathname + url.search;
};
const heading = () => getByRole(container, "heading", { level: 3 }).textContent;
const extensionSwitch = (name: string) => getByRole(container, "switch", { name }) as HTMLButtonElement;

beforeEach(() => {
  popup = createFakePopup();
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  fetchAgentExtensionsMock.mockReset();
  patchAgentExtensionMock.mockReset();
  useSessionMock.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  dispose?.();
  resetCapabilitiesForTests();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ExtensionDetails", () => {
  it("renders the extension name and description", async () => {
    setSession("admin");
    fetchAgentExtensionsMock.mockResolvedValue([entry()]);
    await mount("scribe", "exa");

    expect(fetchAgentExtensionsMock).toHaveBeenCalledWith("scribe", undefined);
    expect(heading()).toBe("Exa");
    expect(container.textContent).toContain("Exa web search");
  });

  it("shows a not-found message when the extension id is unknown", async () => {
    setSession("admin");
    fetchAgentExtensionsMock.mockResolvedValue([entry()]);
    await mount("scribe", "ghost");

    expect(container.textContent).toContain("Extension not found");
  });

  it("allows a non-admin to view an accessible team agent extension", async () => {
    setSession("user");
    fetchAgentExtensionsMock.mockResolvedValue([entry()]);
    await mount("scribe", "exa");

    expect(heading()).toBe("Exa");
  });

  it("renders auto-form settings inline, with no extra Configure step", async () => {
    setSession("admin");
    fetchAgentExtensionsMock.mockResolvedValue([entry({
      tier: "auto-form",
      configJsonSchema: { type: "object", properties: { apiKey: { type: "string" } } },
      requiredSecrets: ["apiKey"],
    })]);
    await mount("scribe", "exa");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(heading()).toBe("Exa");
    expect(container.querySelector("#ext-field-apiKey")).not.toBeNull();
    expect(queryByRole(container, "link")).toBeNull();
    expect(getByRole(container, "button", { name: "Save" })).toBeTruthy();
  });

  it("describes removing a saved API key without team wording on a single-user gateway", async () => {
    setSession(null);
    fetchAgentExtensionsMock.mockResolvedValue([entry({
      tier: "auto-form",
      configJsonSchema: { type: "object", properties: { apiKey: { type: "string" } } },
      requiredSecrets: ["apiKey"],
      configValues: { apiKey: "********" },
    })]);
    await mount("scribe", "exa");

    getByRole(container, "button", { name: "Remove API key" }).click();
    expect(getByRole(container, "alertdialog").textContent).toContain("Remove the API key saved on this agent?");
    expect(container.textContent).not.toContain("Shared with the whole team.");
  });

  it("shows Connected when the OAuth grant contains every required scope", async () => {
    setSession("admin");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          state: "connected",
          connected: true,
          provider: "google",
          scopes: ["gmail.modify", "userinfo.email"],
        }),
      })
    );
    fetchAgentExtensionsMock.mockResolvedValue([
      entry({
        oauth: {
          provider: "google",
          scopes: ["gmail.modify", "userinfo.email"],
        },
      }),
    ]);
    await mount("scribe", "exa");

    getByRole(container, "radio", { name: "Whole team" }).click();
    await vi.waitFor(() => expect(container.querySelector(".ext-account-state")?.textContent).toBe("Connected"));
    vi.unstubAllGlobals();
  });

  describe("connecting turns the extension on", () => {
    const connectedFetch = () =>
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ state: "connected", connected: true, provider: "google", scopes: ["gmail.modify"] }),
      });
    const gmail = () =>
      entry({
        id: "gmail",
        displayName: "Gmail",
        enabled: false,
        tier: "auto-form",
        personalConfigValues: { label: "work" },
        oauth: { provider: "google", scopes: ["gmail.modify"] },
      });
    afterEach(() => {
      resetCapabilitiesForTests();
      vi.unstubAllGlobals();
    });

    it("enables through personal scope so any member can, keeping their overrides", async () => {
      setSession("user");
      setCapabilitiesForTests({ multiUser: true, user: { id: "u1", role: "user" } } as never);
      vi.stubGlobal("fetch", connectedFetch());
      fetchAgentExtensionsMock.mockResolvedValue([gmail()]);
      patchAgentExtensionMock.mockResolvedValue([{ ...gmail(), enabled: true }]);
      await mount("scribe", "gmail");
      await vi.waitFor(() =>
        expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "gmail", {
          credentialScope: "personal",
          config: { label: "work" },
        }, undefined)
      );
    });

    it("enables directly in single-user mode", async () => {
      setSession(null);
      setCapabilitiesForTests({ multiUser: false, user: undefined });
      vi.stubGlobal("fetch", connectedFetch());
      fetchAgentExtensionsMock.mockResolvedValue([gmail()]);
      patchAgentExtensionMock.mockResolvedValue([{ ...gmail(), enabled: true }]);
      await mount("scribe", "gmail");
      await vi.waitFor(() => expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "gmail", { enabled: true }, undefined));
    });
  });

  it("renders OAuth grant state and includes required scopes in authorize URL", async () => {
    setSession("admin");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        state: "connected",
        connected: true,
        provider: "google",
        account: "user@example.com",
        scopes: ["openid"],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    fetchAgentExtensionsMock.mockResolvedValue([
      entry({
        id: "gmail",
        displayName: "Gmail",
        oauth: {
          provider: "google",
          scopes: ["gmail.modify", "userinfo.email"],
        },
      }),
    ]);
    await mount("scribe", "gmail");

    expect(container.textContent).toContain("Access not granted");
    getByRole(container, "button", { name: "Grant Gmail access" }).click();
    await vi.waitFor(() => expect(signInUrl()).toBe(
      "/api/oauth/google/authorize?agent=scribe&scopes=gmail.modify%2Cuserinfo.email&scope=personal"
    ));
  });

  it.each([true, undefined])("enables a toggle-only extension with canConfigureTeam=%s", async (canConfigureTeam) => {
    setSession("admin");
    fetchAgentExtensionsMock.mockResolvedValue([
      entry({ tier: "toggle-only", enabled: false, canConfigureTeam }),
    ]);
    patchAgentExtensionMock.mockResolvedValue([
      entry({ tier: "toggle-only", enabled: true }),
    ]);
    await mount("scribe", "exa");

    const toggle = extensionSwitch("Exa");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.disabled).toBe(false);
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "exa", {
      enabled: true,
    }, undefined);
    expect(extensionSwitch("Exa").getAttribute("aria-checked")).toBe("true");
  });

  it.each([false, true])("locks the team toggle for a non-manager when enabled=%s", async (enabled) => {
    setSession("user");
    fetchAgentExtensionsMock.mockResolvedValue([entry({ tier: "toggle-only", enabled, canConfigureTeam: false })]);
    await mount("scribe", "exa");

    const toggle = extensionSwitch("Exa");
    expect(toggle.getAttribute("aria-checked")).toBe(String(enabled));
    expect(toggle.disabled).toBe(true);
    expect(toggle.parentElement?.getAttribute("aria-label")).toBe("Ask an agent manager");
    toggle.click();
    expect(patchAgentExtensionMock).not.toHaveBeenCalled();
  });

  it("locks the toggle for root-managed extensions", async () => {
    setSession("admin");
    fetchAgentExtensionsMock.mockResolvedValue([
      entry({ tier: "toggle-only", managedAtRoot: true }),
    ]);
    await mount("scribe", "exa");

    expect(extensionSwitch("Exa").disabled).toBe(true);
  });

  describe("OAuth extension write setting per scope", () => {
    const driveEntry = (partial: Partial<ExtensionCatalogEntry> = {}) => entry({
      id: "drive", displayName: "Google Drive", tier: "auto-form",
      configJsonSchema: { type: "object", properties: { allowWrite: { type: "boolean", title: "Enable creating and writing files" } } },
      configValues: { allowWrite: false }, personalConfigValues: {}, canConfigureTeam: false,
      oauth: { provider: "google", scopes: ["drive.readonly"], personalScopes: ["drive.readonly"] },
      ...partial,
    });
    const writeEntry = (scope: "personal" | "team", canConfigureTeam: boolean) => driveEntry({
      canConfigureTeam,
      ...(scope === "personal"
        ? { personalConfigValues: { allowWrite: true }, oauth: { provider: "google", scopes: ["drive.readonly"], personalScopes: ["drive.readonly", "drive.file", "spreadsheets"] } }
        : { configValues: { allowWrite: true }, oauth: { provider: "google", scopes: ["drive.readonly", "drive.file", "spreadsheets"], personalScopes: ["drive.readonly"] } }),
    });
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const writeSwitch = () => getByRole(container, "switch", { name: /writing files/i }) as HTMLButtonElement;
    const isOn = () => writeSwitch().getAttribute("aria-checked") === "true";
    const tab = (scope: "personal" | "team") => getByRole(container, "radio", { name: scope === "team" ? "Whole team" : "Just me" }) as HTMLButtonElement;
    const connectButton = () => getByRole(container, "button", { name: "Connect Google Drive" }) as HTMLButtonElement;
    beforeEach(() => {
      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ connected: false, provider: "google" }) })));
    });
    it("renders the write setting below the account section with no Save button", async () => {
      setSession("user");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry()]);
      await mount("scribe", "drive");
      await flush();
      expect(container.querySelector(".ext-account")!.compareDocumentPosition(writeSwitch()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(container.querySelector(".ext-config-panel")).toBeNull();
      expect(queryByRole(container, "button", { name: "Save" })).toBeNull();
    });

    it("saves the Whole team setting immediately for an admin", async () => {
      setSession("admin");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry({ canConfigureTeam: true })]);
      patchAgentExtensionMock.mockResolvedValue([writeEntry("team", true)]);
      await mount("scribe", "drive");
      await flush();
      tab("team").click();
      await flush();
      writeSwitch().click();
      await flush();
      expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "drive", expect.objectContaining({ credentialScope: "team", config: { allowWrite: true } }), undefined);
    });

    it("writes team settings without showing credential tabs on a single-user gateway", async () => {
      setSession(null);
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry({ canConfigureTeam: true })]);
      patchAgentExtensionMock.mockResolvedValue([writeEntry("team", true)]);
      await mount("scribe", "drive");
      await flush();
      expect(queryByRole(container, "radiogroup", { name: "Credentials for" })).toBeNull();
      writeSwitch().click();
      await flush();
      expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "drive", expect.objectContaining({ credentialScope: "team" }), undefined);
    });

    it("shows an inline error when the immediate save fails", async () => {
      setSession("user");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry()]);
      patchAgentExtensionMock.mockRejectedValue(new Error("Failed to update extension"));
      await mount("scribe", "drive");
      await flush();
      writeSwitch().click();
      await flush();
      expect(container.textContent).toContain("Failed to update extension");
    });

    it("lets a non-admin edit and save the Just me setting, then connect with its scopes without reload", async () => {
      setSession("user");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry()]);
      patchAgentExtensionMock.mockResolvedValue([writeEntry("personal", false)]);
      await mount("scribe", "drive");
      await flush();
      expect(writeSwitch().disabled).toBe(false);
      writeSwitch().click();
      await flush();
      expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "drive", expect.objectContaining({ credentialScope: "personal", config: { allowWrite: true } }), undefined);
      expect(isOn()).toBe(true);
      connectButton().click();
      await vi.waitFor(() => expect(signInUrl()).toContain("scope=personal"));
      expect(signInUrl()).toContain("drive.file");
      expect(signInUrl()).toContain("spreadsheets");
    });

    it("keeps Whole team read-only for a non-admin and uses team scopes there", async () => {
      setSession("user");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry({ configValues: { allowWrite: true }, oauth: { provider: "google", scopes: ["drive.readonly", "drive.file"], personalScopes: ["drive.readonly"] } })]);
      await mount("scribe", "drive");
      await flush();
      tab("team").click();
      await flush();
      expect(writeSwitch().disabled).toBe(true);
      expect(isOn()).toBe(true);
      expect(container.textContent).toContain("These settings are managed by an admin.");
      expect(queryByRole(container, "button", { name: "Save" })).toBeNull();
      tab("personal").click();
      await flush();
      expect(isOn()).toBe(false);
      expect(writeSwitch().disabled).toBe(false);
      connectButton().click();
      await vi.waitFor(() => expect(signInUrl()).toContain("scope=personal"));
      expect(signInUrl()).not.toContain("drive.file");
    });

    it("saves the ticked Just me setting when Connect is clicked, then signs in with the new scopes", async () => {
      setSession("user");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry()]);
      patchAgentExtensionMock.mockResolvedValue([writeEntry("personal", false)]);
      await mount("scribe", "drive");
      await flush();
      writeSwitch().click();
      connectButton().click();
      expect(popup.location.href).toBe("");
      await vi.waitFor(() => expect(signInUrl()).toContain("scope=personal"));
      expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "drive", expect.objectContaining({ credentialScope: "personal", config: { allowWrite: true } }), undefined);
      expect(signInUrl()).toContain("drive.file");
      expect(signInUrl()).toContain("spreadsheets");
    });

    it("saves the ticked Whole team setting for an admin on Connect and uses the team scopes", async () => {
      setSession("admin");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry({ canConfigureTeam: true })]);
      patchAgentExtensionMock.mockResolvedValue([writeEntry("team", true)]);
      await mount("scribe", "drive");
      await flush();
      tab("team").click();
      await flush();
      writeSwitch().click();
      connectButton().click();
      await vi.waitFor(() => expect(signInUrl()).toContain("scope=team"));
      expect(patchAgentExtensionMock).toHaveBeenCalledWith("scribe", "drive", expect.objectContaining({ credentialScope: "team", config: { allowWrite: true } }), undefined);
      expect(signInUrl()).toContain("drive.file");
    });

    it("opens no sign-in page and shows the error when saving on Connect fails", async () => {
      setSession("user");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry()]);
      patchAgentExtensionMock.mockRejectedValue(new Error("Failed to update extension"));
      await mount("scribe", "drive");
      await flush();
      writeSwitch().click();
      connectButton().click();
      await flush();
      await flush();
      expect(popup.location.href).toBe("");
      expect(container.textContent).toContain("Failed to update extension");
    });

    it("ends the sign-in when the tab changes while saving on Connect, so no other scopes are sent", async () => {
      setSession("admin");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry({ canConfigureTeam: true })]);
      let resolvePatch!: (value: ExtensionCatalogEntry[]) => void;
      patchAgentExtensionMock.mockReturnValue(new Promise((resolve) => { resolvePatch = resolve; }));
      await mount("scribe", "drive");
      await flush();
      writeSwitch().click();
      connectButton().click();
      await flush();
      tab("team").click();
      resolvePatch([writeEntry("personal", true)]);
      await flush();
      expect(popup.closed).toBe(true);
      expect(popup.location.href).toBe("");
    });

    it("does not save on Connect when the checkbox is unchanged", async () => {
      setSession("user");
      fetchAgentExtensionsMock.mockResolvedValue([driveEntry()]);
      await mount("scribe", "drive");
      await flush();
      connectButton().click();
      await vi.waitFor(() => expect(signInUrl()).toBe("/api/oauth/google/authorize?agent=scribe&scopes=drive.readonly&scope=personal"));
      expect(patchAgentExtensionMock).not.toHaveBeenCalled();
    });
  });
});
