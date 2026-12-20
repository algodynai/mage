// @vitest-environment jsdom
import { fireEvent, getByRole, queryAllByRole, waitFor, within } from "@testing-library/dom";
import { Suspense } from "solid-js";
import { render } from "solid-js/web";
import { expect, it, vi } from "vitest";
import { ModelAccess } from "./ModelAccess";
import { fetchReleaseCatalog } from "../api/release-catalog";
import { readAccess, readModels, request, SetupError, type CliRuntime } from "./api";

vi.mock("../api/release-catalog", () => ({ fetchReleaseCatalog: vi.fn(async () => undefined) }));
vi.mock("./api", async (load) => ({
  ...await load<typeof import("./api")>(),
  readAccess: vi.fn(),
  readModels: vi.fn(),
  request: vi.fn(),
}));

const cli = (id: string, name: string, state: Partial<CliRuntime> = {}): CliRuntime =>
  ({ id, name, detected: true, installed: false, enabled: false, ...state });
const runtimeRow = (id: string, name: string, extra: object = {}) => ({
  provider: id, model: "default", name, source: id === "pi-cli" ? "pi" : id, runtime: id,
  credentialType: "oauth" as const, default: true, ready: false, free: false, ...extra,
}) as Awaited<ReturnType<typeof readModels>>[number];
const mount = (editing = false) => {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelAccess editing={editing} onContinue={() => undefined} />, root);
  return { root, done: () => { dispose(); root.remove(); vi.resetAllMocks(); } };
};
const noAccess = { owned: [], attempts: [], apiKeyProviders: [] };

it("shows a row for each detected CLI in order, and installs Pi CLI when switched on", async () => {
  let installed = false;
  vi.mocked(readAccess).mockImplementation(async () => ({
    ...noAccess,
    cliRuntimes: [
      cli("codex", "Codex CLI"), cli("claude-code", "Claude Code", { detected: false }), cli("opencode", "OpenCode CLI", { detected: false }),
      cli("pi-cli", "Pi CLI", { installed, enabled: installed }), cli("grok", "Grok", { detected: false }), cli("antigravity", "Antigravity", { detected: false }),
    ],
  }));
  vi.mocked(readModels).mockImplementation(async () => installed ? [runtimeRow("pi-cli", "default")] : []);
  let finish!: () => void;
  vi.mocked(request).mockImplementation(() => new Promise((resolve) => { finish = () => { installed = true; resolve({}); }; }));
  const { root, done } = mount();
  const order = () => queryAllByRole(root, "region").map((row) => row.getAttribute("aria-label"));
  const expected = ["Codex CLI", "Pi CLI", "ChatGPT subscription", "Claude subscription", "API key"];
  try {
    await waitFor(() => expect(order()).toEqual(expected));
    const pi = () => within(getByRole(root, "region", { name: "Pi CLI" }));
    expect(pi().queryByText("Ready")).toBeNull();
    fireEvent.click(pi().getByRole("switch", { name: "Pi CLI", checked: false }));
    // The install is still running: the row says so and cannot be switched again.
    await waitFor(() => expect(pi().getByText("Installing…")).toBeTruthy());
    expect((pi().getByRole("switch", { name: "Pi CLI" }) as HTMLButtonElement).disabled).toBe(true);
    expect(request).toHaveBeenCalledWith("model-access/cli-runtimes/pi-cli", "POST", { enabled: true });
    finish();
    await waitFor(() => expect(pi().getByText("Ready")).toBeTruthy());
    expect(pi().queryByText("Installing…")).toBeNull();
    expect(pi().getByRole("switch", { name: "Pi CLI", checked: true })).toBeTruthy();
    expect(order()).toEqual(expected);
  } finally {
    done();
  }
});

it("shows an error on the row and leaves the switch off when the install fails", async () => {
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: [cli("codex", "Codex CLI")] });
  vi.mocked(readModels).mockResolvedValue([]);
  vi.mocked(request).mockRejectedValue(new SetupError("request_failed", "Catalog not reachable."));
  const { root, done } = mount();
  try {
    const codex = () => within(getByRole(root, "region", { name: "Codex CLI" }));
    fireEvent.click(await waitFor(() => codex().getByRole("switch", { name: "Codex CLI", checked: false })));
    await waitFor(() => expect(codex().getByRole("alert").textContent).toBe("Catalog not reachable."));
    expect(codex().getByRole("switch", { name: "Codex CLI", checked: false })).toBeTruthy();
    expect(codex().queryByText("Installing…")).toBeNull();
    expect(codex().queryByText("Ready")).toBeNull();
  } finally {
    done();
  }
});

it("shows the icon a CLI without a built-in mark has: the catalog's before install, the extension's after", async () => {
  const catalogIcon = "data:image/svg+xml;base64,Q0FUQUxPRw==";
  const extensionIcon = "data:image/svg+xml;base64,RVhURU5TSU9O";
  let installed = false;
  vi.mocked(fetchReleaseCatalog).mockResolvedValue({ entries: [{ id: "grok", iconDataUri: catalogIcon }, { id: "antigravity" }] } as Awaited<ReturnType<typeof fetchReleaseCatalog>>);
  vi.mocked(readAccess).mockImplementation(async () => ({
    ...noAccess, cliRuntimes: [cli("grok", "Grok", { installed, enabled: installed }), cli("antigravity", "Antigravity")],
  }));
  vi.mocked(readModels).mockImplementation(async () => installed
    ? [runtimeRow("grok", "Grok", { source: "cli", runtimeName: "Grok", runtimeIcon: extensionIcon })] : []);
  vi.mocked(request).mockImplementation(async () => { installed = true; return {}; });
  const { root, done } = mount();
  const grok = () => within(getByRole(root, "region", { name: "Grok" }));
  const imageOf = (row: HTMLElement) => row.querySelector(".model-source-image img")?.getAttribute("src");
  try {
    await waitFor(() => expect(imageOf(getByRole(root, "region", { name: "Grok" }))).toBe(catalogIcon));
    // No catalog icon and no built-in mark: the terminal glyph.
    const antigravity = getByRole(root, "region", { name: "Antigravity" });
    expect(antigravity.querySelector(".lucide-terminal")).toBeTruthy();
    fireEvent.click(grok().getByRole("switch", { name: "Grok" }));
    await waitFor(() => expect(imageOf(getByRole(root, "region", { name: "Grok" }))).toBe(extensionIcon));
    expect(grok().getByText("Ready")).toBeTruthy();
  } finally {
    done();
  }
});

it("lists only detected CLIs, switches an installed one off, and has no Keychain note or terms button", async () => {
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess, cliRuntimes: [cli("claude-code", "Claude Code", { installed: true, enabled: true }), cli("opencode", "OpenCode CLI", { detected: false })],
  });
  vi.mocked(readModels).mockResolvedValue([runtimeRow("claude-code", "Willow CLI")]);
  vi.mocked(request).mockResolvedValue({});
  const { root, done } = mount();
  try {
    const row = () => within(getByRole(root, "region", { name: "Claude Code" }));
    await waitFor(() => expect(row().getByText("Ready")).toBeTruthy());
    expect(queryAllByRole(root, "region", { name: "OpenCode CLI" })).toEqual([]);
    expect(root.textContent).not.toContain("Keychain");
    expect(root.textContent).not.toContain("Anthropic terms");
    fireEvent.click(row().getByRole("switch", { name: "Claude Code", checked: true }));
    await waitFor(() => expect(request).toHaveBeenCalledWith("model-access/cli-runtimes/claude-code", "POST", { enabled: false }));
  } finally {
    done();
  }
});

it("shows a loading line on the first read and keeps the rows while it reads again", async () => {
  let finishModels!: (models: []) => void;
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: [cli("codex", "Codex CLI")] });
  vi.mocked(readModels).mockImplementation(() => new Promise((resolve) => { finishModels = resolve; }));
  vi.mocked(request).mockResolvedValue({});
  const root = document.body.appendChild(document.createElement("div"));
  // The setup route sits in a Suspense with no fallback: a suspending read would blank the window.
  const dispose = render(() => <Suspense><p>Choose a model provider</p><ModelAccess onContinue={() => undefined} /></Suspense>, root);
  try {
    await waitFor(() => expect(getByRole(root, "status").textContent).toBe("Looking for models"));
    expect(root.textContent).toContain("Choose a model provider");
    finishModels([]);
    const codex = await waitFor(() => getByRole(root, "switch", { name: "Codex CLI" }));
    fireEvent.click(codex);
    await waitFor(() => expect(readModels).toHaveBeenCalledTimes(2));
    expect(root.textContent).toContain("Choose a model provider");
    expect(getByRole(root, "region", { name: "Codex CLI" })).toBeTruthy();
    finishModels([]);
  } finally {
    dispose();
    root.remove();
    vi.resetAllMocks();
  }
});

it("places the Claude warning in its dialog row and restores the row action on cancel", async () => {
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: [], owned: [{ providerId: "anthropic", type: "oauth" }] });
  vi.mocked(readModels).mockResolvedValue([{
    provider: "anthropic", model: "haiku", name: "Haiku", source: "owned",
    credentialType: "oauth", default: false, ready: true, free: false,
  }]);
  vi.mocked(request).mockRejectedValue(new SetupError("warning_required", "Use an API key to stay inside the terms."));
  const { root, done } = mount(true);
  try {
    const row = () => within(getByRole(root, "region", { name: "Claude subscription" }));
    const signIn = await waitFor(() => {
      expect(row().getByText("Ready")).toBeTruthy();
      return row().getByRole("button", { name: "Sign in" });
    });
    fireEvent.click(signIn);
    const confirm = await waitFor(() => row().getByRole("alertdialog", { name: "Confirm model access" }));
    expect(confirm.textContent).toContain("Use an API key to stay inside the terms.");
    expect(row().queryByText("Ready")).toBeNull();
    expect(row().queryByRole("button", { name: "Sign in" })).toBeNull();
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(row().getByText("Ready")).toBeTruthy();
    expect(row().getByRole("button", { name: "Sign in" })).toBeTruthy();
  } finally {
    done();
  }
});

it("retries a failed access read from the dialog alert and offers the key form in its row", async () => {
  vi.mocked(readAccess)
    .mockRejectedValueOnce(new SetupError("request_failed", "Couldn’t reach the gateway."))
    .mockResolvedValue({ ...noAccess, cliRuntimes: [], apiKeyProviders: [{ id: "openrouter", name: "OpenRouter" }] });
  vi.mocked(readModels).mockResolvedValue([]);
  const { root, done } = mount(true);
  try {
    const alert = await waitFor(() => getByRole(root, "alert"));
    expect(alert.textContent).toContain("Couldn’t reach the gateway.");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    const row = () => within(getByRole(root, "region", { name: "API key" }));
    await waitFor(() => expect(readAccess).toHaveBeenCalledTimes(2));
    const addKey = await waitFor(() => {
      const button = row().getByRole<HTMLButtonElement>("button", { name: "Add a key" });
      expect(button.disabled).toBe(false);
      return button;
    });
    fireEvent.click(addKey);
    const form = within(row().getByRole("form", { name: "Add an API key" }));
    expect(form.getByRole("button", { name: "Provider: Select a provider" })).toBeTruthy();
    expect(row().queryByRole("button", { name: "Add a key" })).toBeNull();
    expect((form.getByRole("button", { name: "Save key" }) as HTMLButtonElement).disabled).toBe(true);
  } finally {
    done();
  }
});
