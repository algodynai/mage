// @vitest-environment jsdom
import { fireEvent, findByRole, findByText, getByRole, getByLabelText, queryByRole, queryByText, within, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import type { SubagentsSettingsData } from "../api/subagents-settings";
import { SubagentsSettings } from "./SubagentsSettings";

// Rendered Settings with HTTP fixtures, approved by Pom on ALG-991.
const base = "/api/admin/subagents";
const initial: SubagentsSettingsData = {
  available: true, builtinModels: true, profiles: [],
  clis: {
    codex: "installed", claude: "not-installed", pi: "unknown",
    opencode: "unknown", antigravity: "unknown", grok: "unknown",
  },
  builtin: [{ provider: "anthropic", fast: { model: "haiku", name: "Claude Haiku" } }],
};
let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function open(data: SubagentsSettingsData, write: (url: URL, init: RequestInit) => Response | Promise<Response>, models: object[] = [], read = () => Promise.resolve(Response.json(data)), readModels = () => Response.json({ models })) {
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input, location.origin);
    if (init?.method && init.method !== "GET") return write(url, init);
    if (url.pathname === base) return read();
    return readModels();
  });
  dispose = render(() => <SubagentsSettings place="this computer" />, document.body);
}

it("shows the built-in catalog and rolls back a failed save without blocking the rest of the settings", async () => {
  const pending = Promise.withResolvers<Response>();
  const writes: unknown[] = [];
  open(initial, (url, init) => {
    writes.push({ path: url.pathname, method: init.method, body: JSON.parse(String(init.body)) });
    return pending.promise;
  });
  const control = await findByRole(document.body, "switch", { name: "Built-in models" });
  expect(await findByText(document.body, "Claude Haiku")).toBeTruthy();
  expect(await findByText(document.body, "No profiles yet. Add one, like a careful reviewer on Codex.")).toBeTruthy();
  fireEvent.click(control);
  expect(control.getAttribute("aria-checked")).toBe("false");
  expect(getByRole(document.body, "note").textContent).toBe("Agents have nothing to hand work to. Add a profile or turn built-in models on.");
  expect(queryByText(document.body, "Off. Agents see only your profiles.")).toBeNull();
  expect(getByRole<HTMLButtonElement>(document.body, "button", { name: "Add profile" }).disabled).toBe(false);
  pending.resolve(Response.json({ error: "fixture failure" }, { status: 500 }));
  expect(await findByText(document.body, "Couldn't save. Try again.")).toBeTruthy();
  expect(control.getAttribute("aria-checked")).toBe("true");
  expect(writes).toEqual([{ path: base + "/builtin-models", method: "PUT", body: { enabled: false } }]);
});

it("shows handwritten profiles and their unavailable CLI alongside the built-in catalog when disabled", async () => {
  open({ ...initial, builtinModels: false, profiles: [{ name: "reviewer", cli: "claude",
    description: "Careful review.", model: "opus", reasoning: "high", type: "legacy-review" }] }, () => Response.json({}));
  expect(await findByRole(document.body, "button", { name: "reviewer" })).toBeTruthy();
  expect(await findByText(document.body, "Careful review.")).toBeTruthy();
  expect(await findByText(document.body, "High reasoning")).toBeTruthy();
  expect(await findByText(document.body, "Claude Code isn’t installed on this computer. Runs with this profile fail.")).toBeTruthy();
  expect(await findByText(document.body, "Off. Agents see only your profiles.")).toBeTruthy();
  expect(within(getByRole(document.body, "table", { name: "Built-in models" })).getByRole("cell", { name: "Claude Haiku" })).toBeTruthy();
  expect(queryByText(document.body, "legacy-review")).toBeNull();
});

it("shows CLI model IDs as code and CLI defaults and API-key names as text", async () => {
  open({ ...initial, profiles: [
    { name: "worker", cli: "codex", model: "terra" },
    { name: "reviewer", cli: "codex" },
    { name: "quick", runtime: "pi-sdk", provider: "anthropic", model: "haiku" },
  ] }, () => Response.json({}), [{ provider: "anthropic", model: "haiku", name: "Claude Haiku 5.5", source: "environment" }]);
  const profiles = within(await findByRole(document.body, "region", { name: "Profiles" }));
  expect(profiles.getByRole("code").textContent).toBe("terra");
  expect(profiles.getByText("CLI default")).toBeTruthy();
  expect(await profiles.findByText("Claude Haiku 5.5")).toBeTruthy();
});

it("validates the profile form before saving a gateway model to Pi SDK", async () => {
  const data = { ...initial, profiles: [{ name: "reviewer", cli: "codex" as const }] };
  const writes: unknown[] = [];
  open(data, (url, init) => {
    const body = JSON.parse(String(init.body));
    writes.push({ path: url.pathname, method: init.method, body });
    data.profiles.push(body.profile);
    return Response.json({ ok: true });
  }, [{ provider: "anthropic", model: "haiku", name: "Claude Haiku", source: "owned", credentialType: "api_key" }]);

  fireEvent.click(await findByRole(document.body, "button", { name: "Add profile" }));
  const dialog = within(await findByRole(document.body, "dialog", { name: "Add profile" }));
  const name = dialog.getByLabelText("Name");
  await waitFor(() => expect(document.activeElement).toBe(name));
  const submit = dialog.getByRole("button", { name: "Add profile" });
  fireEvent.click(submit);
  expect(dialog.getByText("Give the profile a name.")).toBeTruthy();
  expect(dialog.getByText("Pick a model.")).toBeTruthy();
  const model = await dialog.findByRole("button", { name: "Model: Select a model" });
  expect(model.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(model.getAttribute("aria-describedby")!)?.textContent).toBe("Pick a model.");
  fireEvent.input(name, { target: { value: "bad name" } });
  fireEvent.click(submit);
  expect(dialog.getByText("Use letters, digits, - and _ only.")).toBeTruthy();
  fireEvent.input(name, { target: { value: "reviewer" } });
  fireEvent.click(submit);
  expect(dialog.getByText("A profile named reviewer already exists.")).toBeTruthy();
  expect(writes).toEqual([]);

  fireEvent.input(name, { target: { value: "scout" } });
  fireEvent.input(getByLabelText(document.body, "Description"), { target: { value: "Search the notes." } });
  fireEvent.click(model);
  fireEvent.click(dialog.getByRole("option", { name: /Claude Haiku/ }));
  fireEvent.click(submit);
  await waitFor(() => expect(writes).toEqual([{ path: base + "/profiles", method: "POST",
    body: { profile: { name: "scout", description: "Search the notes.", runtime: "pi-sdk", provider: "anthropic", model: "haiku" } } }]));
  expect(await findByRole(document.body, "button", { name: "scout" })).toBeTruthy();
});

it("preselects a saved CLI model and asks before removing the profile", async () => {
  const data = { ...initial, profiles: [{ name: "reviewer", cli: "codex" as const, model: "terra", thinking: "low" }] };
  const writes: string[] = [];
  open(data, (url, init) => {
    writes.push(`${init.method} ${url.pathname}${url.search}`);
    data.profiles = [];
    return Response.json({ ok: true });
  }, [{ provider: "codex", runtime: "codex", model: "terra", name: "GPT Terra", source: "codex" }]);
  fireEvent.click(await findByRole(document.body, "button", { name: "reviewer" }));
  const edit = within(await findByRole(document.body, "dialog", { name: "Edit profile" }));
  expect((edit.getByLabelText("Name") as HTMLInputElement).value).toBe("reviewer");
  fireEvent.click(await edit.findByRole("button", { name: /Model: GPT Terra, Codex CLI/ }));
  expect(edit.getByRole("tab", { name: "Codex CLI", selected: true })).toBeTruthy();
  expect(edit.getByRole("option", { name: /GPT Terra/, selected: true })).toBeTruthy();
  fireEvent.keyDown(edit.getByRole("combobox"), { key: "Escape" });
  fireEvent.click(edit.getByRole("button", { name: "Cancel" }));

  fireEvent.click(getByRole(document.body, "button", { name: "Actions for reviewer" }));
  fireEvent.click(getByRole(document.body, "menuitem", { name: "Remove" }));
  const confirm = within(await findByRole(document.body, "alertdialog", { name: "Remove reviewer?" }));
  expect(confirm.getByText("Agents that call it get an error until you add it again.")).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.click(confirm.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(writes).toEqual([`DELETE ${base}/profiles?name=reviewer`]));
  await findByText(document.body, "No profiles yet. Add one, like a careful reviewer on Codex.");
});

it.each([
  ["Claude Code", "Claude Sonnet", "Runs Claude Code on this computer, with its own login.", { name: "delegate", cli: "claude", model: "sonnet" }],
  ["Pi CLI", "Pi Small", "Runs Pi CLI on this computer, with its own login.", { name: "delegate", cli: "pi", model: "small" }],
  ["Codex CLI", "Default", "Runs the Codex CLI on this computer, with its own login.", { name: "delegate", cli: "codex" }],
] as const)("saves the %s Device choice in its profile format", async (tab, model, hint, expected) => {
  const write = vi.fn((_url: URL, _init: RequestInit) => Response.json({ ok: true }));
  open(initial, write, [
    { provider: "anthropic", model: "haiku", name: "Claude Haiku", source: "environment" },
    { provider: "claude-code", runtime: "claude-code", model: "sonnet", name: "Claude Sonnet", source: "claude-code" },
    { provider: "pi-cli", runtime: "pi-cli", model: "small", name: "Pi Small", source: "pi" },
    { provider: "codex", runtime: "codex", model: "default", name: "Default", source: "codex", ready: true },
  ]);
  fireEvent.click(await findByRole(document.body, "button", { name: "Add profile" }));
  const dialog = within(await findByRole(document.body, "dialog", { name: "Add profile" }));
  fireEvent.input(dialog.getByLabelText("Name"), { target: { value: "delegate" } });
  fireEvent.click(await dialog.findByRole("button", { name: "Model: Select a model" }));
  const device = within(dialog.getByRole("group", { name: "Device" }));
  expect(device.getAllByRole("tab").map((item) => item.getAttribute("aria-label"))).toEqual(["Pi CLI", "Codex CLI", "Claude Code"]);
  fireEvent.click(device.getByRole("tab", { name: tab }));
  fireEvent.click(dialog.getByRole("option", { name: new RegExp(`^${model}`) }));
  expect(dialog.getByText(hint)).toBeTruthy();
  const picker = dialog.getByRole("button", { name: new RegExp(`^Model: ${model}, ${tab}`) });
  expect(within(picker).queryByRole("img", { name: "Ready" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Add profile" }));
  await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(write.mock.calls[0][1].body))).toEqual({ profile: expected });
});

it.each([
  { cli: "opencode", tab: "OpenCode CLI", source: "opencode", model: "example/model" },
  { cli: "grok", tab: "Grok", source: "cli", model: "example-grok" },
  { cli: "antigravity", tab: "Antigravity", source: "cli", model: "example-agy" },
] as const)("saves a $tab Device profile and warns when it becomes unavailable", async ({ cli, tab, source, model }) => {
  const data: SubagentsSettingsData = { ...initial, profiles: [], clis: { ...initial.clis, [cli]: "installed" } };
  const writes: unknown[] = [];
  open(data, (_url, init) => {
    const body = JSON.parse(String(init.body));
    writes.push(body);
    data.profiles = [body.profile];
    data.clis[cli] = "not-installed";
    return Response.json({ ok: true });
  }, [{ provider: cli, runtime: cli, runtimeName: tab, model, name: "Example Model", source }]);
  fireEvent.click(await findByRole(document.body, "button", { name: "Add profile" }));
  const dialog = within(await findByRole(document.body, "dialog", { name: "Add profile" }));
  fireEvent.input(dialog.getByLabelText("Name"), { target: { value: "scout" } });
  fireEvent.click(await dialog.findByRole("button", { name: "Model: Select a model" }));
  fireEvent.click(within(dialog.getByRole("group", { name: "Device" })).getByRole("tab", { name: tab }));
  fireEvent.click(dialog.getByRole("option", { name: /^Example Model/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add profile" }));
  await waitFor(() => expect(writes).toEqual([{ profile: { name: "scout", cli, model } }]));
  expect(await findByText(document.body, `${tab} isn’t installed on this computer. Runs with this profile fail.`)).toBeTruthy();
});

it("keeps the saved switch value when a pending profile refresh returns older settings", async () => {
  const followup = Promise.withResolvers<Response>();
  const data = { ...initial, profiles: [{ name: "reviewer", cli: "codex" as const }] };
  let reads = 0;
  let saved = true;
  open(data, (_url, init) => {
    if (init.method === "PUT") saved = JSON.parse(String(init.body)).enabled;
    return Response.json({ ok: true });
  }, [], () => ++reads === 1 ? Promise.resolve(Response.json(data)) : followup.promise);
  fireEvent.click(await findByRole(document.body, "button", { name: "Actions for reviewer" }));
  fireEvent.click(getByRole(document.body, "menuitem", { name: "Remove" }));
  fireEvent.click(within(getByRole(document.body, "alertdialog")).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(reads).toBe(2));
  const control = getByRole(document.body, "switch", { name: "Built-in models" });
  fireEvent.click(control);
  await waitFor(() => expect(saved).toBe(false));
  followup.resolve(Response.json(initial));
  await findByText(document.body, "No profiles yet. Add one, like a careful reviewer on Codex.");
  expect(control.getAttribute("aria-checked")).toBe("false");
});

it("retries a failed model catalog in the edit dialog", async () => {
  const data = { ...initial, profiles: [{ name: "worker", cli: "codex" as const, model: "terra" }] };
  let reads = 0;
  open(data, () => new Response(null, { status: 500 }), [], undefined, () => {
    if (++reads === 1) return new Response(null, { status: 503 });
    return Response.json({ models: [{ provider: "codex", runtime: "codex", model: "terra", name: "GPT Terra", source: "codex" }] });
  });
  fireEvent.click(await findByRole(document.body, "button", { name: "worker" }));
  const dialog = within(await findByRole(document.body, "dialog", { name: "Edit profile" }));
  const unavailable = await dialog.findByRole<HTMLButtonElement>("button", { name: "Model: Couldn’t load models" });
  expect(unavailable.disabled).toBe(true);
  expect(dialog.getByRole("alert").textContent).toContain("Couldn’t load models.");
  fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
  const picker = await dialog.findByRole<HTMLButtonElement>("button", { name: /^Model: GPT Terra, Codex CLI/ });
  expect(picker.disabled).toBe(false);
  expect(reads).toBe(2);
});

it("shows the provider mark on Claude and OpenAI rows and the key icon on other gateway rows", async () => {
  open({ ...initial, profiles: [
    { name: "claude", runtime: "pi-sdk", provider: "anthropic", model: "haiku" },
    { name: "openai", runtime: "pi-sdk", provider: "openai", model: "terra" },
    { name: "chatgpt", runtime: "pi-sdk", provider: "openai-codex", model: "astra" },
    { name: "routed", runtime: "pi-sdk", provider: "openrouter", model: "anthropic/opus" },
  ] }, () => Response.json({}), [
    { provider: "anthropic", model: "haiku", name: "Claude Haiku", source: "owned", credentialType: "oauth" },
    { provider: "openai-codex", model: "astra", name: "GPT Astra", source: "owned", credentialType: "oauth" },
  ]);
  const row = async (name: string) => (await findByRole(document.body, "button", { name })).closest("li")!;
  const mark = async (name: string) => (await row(name)).querySelector(".model-source-icon svg")?.outerHTML;
  // The marks of the rail tabs are the reference.
  fireEvent.click(await findByRole(document.body, "button", { name: "Add profile" }));
  const dialog = within(await findByRole(document.body, "dialog", { name: "Add profile" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Model: Select a model" }));
  const [openai, claude] = ["ChatGPT", "Claude"].map((tab) => dialog.getByRole("tab", { name: tab }).querySelector("svg")!.outerHTML);
  expect(await mark("claude")).toBe(claude);
  expect(await mark("openai")).toBe(openai);
  expect(await mark("chatgpt")).toBe(openai);
  expect(await mark("routed")).toBeUndefined();
  expect((await row("routed")).querySelector(".lucide-key-round")).toBeTruthy();
});

// Rendered page with HTTP fixtures, from the Testing Decisions of ALG-1262.
const editable: SubagentsSettingsData = { ...initial, editablePicks: true, builtin: [{ provider: "anthropic" }] };
const catalog = [
  { provider: "anthropic", model: "haiku", name: "Claude Haiku", source: "environment" },
  { provider: "anthropic", model: "opus", name: "Claude Opus", source: "environment" },
  { provider: "openai", model: "luna", name: "GPT Luna", source: "environment" },
  { provider: "claude-code", runtime: "claude-code", model: "sonnet", name: "Claude Sonnet", source: "claude-code" },
];
const cell = (name: string) => findByRole<HTMLButtonElement>(document.body, "button", { name });
// The selection is the description of the picker, so that its name stays the column and the provider.
const described = (element: HTMLElement) => element.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent).join(" ");

it("saves a fast model chosen among the gateway models of its provider", async () => {
  const pending = Promise.withResolvers<Response>();
  const data = structuredClone(editable);
  const writes: unknown[] = [];
  open(data, (url, init) => {
    writes.push({ path: url.pathname, method: init.method, body: JSON.parse(String(init.body)) });
    return pending.promise;
  }, catalog);
  expect(await findByText(document.body, "Pick a fast and a strong model for each provider you have access to. Agents can also search all your models.")).toBeTruthy();
  await waitFor(async () => expect((await cell("Fast model for Anthropic")).disabled).toBe(false));
  fireEvent.click(await cell("Fast model for Anthropic"));
  const picker = within(getByRole(document.body, "dialog", { name: "Fast model for Anthropic" }));
  expect(picker.getAllByRole("option").map((option) => option.textContent)).toEqual(["Claude Haiku", "Claude Opus"]);
  expect(picker.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["Environment"]);
  fireEvent.click(picker.getByRole("option", { name: "Claude Haiku" }));
  expect((await cell("Fast model for Anthropic")).disabled).toBe(true);
  expect(writes).toEqual([{ path: base + "/model-picks", method: "PUT", body: { provider: "anthropic", tier: "fast", model: "haiku" } }]);
  data.builtin = [{ provider: "anthropic", fast: { model: "haiku", name: "Claude Haiku" } }];
  pending.resolve(Response.json({ ok: true }));
  await waitFor(async () => expect((await cell("Fast model for Anthropic")).disabled).toBe(false));
  expect((await cell("Fast model for Anthropic")).textContent).toContain("Claude Haiku");
  expect((await cell("Strong model for Anthropic")).textContent).toContain("Select a model");
  expect(described(await cell("Fast model for Anthropic"))).toContain("Claude Haiku");
});

it("clears a set model, also while built-in models are off", async () => {
  const data: SubagentsSettingsData = { ...structuredClone(editable), builtinModels: false,
    builtin: [{ provider: "anthropic", strong: { model: "opus", name: "Claude Opus" } }] };
  const writes: unknown[] = [];
  open(data, (_url, init) => {
    writes.push(JSON.parse(String(init.body)));
    data.builtin = [{ provider: "anthropic" }];
    return Response.json({ ok: true });
  }, catalog);
  const clear = await findByRole(document.body, "button", { name: "Clear strong model for Anthropic" });
  expect(queryByRole(document.body, "button", { name: "Clear fast model for Anthropic" })).toBeNull();
  fireEvent.click(clear);
  await waitFor(async () => expect((await cell("Strong model for Anthropic")).textContent).toContain("Select a model"));
  expect(writes).toEqual([{ provider: "anthropic", tier: "strong", model: null }]);
  expect(queryByRole(document.body, "button", { name: "Clear strong model for Anthropic" })).toBeNull();
});

it("brings the old model back when a save fails", async () => {
  open({ ...editable, builtin: [{ provider: "anthropic", fast: { model: "haiku", name: "Claude Haiku" } }] },
    () => new Response(null, { status: 500 }), catalog);
  await waitFor(async () => expect((await cell("Fast model for Anthropic")).disabled).toBe(false));
  fireEvent.click(await cell("Fast model for Anthropic"));
  fireEvent.click(within(getByRole(document.body, "dialog", { name: "Fast model for Anthropic" })).getByRole("option", { name: "Claude Opus" }));
  expect((await findByRole(document.body, "alert")).textContent).toBe("Couldn't save. Try again.");
  expect((await cell("Fast model for Anthropic")).textContent).toContain("Claude Haiku");
  expect((await cell("Fast model for Anthropic")).disabled).toBe(false);
});

it("shows a gone model as unavailable and clears it", async () => {
  const data: SubagentsSettingsData = { ...structuredClone(editable),
    builtin: [{ provider: "anthropic", fast: { model: "claude-retired", name: "claude-retired", missing: true } }] };
  open(data, () => {
    data.builtin = [{ provider: "anthropic" }];
    return Response.json({ ok: true });
  }, catalog);
  await waitFor(async () => expect((await cell("Fast model for Anthropic")).textContent).toContain("claude-retiredUnavailable"));
  expect(document.body.textContent).not.toContain("Source not set");
  fireEvent.click(getByRole(document.body, "button", { name: "Clear fast model for Anthropic" }));
  await waitFor(() => expect(queryByText(document.body, "claude-retired")).toBeNull());
});

it("keeps the table of an older linked gateway read-only", async () => {
  open({ ...initial, builtin: [{ provider: "anthropic", fast: { model: "haiku", name: "Claude Haiku" } }] }, () => Response.json({}), catalog);
  const table = within(await findByRole(document.body, "table", { name: "Built-in models" }));
  expect(table.getByRole("cell", { name: "Claude Haiku" })).toBeTruthy();
  expect(table.queryAllByRole("button")).toEqual([]);
});
