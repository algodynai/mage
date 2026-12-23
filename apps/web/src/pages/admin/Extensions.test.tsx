// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Suspense } from "solid-js";
import { getByRole, queryByRole, queryByText } from "@testing-library/dom";

const m = vi.hoisted(() => ({ fetchAdminTopExtensions: vi.fn(), saveTopExtensions: vi.fn(), tab: undefined as string | undefined, role: undefined as string | undefined }));
vi.mock("../../api/top-extensions", () => m);
vi.mock("@solidjs/router", () => ({
  A: (props: Record<string, unknown>) => <a {...props} />,
  useLocation: () => ({ pathname: "/admin/extensions", search: "" }),
  useParams: () => ({ tab: m.tab }),
  useSearchParams: () => [{}, vi.fn()],
}));
vi.mock("../../auth/client", () => ({ useSession: () => () => ({ isPending: false, data: m.role ? { user: { id: "s", role: m.role } } : null }) }));
vi.mock("../../api/gateway", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../api/gateway")>()), fetchGatewayList: vi.fn().mockResolvedValue({ state: "unavailable" }) }));

const { default: AdminExtensionsPage } = await import("./Extensions");
const { setCapabilitiesForTests, resetCapabilitiesForTests } = await import("../../lib/capabilities");

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("AdminExtensionsPage", () => {
  let dispose: () => void;
  afterEach(() => {
    dispose?.();
    document.body.innerHTML = "";
    vi.clearAllMocks();
    m.tab = undefined;
    m.role = undefined;
    resetCapabilitiesForTests();
  });

  const mountWith = async (capabilities: Record<string, unknown>) => {
    setCapabilitiesForTests(capabilities as never);
    m.fetchAdminTopExtensions.mockResolvedValue({
      extensions: [],
      mcp: [],
      system: { extensions: [], mcp: [] },
      candidates: {
        extensions: [
          { id: "exa", displayName: "Exa", description: "", iconDataUri: "data:image/svg+xml;base64,AAAA" },
          { id: "plain", displayName: "Plain", description: "", builtIn: false },
        ],
        mcp: [
          { url: "https://mcp.linear.app/mcp", displayName: "linear", agentCount: 1, iconUrl: "https://linear.app/icon.png" },
          { url: "https://o.test/mcp", displayName: "other", agentCount: 1 },
        ],
      },
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <AdminExtensionsPage />, container);
    await flush();
    return container;
  };

  it("opens the Visibility tab from its URL and groups candidates by origin", async () => {
    m.role = "superadmin";
    m.tab = "visibility";
    const container = await mountWith({ multiUser: true });
    expect(getByRole(container, "tab", { name: "Visibility", selected: true })).toBeTruthy();
    expect(getByRole(container, "tab", { name: "Catalog", selected: false })).toBeTruthy();
    const builtIn = getByRole(container, "region", { name: "Built in" });
    const external = getByRole(container, "region", { name: "Installed from the catalog" });
    expect(getByRole(builtIn, "heading").textContent).toMatch(/Built in\s*1/);
    expect(getByRole(external, "heading").textContent).toMatch(/Installed from the catalog\s*1/);
    const row = getByRole(builtIn, "radiogroup", { name: "Visibility of Exa" });
    expect(getByRole(external, "radiogroup", { name: "Visibility of Plain" })).toBeTruthy();
    expect(getByRole(row, "radio", { name: "Standard", checked: true })).toBeTruthy();
    expect(queryByText(container, "linear", { exact: true })).toBeNull();
  });

  it("shows a loading skeleton with the tab bar and help link while the first read runs", async () => {
    m.role = "superadmin";
    m.tab = "visibility";
    setCapabilitiesForTests({ multiUser: true });
    const read = Promise.withResolvers<unknown>();
    m.fetchAdminTopExtensions.mockReturnValueOnce(read.promise);
    const container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <Suspense fallback={<p>Page loading</p>}><AdminExtensionsPage /></Suspense>, container);
    await flush();
    expect(queryByText(container, "Page loading")).toBeNull();
    expect(getByRole(container, "status", { name: "Loading" })).toBeTruthy();
    expect(getByRole(container, "tab", { name: "Visibility", selected: true })).toBeTruthy();
    expect(getByRole(container, "button", { name: "What these mean" })).toBeTruthy();
    read.resolve({ extensions: [], mcp: [], system: { extensions: [], mcp: [] }, candidates: { extensions: [], mcp: [] } });
    await flush();
  });

  it("shows the unknown notice, disables Read again while the read runs, then unlocks the rows", async () => {
    m.role = "superadmin";
    m.tab = "visibility";
    setCapabilitiesForTests({ multiUser: true });
    const snapshot = {
      extensions: ["exa"], mcp: [], system: { extensions: [], mcp: [] },
      candidates: { extensions: [{ id: "exa", displayName: "Exa", description: "", iconDataUri: "" }], mcp: [] },
    };
    const read = Promise.withResolvers<unknown>();
    m.fetchAdminTopExtensions.mockResolvedValueOnce(snapshot);
    const container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <AdminExtensionsPage />, container);
    await flush();
    expect(getByRole(container, "radiogroup", { name: "Visibility of Exa" })).toBeTruthy();
    m.saveTopExtensions.mockRejectedValueOnce(new Error("Failed to save top extensions"));
    m.fetchAdminTopExtensions.mockRejectedValueOnce(new Error("Failed to read top extensions"));
    getByRole(container, "radio", { name: "Standard" }).click();
    await flush();
    expect(container.textContent).toContain("Couldn’t read the flags after the error. The change may have gone through. Read them again before you change anything.");
    expect(container.textContent).toContain("Failed to save top extensions");
    expect(container.textContent).toContain("Failed to read top extensions");
    expect(queryByRole(container, "radiogroup")).toBeNull();
    const again = getByRole<HTMLButtonElement>(container, "button", { name: "Read again" });
    expect(again.disabled).toBe(false);
    m.fetchAdminTopExtensions.mockReturnValueOnce(read.promise);
    again.click();
    await flush();
    expect(again.disabled).toBe(true);
    read.resolve(snapshot);
    await flush();
    expect(getByRole(container, "radiogroup", { name: "Visibility of Exa" })).toBeTruthy();
    expect(getByRole<HTMLButtonElement>(container, "radio", { name: "Featured" }).disabled).toBe(false);
    expect(queryByRole(container, "button", { name: "Read again" })).toBeNull();
  });

  it("saves mutually exclusive flags and adopts the server's selection", async () => {
    m.role = "superadmin";
    m.tab = "visibility";
    const container = await mountWith({ multiUser: true });
    const row = getByRole(container, "radiogroup", { name: "Visibility of Exa" });
    for (const [option, expected] of [
      ["Featured", { extensions: ["exa"], mcp: [], system: { extensions: [], mcp: [] } }],
      ["Hidden", { extensions: [], mcp: [], system: { extensions: ["exa"], mcp: [] } }],
      ["Standard", { extensions: [], mcp: [], system: { extensions: [], mcp: [] } }],
    ] as const) {
      m.saveTopExtensions.mockResolvedValueOnce(expected);
      getByRole(row, "radio", { name: option }).click();
      await flush();
      expect(m.saveTopExtensions).toHaveBeenLastCalledWith(expected, undefined);
      expect(getByRole(row, "radio", { name: option, checked: true })).toBeTruthy();
    }
    getByRole(container, "button", { name: "What these mean" }).focus();
    expect(getByRole(container, "tooltip").textContent).not.toContain("What's listed");
  });

  it("keeps the page heading and reads candidates only on Visibility", async () => {
    m.role = "superadmin";
    const container = await mountWith({ multiUser: true });
    expect(getByRole(container, "heading", { name: "Extensions", level: 1 })).toBeTruthy();
    expect(getByRole(container, "tab", { name: "Catalog", selected: true })).toBeTruthy();
    expect(queryByRole(container, "navigation", { name: "Admin sections" })).toBeNull();
    expect(m.fetchAdminTopExtensions).not.toHaveBeenCalled();
  });

  it("shows only the Catalog in single-user mode", async () => {
    const container = await mountWith({ multiUser: false });
    expect(queryByRole(container, "tablist")).toBeNull();
    expect(queryByText(container, "Exa")).toBeNull();
    expect(m.fetchAdminTopExtensions).not.toHaveBeenCalled();
  });

  it("locks all controls during a write and unlocks after rereading the same gateway on failure", async () => {
    m.role = "superadmin";
    m.tab = "visibility";
    const container = await mountWith({ multiUser: true });
    const exa = getByRole(container, "radiogroup", { name: "Visibility of Exa" });
    const plain = getByRole(container, "radiogroup", { name: "Visibility of Plain" });
    const first = getByRole<HTMLButtonElement>(exa, "radio", { name: "Featured" });
    const second = getByRole<HTMLButtonElement>(plain, "radio", { name: "Hidden" });
    const save = Promise.withResolvers<never>();
    m.saveTopExtensions.mockReturnValueOnce(save.promise);
    first.focus();
    first.click();
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(first);
    expect(second.getAttribute("aria-disabled")).toBe("true");
    second.click();
    expect(m.saveTopExtensions).toHaveBeenCalledTimes(1);
    save.reject(new Error("Network timeout"));
    await flush();
    expect(container.textContent).toContain("Network timeout");
    expect(m.fetchAdminTopExtensions.mock.calls).toEqual([[undefined], [undefined]]);
    expect(first.getAttribute("aria-checked")).toBe("false");
    expect(second.hasAttribute("aria-disabled")).toBe(false);
  });
});
