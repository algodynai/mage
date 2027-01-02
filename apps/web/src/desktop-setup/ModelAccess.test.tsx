// @vitest-environment jsdom
import { fireEvent, getByRole, getByText, queryAllByRole, waitFor, within } from "@testing-library/dom";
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
  credentialType: "oauth" as const, ready: false, free: false, ...extra,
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
  const { root, done } = mount(true);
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
  const { root, done } = mount(true);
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
  const { root, done } = mount(true);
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
  const { root, done } = mount(true);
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
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: [], owned: [{ providerId: "anthropic", type: "oauth", name: "Anthropic" }] });
  vi.mocked(readModels).mockResolvedValue([{
    provider: "anthropic", model: "haiku", name: "Haiku", source: "owned",
    credentialType: "oauth", ready: true, free: false,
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


const six = () => [
  cli("antigravity", "Antigravity", { detected: false }),
  cli("grok", "Grok", { detected: false }),
  cli("pi-cli", "Pi CLI", { detected: true }),
  cli("opencode", "OpenCode CLI", { detected: false }),
  cli("claude-code", "Claude Code", { detected: true }),
  cli("codex", "Codex CLI", { detected: true }),
];

it("shows three disclosure rows with subscriptions open and all six CLIs in order in the page layout", async () => {
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: six() });
  vi.mocked(readModels).mockResolvedValue([]);
  const { root, done } = mount();
  try {
    await waitFor(() => expect(getByRole(root, "button", { name: "Add a key" })).toBeTruthy());
    const details = (title: string) => getByText(root, title).closest("details")!;
    expect(details("Use a subscription").open).toBe(true);
    expect(details("Use a CLI on this device").open).toBe(false);
    expect(details("Add an API key").open).toBe(false);
    const labels = queryAllByRole(root, "region").map((row) => row.getAttribute("aria-label"));
    expect(labels).toEqual([
      "ChatGPT subscription", "Claude subscription",
      "Codex CLI", "Claude Code", "OpenCode CLI", "Pi CLI", "Grok", "Antigravity",
      "A key from any provider",
    ]);
    const row = (name: string) => within(getByRole(root, "region", { name }));
    expect(row("Codex CLI").getByText("Found on this device")).toBeTruthy();
    expect(row("Claude Code").getByText("Found on this device")).toBeTruthy();
    expect(row("Pi CLI").getByText("Found on this device")).toBeTruthy();
    expect(row("OpenCode CLI").getByText("Not found on this device")).toBeTruthy();
    expect(row("Grok").getByText("Not found on this device")).toBeTruthy();
    expect(row("Antigravity").getByText("Not found on this device")).toBeTruthy();
    expect(root.textContent).not.toContain("ready");
  } finally {
    done();
  }
});

it("shows N ready in a group header only when that group has a ready source", async () => {
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess, cliRuntimes: six(),
    owned: [{ providerId: "openai-codex", type: "oauth", name: "OpenAI Codex" }],
  });
  vi.mocked(readModels).mockResolvedValue([
    { provider: "openai-codex", model: "gpt", name: "GPT", source: "owned", credentialType: "oauth", ready: true, free: false },
    runtimeRow("codex", "Cedar"),
  ]);
  const { root, done } = mount();
  const summary = (title: string) => getByText(root, title).closest("details")!.querySelector("summary")!;
  try {
    await waitFor(() => expect(summary("Use a subscription").textContent).toContain("1 ready"));
    expect(summary("Use a CLI on this device").textContent).toContain("1 ready");
    expect(summary("Add an API key").textContent).not.toContain("ready");
    expect(queryAllByRole(root, "region").length).toBe(9);
    expect(root.textContent).not.toContain("0 ready");
  } finally {
    done();
  }
});

it("shows a refused key error right under the key field and marks the field invalid", async () => {
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess, cliRuntimes: six(), apiKeyProviders: [{ id: "openrouter", name: "OpenRouter" }],
  });
  vi.mocked(readModels).mockResolvedValue([]);
  vi.mocked(request).mockRejectedValue(new SetupError("invalid_key", "OpenRouter refused this key. Check it and try again."));
  const { root, done } = mount();
  try {
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Add a key" })));
    const form = within(await waitFor(() => getByRole(root, "form", { name: "Add an API key" })));
    fireEvent.click(form.getByRole("button", { name: "Provider: Select a provider" }));
    fireEvent.click(form.getByRole("option", { name: "OpenRouter" }));
    const input = form.getByLabelText("API key");
    fireEvent.input(input, { target: { value: "fake-refused-key" } });
    fireEvent.click(form.getByRole("button", { name: "Save key" }));
    const error = await waitFor(() => form.getByRole("alert"));
    expect(error.textContent).toBe("OpenRouter refused this key. Check it and try again.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(error.id);
    expect(error.closest("form")).toBe(getByRole(root, "form", { name: "Add an API key" }));
  } finally {
    done();
  }
});

it("disables Continue with a hint when no model source is on yet, and hides the hint when one is ready", async () => {
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: six() });
  vi.mocked(readModels).mockResolvedValue([]);
  const { root, done } = mount();
  try {
    expect(await waitFor(() => getByText(root, "Turn on one source to continue."))).toBeTruthy();
    expect((getByRole(root, "button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  } finally {
    done();
  }
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: six() });
  vi.mocked(readModels).mockResolvedValue([runtimeRow("codex", "Cedar")]);
  const second = mount();
  try {
    await waitFor(() => expect((getByRole(second.root, "button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(false));
    expect(second.root.textContent).not.toContain("Turn on one source to continue.");
  } finally {
    second.done();
  }
});

it("aborts a stalled sign-in poll on cancel and resumes polling a new sign-in attempt", async () => {
  vi.useFakeTimers();
  let owned = false;
  let pollSignal: AbortSignal | undefined;
  vi.mocked(readAccess).mockImplementation(async () => ({
    ...noAccess,
    owned: owned ? [{ providerId: "openai-codex", type: "oauth", name: "OpenAI Codex" }] : [],
    cliRuntimes: [],
  }));
  vi.mocked(readModels).mockImplementation(async () => owned
    ? [{ provider: "openai-codex", model: "gpt", name: "GPT", source: "owned", credentialType: "oauth", ready: true, free: false }]
    : []);
  vi.mocked(request).mockImplementation((path, method = "GET", _body?: unknown, signal?: AbortSignal) => {
    if (path === "model-access/oauth/openai-codex" && method === "POST") {
      const handle = pollSignal ? "h2" : "h1";
      return Promise.resolve({ provider: "openai-codex", handle, state: "waiting-browser" });
    }
    if (path === "model-access/oauth/attempts/h1" && method === "GET") {
      pollSignal = signal;
      return new Promise(() => {});
    }
    if (path === "model-access/oauth/attempts/h1/cancel" && method === "POST") {
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "cancelled" });
    }
    if (path === "model-access/oauth/attempts/h2" && method === "GET") {
      owned = true;
      return Promise.resolve({ provider: "openai-codex", handle: "h2", state: "done" });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  const { root, done } = mount(true);
  const row = () => within(getByRole(root, "region", { name: "ChatGPT subscription" }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    fireEvent.click(row().getByRole("button", { name: "Sign in" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(row().getByRole("button", { name: "Cancel" })).toBeTruthy();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(request).toHaveBeenCalledWith("model-access/oauth/attempts/h1", "GET", undefined, expect.any(AbortSignal));
    expect(pollSignal?.aborted).toBe(false);

    fireEvent.click(row().getByRole("button", { name: "Cancel" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(pollSignal?.aborted).toBe(true);

    fireEvent.click(row().getByRole("button", { name: "Sign in" }));
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(request).toHaveBeenCalledWith("model-access/oauth/attempts/h2", "GET", undefined, expect.any(AbortSignal));
    await vi.advanceTimersByTimeAsync(0);
    expect(row().getByText("Ready")).toBeTruthy();
  } finally {
    vi.useRealTimers();
    done();
  }
});

it("times out a stalled sign-in status GET and resumes polling on the next tick", async () => {
  vi.useFakeTimers();
  let owned = false;
  let polls = 0;
  let firstSignal: AbortSignal | undefined;
  vi.mocked(readAccess).mockImplementation(async () => ({
    ...noAccess,
    owned: owned ? [{ providerId: "openai-codex", type: "oauth", name: "OpenAI Codex" }] : [],
    cliRuntimes: [],
  }));
  vi.mocked(readModels).mockImplementation(async () => owned
    ? [{ provider: "openai-codex", model: "gpt", name: "GPT", source: "owned", credentialType: "oauth", ready: true, free: false }]
    : []);
  vi.mocked(request).mockImplementation((path, method = "GET", _body?: unknown, signal?: AbortSignal) => {
    if (path === "model-access/oauth/openai-codex" && method === "POST") {
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "waiting-browser" });
    }
    if (path === "model-access/oauth/attempts/h1" && method === "GET") {
      polls += 1;
      if (polls === 1) {
        firstSignal = signal;
        return new Promise(() => {});
      }
      owned = true;
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "done" });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  const { root, done } = mount(true);
  const row = () => within(getByRole(root, "region", { name: "ChatGPT subscription" }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    fireEvent.click(row().getByRole("button", { name: "Sign in" }));
    await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(polls).toBe(1);
    expect(firstSignal?.aborted).toBe(false);

    // Advance past the per-request timeout and onto the next 1-second poll tick.
    await vi.advanceTimersByTimeAsync(9_000);
    expect(firstSignal?.aborted).toBe(true);
    expect(polls).toBe(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(row().getByText("Ready")).toBeTruthy();
    expect(row().queryByRole("alert")).toBeNull();
  } finally {
    vi.useRealTimers();
    done();
  }
});

it("aborts an in-flight sign-in status poll on unmount", async () => {
  vi.useFakeTimers();
  let pollSignal: AbortSignal | undefined;
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess,
    attempts: [{ provider: "openai-codex", handle: "h1", state: "waiting-browser" }],
    cliRuntimes: [],
  });
  vi.mocked(readModels).mockResolvedValue([]);
  vi.mocked(request).mockImplementation((_path, _method, _body, signal?: AbortSignal) => {
    pollSignal = signal;
    return new Promise(() => {});
  });
  const { done } = mount(true);
  try {
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pollSignal?.aborted).toBe(false);
  } finally {
    done();
    expect(pollSignal?.aborted).toBe(true);
    vi.useRealTimers();
  }
});

it("keeps a failed Submit code alert visible across a waiting poll and clears it on retry", async () => {
  vi.useFakeTimers();
  let owned = false;
  let answerAttempts = 0;
  vi.mocked(readAccess).mockImplementation(async () => ({
    ...noAccess,
    owned: owned ? [{ providerId: "openai-codex", type: "oauth", name: "OpenAI Codex" }] : [],
    attempts: owned ? [] : [{ provider: "openai-codex", handle: "h1", state: "waiting-code" }],
    cliRuntimes: [],
  }));
  vi.mocked(readModels).mockImplementation(async () => owned
    ? [{ provider: "openai-codex", model: "gpt", name: "GPT", source: "owned", credentialType: "oauth", ready: true, free: false }]
    : []);
  vi.mocked(request).mockImplementation((path, method = "GET") => {
    if (path === "model-access/oauth/attempts/h1/answer" && method === "POST") {
      answerAttempts += 1;
      if (answerAttempts === 1) return Promise.reject(new SetupError("request_failed", "The request failed. Try again."));
      owned = true;
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "done" });
    }
    if (path === "model-access/oauth/attempts/h1" && method === "GET") {
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "waiting-code" });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  const { root, done } = mount(true);
  const row = () => within(getByRole(root, "region", { name: "ChatGPT subscription" }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    fireEvent.input(row().getByLabelText("Sign-in code"), { target: { value: "123456" } });
    await vi.advanceTimersByTimeAsync(900);

    fireEvent.click(row().getByRole("button", { name: "Submit code" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(row().getByRole("alert").textContent).toBe("The request failed. Try again.");
    expect(row().getByLabelText("Sign-in code")).toBeTruthy();

    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledWith("model-access/oauth/attempts/h1", "GET", undefined, expect.any(AbortSignal));
    expect(row().getByRole("alert").textContent).toBe("The request failed. Try again.");
    expect(row().getByLabelText("Sign-in code")).toBeTruthy();

    fireEvent.click(row().getByRole("button", { name: "Submit code" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(row().queryByRole("alert")).toBeNull();
    expect(row().getByText("Ready")).toBeTruthy();
  } finally {
    vi.useRealTimers();
    done();
  }
});

it("clears a failed Submit code alert once polling closes the code prompt", async () => {
  vi.useFakeTimers();
  let state = "waiting-code";
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess,
    attempts: [{ provider: "openai-codex", handle: "h1", state: "waiting-code" }],
    cliRuntimes: [],
  });
  vi.mocked(readModels).mockResolvedValue([]);
  vi.mocked(request).mockImplementation((path, method = "GET") => {
    if (path === "model-access/oauth/attempts/h1/answer" && method === "POST") {
      return Promise.reject(new SetupError("request_failed", "The request failed. Try again."));
    }
    if (path === "model-access/oauth/attempts/h1" && method === "GET") {
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  const { root, done } = mount(true);
  const row = () => within(getByRole(root, "region", { name: "ChatGPT subscription" }));
  try {
    await vi.advanceTimersByTimeAsync(0);
    fireEvent.input(row().getByLabelText("Sign-in code"), { target: { value: "123456" } });
    fireEvent.click(row().getByRole("button", { name: "Submit code" }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(row().getByRole("alert").textContent).toBe("The request failed. Try again.");

    state = "waiting-browser";
    await vi.advanceTimersByTimeAsync(1_000);
    expect(row().queryByLabelText("Sign-in code")).toBeNull();
    expect(row().queryByRole("alert")).toBeNull();
  } finally {
    vi.useRealTimers();
    done();
  }
});

it("keeps a failed Cancel alert visible across a waiting poll and clears it when the attempt resolves", async () => {
  vi.useFakeTimers();
  let owned = false;
  let polls = 0;
  vi.mocked(readAccess).mockImplementation(async () => ({
    ...noAccess,
    owned: owned ? [{ providerId: "openai-codex", type: "oauth", name: "OpenAI Codex" }] : [],
    attempts: owned ? [] : [{ provider: "openai-codex", handle: "h1", state: "waiting-code" }],
    cliRuntimes: [],
  }));
  vi.mocked(readModels).mockImplementation(async () => owned
    ? [{ provider: "openai-codex", model: "gpt", name: "GPT", source: "owned", credentialType: "oauth", ready: true, free: false }]
    : []);
  vi.mocked(request).mockImplementation((path, method = "GET") => {
    if (path === "model-access/oauth/attempts/h1/cancel" && method === "POST") {
      return Promise.reject(new SetupError("request_failed", "The request failed. Try again."));
    }
    if (path === "model-access/oauth/attempts/h1" && method === "GET") {
      polls += 1;
      if (polls === 1) return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "waiting-code" });
      owned = true;
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "done" });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  const { root, done } = mount(true);
  const row = () => within(getByRole(root, "region", { name: "ChatGPT subscription" }));
  try {
    await vi.advanceTimersByTimeAsync(900);
    fireEvent.click(row().getByRole("button", { name: "Cancel" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(row().getByRole("alert").textContent).toBe("The request failed. Try again.");
    expect(row().getByLabelText("Sign-in code")).toBeTruthy();

    await vi.advanceTimersByTimeAsync(100);
    expect(polls).toBe(1);
    expect(row().getByRole("alert").textContent).toBe("The request failed. Try again.");
    expect(row().getByLabelText("Sign-in code")).toBeTruthy();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(polls).toBe(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(row().queryByRole("alert")).toBeNull();
    expect(row().getByText("Ready")).toBeTruthy();
  } finally {
    vi.useRealTimers();
    done();
  }
});

it("clears a transient poll error on the next waiting status response", async () => {
  vi.useFakeTimers();
  let polls = 0;
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess,
    attempts: [{ provider: "openai-codex", handle: "h1", state: "waiting-browser" }],
    cliRuntimes: [],
  });
  vi.mocked(readModels).mockResolvedValue([]);
  vi.mocked(request).mockImplementation((path, method = "GET") => {
    if (path === "model-access/oauth/attempts/h1" && method === "GET") {
      polls += 1;
      if (polls === 1) return Promise.reject(new SetupError("request_failed", "Gateway offline."));
      return Promise.resolve({ provider: "openai-codex", handle: "h1", state: "waiting-browser" });
    }
    throw new Error(`Unexpected request: ${method} ${path}`);
  });
  const { root, done } = mount(true);
  const row = () => within(getByRole(root, "region", { name: "ChatGPT subscription" }));
  try {
    await vi.advanceTimersByTimeAsync(1_000);
    expect(polls).toBe(1);
    expect(row().getByRole("alert").textContent).toBe("Gateway offline.");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(polls).toBe(2);
    expect(row().queryByRole("alert")).toBeNull();
  } finally {
    vi.useRealTimers();
    done();
  }
});

const savedKeys: Awaited<ReturnType<typeof readAccess>>["owned"] = [
  { providerId: "openrouter", type: "api_key", name: "OpenRouter", keyHint: "sk-o…7f2c" },
  { providerId: "anthropic", type: "oauth", name: "Anthropic" },
  { providerId: "openai", type: "api_key", name: "OpenAI", keyHint: "…9z" },
];
const keyList = (root: HTMLElement) => queryAllByRole(root, "list", { name: "Saved API keys" });
const keyLines = (root: HTMLElement) => keyList(root).flatMap((list) => within(list).getAllByRole("listitem").map((item) => item.textContent));

it("lists each saved API key with its hint under the key row, and counts them in the header", async () => {
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: [], owned: savedKeys });
  vi.mocked(readModels).mockResolvedValue([]);
  const { root, done } = mount();
  try {
    await waitFor(() => expect(keyLines(root)).toEqual(["OpenRoutersk-o…7f2c", "OpenAI…9z"]));
    expect(getByRole(root, "region", { name: "A key from any provider" }).contains(keyList(root)[0])).toBe(true);
    expect(getByText(root, "Add an API key").closest("summary")!.textContent).toContain("2 saved");
  } finally {
    done();
  }
});

it("shows the same key list in the dialog, without a count, and a name alone for a key without a hint", async () => {
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess, cliRuntimes: [], owned: [...savedKeys, { providerId: "groq", type: "api_key", name: "Groq" }],
  });
  vi.mocked(readModels).mockResolvedValue([]);
  const { root, done } = mount(true);
  try {
    await waitFor(() => expect(keyLines(root)).toEqual(["OpenRoutersk-o…7f2c", "OpenAI…9z", "Groq"]));
    expect(getByRole(root, "region", { name: "API key" }).contains(keyList(root)[0])).toBe(true);
    expect(root.textContent).not.toContain("saved");
  } finally {
    done();
  }
});

it("adds a saved key to the list without a new mount", async () => {
  let saved = false;
  vi.mocked(readAccess).mockImplementation(async () => ({
    ...noAccess, cliRuntimes: [], apiKeyProviders: [{ id: "openrouter", name: "OpenRouter" }],
    owned: saved ? [savedKeys[0]] : [],
  }));
  vi.mocked(readModels).mockResolvedValue([]);
  vi.mocked(request).mockImplementation(async () => { saved = true; return {}; });
  const { root, done } = mount();
  try {
    fireEvent.click(await waitFor(() => getByRole(root, "button", { name: "Add a key" })));
    // No saved key yet: no list and no count.
    expect(keyList(root)).toEqual([]);
    expect(getByText(root, "Add an API key", { selector: "summary span" }).closest("summary")!.textContent).toBe("Add an API key");
    const form = within(await waitFor(() => getByRole(root, "form", { name: "Add an API key" })));
    fireEvent.click(form.getByRole("button", { name: "Provider: Select a provider" }));
    fireEvent.click(form.getByRole("option", { name: "OpenRouter" }));
    fireEvent.input(form.getByLabelText("API key"), { target: { value: "invented-new-key" } });
    fireEvent.click(form.getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(keyLines(root)).toEqual(["OpenRoutersk-o…7f2c"]));
    expect(getByText(root, "Add an API key", { selector: "summary span" }).closest("summary")!.textContent).toContain("1 saved");
  } finally {
    done();
  }
});

it("shows no Ready on an expired sign-in, and does not count it", async () => {
  vi.mocked(readAccess).mockResolvedValue({
    ...noAccess, cliRuntimes: [], owned: [
      { providerId: "anthropic", type: "oauth", name: "Anthropic", status: "expired" },
      { providerId: "openai-codex", type: "oauth", name: "OpenAI Codex", status: "ok" },
    ],
  });
  vi.mocked(readModels).mockResolvedValue(["anthropic", "openai-codex"].map((provider) => ({
    provider, model: "m", name: "M", source: "owned" as const, credentialType: "oauth" as const, ready: true, free: false,
  })));
  const { root, done } = mount(false);
  try {
    const row = (name: string) => within(getByRole(root, "region", { name, hidden: true }));
    await waitFor(() => expect(row("ChatGPT subscription").getByText("Ready")).toBeTruthy());
    expect(row("Claude subscription").queryByText("Ready")).toBeNull();
    expect(getByText(root, "1 ready")).toBeTruthy();
  } finally {
    done();
  }
});

it("does not keep the sign-in code of a cancelled attempt", async () => {
  vi.mocked(readAccess).mockResolvedValue({ ...noAccess, cliRuntimes: [] });
  vi.mocked(readModels).mockResolvedValue([]);
  vi.mocked(request).mockImplementation(async (path) => ({
    provider: "openai-codex", handle: "h", state: path.endsWith("/cancel") ? "cancelled" : "waiting-code",
  }));
  const { root, done } = mount(true);
  try {
    const row = () => within(getByRole(root, "region", { name: "ChatGPT subscription" }));
    const signIn = () => waitFor(() => {
      const button = row().getByRole<HTMLButtonElement>("button", { name: "Sign in" });
      expect(button.disabled).toBe(false);
      fireEvent.click(button);
    });
    const field = () => waitFor(() => row().getByLabelText<HTMLInputElement>("Sign-in code"));
    await signIn();
    fireEvent.input(await field(), { target: { value: "old-code" } });
    await waitFor(() => expect(row().getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(false));
    fireEvent.click(row().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(row().queryByLabelText("Sign-in code")).toBeNull());
    await signIn();
    expect((await field()).value).toBe("");
  } finally {
    done();
  }
});
