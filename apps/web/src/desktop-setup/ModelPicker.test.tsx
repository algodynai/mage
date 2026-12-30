// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { expect, it, vi } from "vitest";
import { ModelField } from "../components/agent-management/ModelField";
import { ModelPicker } from "./ModelPicker";
import { loadCapabilities, resetCapabilitiesForTests } from "../lib/capabilities";
import { modelKey, type Model } from "./api";

const gptAstra: Model = {
  provider: "openai-codex", model: "gpt-6-astra", name: "GPT-6 Astra",
  source: "owned", credentialType: "oauth", default: true, ready: false, free: false,
};
const willow: Model = {
  provider: "claude-code", model: "willow", name: "Willow CLI", source: "claude-code", runtime: "claude-code",
  credentialType: "oauth", default: true, ready: false, free: false,
};

it("shows a Device tab only when its runtime has rows, never for a login row", () => {
  const loginOnly: Model = { ...gptAstra, source: "pi" };
  const root = document.body.appendChild(document.createElement("div"));
  const [models, setModels] = createSignal<Model[]>([gptAstra, loginOnly]);
  const dispose = render(() => <ModelPicker models={models()} selected={gptAstra} disabled={false} onSelect={() => undefined} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: /Model: GPT-6 Astra.*ChatGPT · Subscription/ }));
    const tabs = within(getByRole(root, "tablist", { name: "Model sources" }));
    expect(tabs.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["ChatGPT"]);
    expect(queryByRole(root, "button", { name: "Sign out" })).toBeNull();
    setModels([gptAstra, loginOnly, willow]);
    expect(tabs.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["ChatGPT", "Claude Code"]);
    fireEvent.click(tabs.getByRole("tab", { name: "Claude Code" }));
    const panel = within(getByRole(root, "tabpanel", { name: "Claude Code" }));
    expect(panel.getByText("Local CLI · uses its own login")).toBeTruthy();
    expect(panel.queryByText("Anthropic terms")).toBeNull();
    expect(panel.getByRole("option", { name: "Willow CLI" })).toBeTruthy();
  } finally {
    dispose();
    root.remove();
  }
});

it("sends the runtime's choice from its Device tab", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const chosen: string[] = [];
  const dispose = render(() => <ModelPicker models={[gptAstra, willow]} selected={gptAstra} disabled={false} onSelect={(key) => chosen.push(key)} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: /Model: GPT-6 Astra/ }));
    fireEvent.click(getByRole(root, "tab", { name: "Claude Code" }));
    fireEvent.click(getByRole(root, "option", { name: "Willow CLI" }));
    expect(chosen).toEqual(['["claude-code","claude-code","willow","claude-code"]']);
  } finally {
    dispose();
    root.remove();
  }
});

it.each([
  { saved: { model: "willow-login", source: "claude-code" as const }, label: "Claude Code · Unavailable" },
  { saved: { model: "reed-login", source: "pi" as const }, label: "Pi CLI · Unavailable" },
  // A runtime hidden in onboarding is saved with its runtime id and no source.
  { saved: { model: "willow", runtime: "claude-code" }, label: "Claude Code · Unavailable" },
  { saved: { model: "kite", runtime: "pi-cli" }, label: "Pi CLI · Unavailable" },
  { saved: { model: "heron", runtime: "codex" }, label: "Codex CLI · Unavailable" },
])("names the tab of a saved $saved.model choice that has no row: $label", ({ saved, label }) => {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelPicker models={[gptAstra]} unavailable={saved} disabled={false} onSelect={() => undefined} />, root);
  try {
    const trigger = getByRole(root, "button", { name: new RegExp(`Model: ${saved.model}, ${label}`) });
    expect(trigger.querySelector(".model-source-icon svg")).toBeTruthy();
    expect(root.textContent).not.toContain("Source not set");
  } finally {
    dispose();
    root.remove();
  }
});

it("gives each extra CLI its own Device tab with its name and icon", () => {
  const icon = "data:image/svg+xml;base64,PHN2Zy8+";
  const grok: Model = {
    provider: "grok", model: "orchid", name: "Orchid", source: "cli", runtime: "grok", runtimeName: "Grok CLI", runtimeIcon: icon,
    credentialType: "oauth", default: true, ready: false, free: false,
  };
  const secondGrok: Model = { ...grok, model: "willow", name: "Willow" };
  const antigravity: Model = { ...grok, provider: "antigravity", runtime: "antigravity", runtimeName: "Antigravity", runtimeIcon: undefined, model: "aster", name: "Aster" };
  const root = document.body.appendChild(document.createElement("div"));
  const chosen: string[] = [];
  const [extraModels, setExtraModels] = createSignal([grok, secondGrok]);
  const dispose = render(() => <ModelPicker models={[
    { ...grok, source: "pi", provider: "pi-cli", runtime: "pi-cli", runtimeName: undefined, runtimeIcon: undefined },
    { ...grok, source: "codex", provider: "codex", runtime: "codex", runtimeName: undefined, runtimeIcon: undefined },
    { ...grok, source: "claude-code", provider: "claude-code", runtime: "claude-code", runtimeName: undefined, runtimeIcon: undefined },
    { ...grok, source: "opencode", provider: "opencode", runtime: "opencode", runtimeName: undefined, runtimeIcon: undefined },
    ...extraModels(),
  ]} selected={grok} disabled={false} onSelect={(key) => chosen.push(key)} />, root);
  try {
    const trigger = getByRole(root, "button", { name: /Model: Orchid, Grok CLI · Local CLI/ });
    expect(trigger.querySelector(".model-source-image img")?.getAttribute("src")).toBe(icon);
    fireEvent.click(trigger);
    const device = within(getByRole(root, "group", { name: "Device" }));
    expect(device.getAllByRole("tab")).toEqual([
      "Pi CLI", "Codex CLI", "Claude Code", "OpenCode CLI", "Grok CLI",
    ].map((name) => device.getByRole("tab", { name })));
    const grokTab = device.getByRole("tab", { name: "Grok CLI", selected: true });
    expect(grokTab.querySelector(".model-source-image img")?.getAttribute("src")).toBe(icon);
    const panel = within(getByRole(root, "tabpanel", { name: "Grok CLI" }));
    expect(panel.getByText("Local CLI · uses its own login")).toBeTruthy();
    expect(panel.getByRole("option", { name: /Orchid/, selected: true })).toBeTruthy();
    expect(panel.queryByRole("group", { name: "Grok" })).toBeNull();
    // A CLI added later gets its own tab, sorted by name; one without an icon shows the terminal glyph.
    setExtraModels([grok, secondGrok, antigravity]);
    expect(device.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Pi CLI", "Codex CLI", "Claude Code", "OpenCode CLI", "Antigravity", "Grok CLI",
    ]);
    expect(panel.queryByRole("option", { name: /Aster/ })).toBeNull();
    const antigravityTab = device.getByRole("tab", { name: "Antigravity" });
    expect(antigravityTab.querySelector(".lucide-terminal")).toBeTruthy();
    fireEvent.click(antigravityTab);
    expect(within(getByRole(root, "tabpanel", { name: "Antigravity" })).getByRole("option", { name: /Aster/ })).toBeTruthy();
    fireEvent.click(device.getByRole("tab", { name: "Grok CLI" }));
    fireEvent.click(within(getByRole(root, "tabpanel", { name: "Grok CLI" })).getByRole("option", { name: /Willow/ }));
    expect(chosen).toEqual(['["cli","grok","willow","grok"]']);
  } finally {
    dispose();
    root.remove();
  }
});

it("shows a loading line, not the saved model's raw id, while the list loads", () => {
  const big: Model = {
    provider: "opencode", model: "opencode/big-pickle", name: "Big Pickle", source: "opencode", runtime: "opencode",
    credentialType: "oauth", default: true, ready: false, free: false,
  };
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => {
    const [models, setModels] = createSignal<Model[]>([]);
    const [loading, setLoading] = createSignal(true);
    (root as HTMLElement & { finish?: () => void }).finish = () => { setModels([big]); setLoading(false); };
    return <ModelPicker models={models()} selected={models()[0]} unavailable={{ model: big.model, source: big.source }}
      loading={loading()} disabled={false} onSelect={() => undefined} />;
  }, root);
  try {
    const trigger = getByRole(root, "button", { name: "Model: Loading models" });
    expect(trigger.hasAttribute("disabled")).toBe(true);
    expect(root.textContent).not.toContain("opencode/big-pickle");
    expect(root.textContent).not.toContain("Source not set");
    (root as HTMLElement & { finish?: () => void }).finish?.();
    expect(getByRole(root, "button", { name: /Model: Big Pickle, OpenCode CLI · Local CLI/ })).toBeTruthy();
  } finally {
    dispose();
    root.remove();
  }
});

it("tags the default model in the trigger and its row, and drops the tag when another model is picked", () => {
  const sonnet: Model = { provider: "anthropic", model: "linden", name: "Linden", source: "owned", credentialType: "api_key", default: false, ready: true, free: false };
  const heron: Model = { provider: "anthropic", model: "heron", name: "Heron", source: "owned", credentialType: "api_key", default: true, ready: true, free: false };
  const root = document.body.appendChild(document.createElement("div"));
  const [selected, setSelected] = createSignal(heron);
  const dispose = render(() => <ModelPicker models={[sonnet, heron]} selected={selected()} fieldTrigger defaultKey={modelKey(heron)} disabled={false}
    onSelect={(key) => setSelected(key === modelKey(heron) ? heron : sonnet)} />, root);
  try {
    const trigger = () => getByRole(root, "button", { name: /^Model:/ });
    expect(within(trigger()).getByText("Default")).toBeTruthy();
    fireEvent.click(trigger());
    expect(within(getByRole(root, "option", { name: /Heron/ })).getByText("Default")).toBeTruthy();
    expect(within(getByRole(root, "option", { name: /Linden/ })).queryByText("Default")).toBeNull();
    fireEvent.click(getByRole(root, "option", { name: /Linden/ }));
    expect(trigger().textContent).toContain("Linden");
    expect(within(trigger()).queryByText("Default")).toBeNull();
  } finally {
    dispose();
    root.remove();
  }
});

it("shows no Default tag when the picker is not given a default", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelPicker models={[gptAstra]} selected={gptAstra} fieldTrigger disabled={false} onSelect={() => undefined} />, root);
  try {
    const trigger = getByRole(root, "button", { name: /^Model:/ });
    fireEvent.click(trigger);
    expect(root.textContent).not.toContain("Default");
  } finally {
    dispose();
    root.remove();
  }
});

it("offers other sources with matches and keeps the query when switching", () => {
  const haiku: Model = { ...gptAstra, provider: "anthropic", model: "haiku", name: "Claude Haiku" };
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelPicker models={[gptAstra, haiku, { ...willow, name: "Haiku CLI" }]}
    selected={gptAstra} disabled={false} onSelect={() => undefined} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: /Model: GPT-6 Astra/ }));
    const search = getByRole(root, "combobox", { name: "Search models" }) as HTMLInputElement;
    fireEvent.input(search, { target: { value: "haiku" } });
    expect(within(root).getByText("No match in ChatGPT.")).toBeTruthy();
    expect(within(root).getAllByRole("button", { name: /1 match/ })).toEqual([
      getByRole(root, "button", { name: "Claude 1 match" }),
      getByRole(root, "button", { name: "Claude Code 1 match" }),
    ]);
    fireEvent.click(getByRole(root, "button", { name: "Claude 1 match" }));
    expect(search.value).toBe("haiku");
    expect(getByRole(root, "option", { name: "Claude Haiku" })).toBeTruthy();
  } finally {
    dispose();
    root.remove();
  }
});

it("offers model access instead of search when the catalog is empty", () => {
  const root = document.body.appendChild(document.createElement("div"));
  let opened = false;
  const dispose = render(() => <ModelPicker models={[]} disabled={false} onSelect={() => undefined} access={{
    data: { owned: [], cliRuntimes: [], attempts: [], apiKeyProviders: [] },
    open: () => { opened = true; },
    signOut: async () => {},
  }} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: "Model: Select a model" }));
    expect(within(root).getByText("No models yet")).toBeTruthy();
    expect(queryByRole(root, "tablist")).toBeNull();
    expect(queryByRole(root, "combobox")).toBeNull();
    fireEvent.click(getByRole(root, "button", { name: "Add model access" }));
    expect(opened).toBe(true);
    expect(queryByRole(root, "dialog")).toBeNull();
  } finally {
    dispose();
    root.remove();
  }
});

it("moves horizontally through the phone sheet tabs and restores focus on close", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelPicker models={[gptAstra, willow]} disabled={false} onSelect={() => undefined} />, root);
  try {
    const trigger = getByRole(root, "button", { name: "Model: Select a model" });
    fireEvent.click(trigger);
    expect(getByRole(root, "tablist").getAttribute("aria-orientation")).toBe("horizontal");
    const search = getByRole(root, "combobox") as HTMLInputElement;
    fireEvent.input(search, { target: { value: "astra" } });
    fireEvent.keyDown(getByRole(root, "tab", { name: "ChatGPT" }), { key: "ArrowRight" });
    const cli = getByRole(root, "tab", { name: "Claude Code", selected: true });
    expect(document.activeElement).toBe(cli);
    expect(search.value).toBe("");
    fireEvent.keyDown(cli, { key: "ArrowLeft" });
    expect(getByRole(root, "tab", { name: "ChatGPT", selected: true })).toBe(document.activeElement);
    fireEvent.click(getByRole(root, "button", { name: "Close" }));
    expect(document.activeElement).toBe(trigger);
  } finally {
    dispose();
    root.remove();
    vi.unstubAllGlobals();
  }
});

it("explains a removed sign-in and opens model access from the saved model note", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const open = vi.fn();
  const dispose = render(() => <ModelPicker models={[gptAstra]} disabled={false}
    unavailable={{ provider: "anthropic", source: "owned", model: "claude-opus-5-5" }} onSelect={() => undefined} access={{
      data: { owned: [], cliRuntimes: [], attempts: [], apiKeyProviders: [] }, open, signOut: async () => {},
    }} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: /Model: claude-opus-5-5/ }));
    expect(root.textContent).toContain("claude-opus-5-5 isn’t available: there is no Claude sign-in anymore.");
    fireEvent.click(getByRole(root, "button", { name: "sign in to Claude" }));
    expect(open).toHaveBeenCalledOnce();
    expect(queryByRole(root, "dialog")).toBeNull();
  } finally {
    dispose();
    root.remove();
  }
});

it("names model source marks and explains the Ready indicator on hover", () => {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelPicker models={[{ ...gptAstra, ready: true }]} disabled={false}
    onSelect={() => undefined} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: "Model: Select a model" }));
    fireEvent.pointerOver(getByRole(root, "tab", { name: "ChatGPT" }));
    expect(getByRole(root, "tooltip").textContent).toBe("ChatGPT");
    fireEvent.pointerOver(getByRole(root, "img", { name: "Ready" }));
    expect(getByRole(root, "tooltip").textContent).toBe("Ready: worked since the gateway started");
  } finally {
    dispose();
    root.remove();
  }
});

it.each([
  { multiUser: true, desktop: false, help: "An admin adds model access on the gateway’s computer." },
  { multiUser: false, desktop: false, help: "Open the Mage app on this computer to sign in to a provider or add an API key." },
  { multiUser: false, desktop: true, help: undefined },
])("explains an empty catalog without access actions for $multiUser and $desktop", async ({ multiUser, desktop, help }) => {
  vi.stubGlobal("fetch", async () => Response.json({ multiUser }));
  document.documentElement.toggleAttribute("data-mage-desktop", desktop);
  const root = document.body.appendChild(document.createElement("div"));
  let dispose: (() => void) | undefined;
  try {
    await loadCapabilities();
    dispose = render(() => <ModelPicker models={[]} disabled={false} onSelect={() => undefined} />, root);
    fireEvent.click(getByRole(root, "button", { name: "Model: Select a model" }));
    const dialog = within(getByRole(root, "dialog", { name: "Model" }));
    expect(dialog.getByText("No models yet")).toBeTruthy();
    expect(dialog.queryByRole("tablist")).toBeNull();
    expect(dialog.queryByRole("button", { name: "Add model access" })).toBeNull();
    if (help) expect(dialog.getByText(help)).toBeTruthy();
    else expect(getByRole(root, "dialog").textContent).toBe("No models yet");
  } finally {
    dispose?.();
    root.remove();
    document.documentElement.removeAttribute("data-mage-desktop");
    resetCapabilitiesForTests();
    vi.unstubAllGlobals();
  }
});

it.each([
  { authMode: undefined, hasClaude: false, tab: "ChatGPT", option: "GPT-6 Astra" },
  { authMode: undefined, hasClaude: true, tab: "Claude", option: "Claude Sonnet" },
  { authMode: "api_key" as const, hasClaude: true, tab: "API keys", option: "Kimi K3" },
])("opens $tab for a missing saved model", ({ authMode, hasClaude, tab, option }) => {
  const apiKey: Model = { ...gptAstra, provider: "openrouter", model: "kimi-k3", name: "Kimi K3", credentialType: "api_key" };
  const claude: Model = { ...gptAstra, provider: "anthropic", model: "claude-sonnet", name: "Claude Sonnet" };
  const saved = { provider: "anthropic", model: "claude-opus-5-5", source: "owned" as const };
  const root = document.body.appendChild(document.createElement("div"));
  const models = hasClaude ? [gptAstra, apiKey, claude] : [gptAstra, apiKey];
  const dispose = render(() => <ModelField models={models} value={saved} authMode={authMode} onChange={() => undefined} />, root);
  try {
    fireEvent.click(getByRole(root, "button", { name: /Model: claude-opus-5-5/ }));
    expect(getByRole(root, "tab", { name: tab, selected: true })).toBeTruthy();
    expect(getByRole(root, "option", { name: option })).toBeTruthy();
  } finally {
    dispose();
    root.remove();
  }
});

const claude: Model = { ...gptAstra, provider: "anthropic", model: "opus", name: "Claude Opus" };

/** The icon drawn in the closed field, and the icon of a rail tab, to compare the two marks. */
function withField(models: Model[], selected: Model | undefined, check: (field: HTMLElement, railIcon: (tab: string) => string) => void) {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelPicker models={models} selected={selected} fieldTrigger disabled={false} onSelect={() => undefined} />, root);
  try {
    const trigger = getByRole(root, "button", { name: /^Model:/ });
    check(trigger, (tab) => {
      if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
      return getByRole(root, "tab", { name: tab }).querySelector("svg")!.outerHTML;
    });
  } finally {
    dispose();
    root.remove();
  }
}
const fieldIcon = (field: HTMLElement) => field.querySelector("svg")!.outerHTML;

it("shows the OpenAI mark in the field for a ChatGPT subscription model", () => {
  withField([gptAstra, claude], gptAstra, (field, railIcon) => expect(fieldIcon(field)).toBe(railIcon("ChatGPT")));
});

it("shows the Claude mark in the field for a Claude subscription model", () => {
  withField([gptAstra, claude], claude, (field, railIcon) => expect(fieldIcon(field)).toBe(railIcon("Claude")));
});

it.each([
  { access: "API key", provider: "anthropic", source: "owned" as const, credentialType: "api_key" as const, rail: "Claude" },
  { access: "environment key", provider: "openai", source: "environment" as const, credentialType: "api_key" as const, rail: "ChatGPT" },
  { access: "API key", provider: "openai", source: "owned" as const, credentialType: "api_key" as const, rail: "ChatGPT" },
  { access: "environment key", provider: "anthropic", source: "environment" as const, credentialType: "api_key" as const, rail: "Claude" },
])("shows the $rail mark in the field for a $provider model with an $access", ({ provider, source, credentialType, rail }) => {
  const keyed: Model = { ...gptAstra, provider, model: "kite", name: "Kite", source, credentialType };
  withField([gptAstra, claude, keyed], keyed, (field, railIcon) => {
    expect(fieldIcon(field)).toBe(railIcon(rail));
    // The rail itself does not change: keys keep the key, the environment keeps the terminal.
    expect(railIcon(source === "owned" ? "API keys" : "Environment")).toContain(source === "owned" ? "lucide-key-round" : "lucide-terminal");
  });
});

it("keeps the CLI icon for a CLI model, and draws the image of a CLI that has one", () => {
  // Claude Code runs Anthropic models: the field must still tell the CLI from a Claude subscription.
  const cliClaude: Model = { ...willow, provider: "anthropic" };
  withField([claude, cliClaude], cliClaude, (field, railIcon) => expect(fieldIcon(field)).toBe(railIcon("Claude Code")));
  const grok: Model = { ...willow, provider: "openai", source: "cli", runtime: "grok", runtimeName: "Grok CLI", runtimeIcon: "data:image/png;base64,Z3Jvaw==" };
  withField([grok], grok, (field) => expect(field.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,Z3Jvaw=="));
  const bare: Model = { ...grok, runtimeIcon: undefined };
  withField([bare], bare, (field, railIcon) => expect(fieldIcon(field)).toBe(railIcon("Grok CLI")));
});

it("keeps the key icon for another provider and the chip and warning without a usable model", () => {
  const routed: Model = { ...gptAstra, provider: "openrouter", model: "anthropic/opus", name: "Claude Opus", credentialType: "api_key" };
  withField([routed], routed, (field) => expect(fieldIcon(field)).toContain("lucide-key-round"));
  // A login row of a removed source has no tab, so its source is unknown.
  const loginOnly: Model = { ...claude, source: "pi" };
  withField([loginOnly], loginOnly, (field) => expect(fieldIcon(field)).toContain("lucide-cpu"));
  withField([claude], undefined, (field) => expect(fieldIcon(field)).toContain("lucide-cpu"));
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ModelPicker models={[claude]} fieldTrigger disabled={false} onSelect={() => undefined}
    unavailable={{ provider: "anthropic", source: "owned", model: "claude-gone" }} />, root);
  try {
    expect(fieldIcon(getByRole(root, "button", { name: /Model: claude-gone/ }))).toContain("lucide-circle-alert");
  } finally {
    dispose();
    root.remove();
  }
});
