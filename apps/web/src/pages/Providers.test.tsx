// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Providers } from "./Providers";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { readAccess, request, signOutProvider, SetupError, type Access, type Attempt } from "../desktop-setup/api";

vi.mock("../desktop-setup/api", async (load) => ({
  ...await load<typeof import("../desktop-setup/api")>(),
  readAccess: vi.fn(),
  request: vi.fn(),
  signOutProvider: vi.fn(),
}));

type Owned = Access["owned"][number];
const claude = (status: "ok" | "expired" = "ok"): Owned => ({ providerId: "anthropic", type: "oauth", name: "Anthropic", status });
const chatgpt = (status: "ok" | "expired" = "ok"): Owned => ({ providerId: "openai-codex", type: "oauth", name: "OpenAI Codex", status });
const apiKey = (providerId: string, name: string, keyHint?: string): Owned => ({ providerId, type: "api_key", name, keyHint });
const apiKeyProviders = [
  ["abacus", "Abacus"], ["zai", "Z.AI"], ["anthropic", "Anthropic"], ["deepseek", "DeepSeek"], ["openai", "OpenAI"],
  ["google", "Google"], ["openrouter", "OpenRouter"], ["opencode", "OpenCode"], ["zeta", "Zeta Labs"],
].map(([id, name]) => ({ id: id!, name: name! }));

/** What the gateway has saved. A test changes it to show what the page reads next. */
let saved: Access;
const attempt = (provider: string, state: Attempt["state"], message?: string): Attempt => ({ provider, handle: `h-${provider}`, state, message });

let root: HTMLDivElement;
let dispose: () => void;
beforeEach(() => {
  saved = { owned: [], attempts: [], apiKeyProviders, cliRuntimes: [] };
  vi.mocked(readAccess).mockImplementation(async () => structuredClone(saved));
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
});
afterEach(() => {
  dispose();
  root.remove();
  vi.resetAllMocks();
  resetCapabilitiesForTests();
});
const mount = (props: Parameters<typeof Providers>[0] = {}) => {
  root = document.body.appendChild(document.createElement("div"));
  const history = createMemoryHistory();
  dispose = render(() => <MemoryRouter history={history}><Route path="*" component={() => <Providers {...props} />} /></MemoryRouter>, root);
};
const row = (name: string) => within(getByRole(root, "region", { name }));
const claudeRow = () => row("Claude subscription");
const chatgptRow = () => row("ChatGPT subscription");
const loaded = () => waitFor(() => getByRole(root, "region", { name: "Claude subscription" }));
const button = (scope: ReturnType<typeof row>, name: string) => scope.getByRole<HTMLButtonElement>("button", { name });
/** A button that can be pressed: actions are off while the one before still runs. */
const enabled = (scope: ReturnType<typeof row>, name: string) => waitFor(() => {
  const found = button(scope, name);
  expect(found.disabled).toBe(false);
  return found;
});
const menuItems = (scope: ReturnType<typeof row>, provider: string) => {
  fireEvent.click(button(scope, `More for ${provider}`));
  return scope.getAllByRole("menuitem").map((item) => item.textContent);
};

it("shows each saved sign-in as signed in, expired or not signed in", async () => {
  saved.owned = [claude("expired")];
  mount();
  await loaded();
  expect(root.querySelector("h1")!.textContent).toBe("Providers");
  expect(root.textContent).toContain("The logins and API keys Mage uses to run models on this computer.");
  expect(claudeRow().getByText("Experimental")).toBeTruthy();
  expect(claudeRow().getByText("Sign-in expired")).toBeTruthy();
  expect(claudeRow().getByText("Agents can’t use Claude until you sign in again.")).toBeTruthy();
  expect(button(claudeRow(), "Sign in again")).toBeTruthy();
  expect(menuItems(claudeRow(), "Claude subscription")).toEqual(["Sign out"]);
  expect(chatgptRow().getByText("Not signed in")).toBeTruthy();
  expect(button(chatgptRow(), "Sign in")).toBeTruthy();
  expect(chatgptRow().queryByRole("button", { name: /More for/ })).toBeNull();
  expect(root.textContent).toContain("No keys saved.");
  expect(getByRole(root, "link", { name: "Local CLIs" }).getAttribute("href")).toBe("/settings/local-clis");
});

it("shows a working sign-in with Sign in again and Sign out in its menu", async () => {
  saved.owned = [chatgpt()];
  mount();
  await loaded();
  expect(chatgptRow().getByText("Signed in")).toBeTruthy();
  expect(chatgptRow().queryByRole("button", { name: "Sign in again" })).toBeNull();
  expect(menuItems(chatgptRow(), "ChatGPT subscription")).toEqual(["Sign in again", "Sign out"]);
});

it("shows skeleton rows while the logins load, then a Retry after a failed read", async () => {
  let fail!: (cause: Error) => void;
  vi.mocked(readAccess).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  mount();
  await waitFor(() => expect(getByRole(root, "status", { name: "Loading your logins" })).toBeTruthy());
  fail(new Error("offline"));
  const alert = await waitFor(() => getByRole(root, "alert"));
  expect(alert.textContent).toContain("Couldn’t read your logins.");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await loaded();
  expect(queryByRole(root, "alert")).toBeNull();
});

it("signs in again in one click, with no question, and reads the login again", async () => {
  saved.owned = [claude("expired")];
  vi.mocked(request).mockImplementation(async () => { saved.owned = [claude()]; return attempt("anthropic", "done"); });
  mount();
  await loaded();
  fireEvent.click(button(claudeRow(), "Sign in again"));
  await waitFor(() => expect(claudeRow().getByText("Signed in")).toBeTruthy());
  expect(request).toHaveBeenCalledWith("model-access/oauth/anthropic", "POST", { warningAccepted: true, replace: true });
  expect(claudeRow().queryByRole("alertdialog")).toBeNull();
});

it("signs in again from the menu of a working sign-in", async () => {
  saved.owned = [chatgpt()];
  vi.mocked(request).mockResolvedValue(attempt("openai-codex", "waiting-browser"));
  mount();
  await loaded();
  menuItems(chatgptRow(), "ChatGPT subscription");
  fireEvent.click(chatgptRow().getByRole("menuitem", { name: "Sign in again" }));
  await waitFor(() => expect(chatgptRow().getByText("Finish the sign-in in your browser")).toBeTruthy());
  expect(request).toHaveBeenCalledWith("model-access/oauth/openai-codex", "POST", { warningAccepted: true, replace: true });
});

const terms = "Anthropic terms do not allow a Claude subscription in third-party apps.";
const replacesKey = "This sign-in replaces your Anthropic API key. Mage keeps one login for Anthropic.";
/** The gateway's answers to a first Claude sign-in. */
const firstClaudeSignIn = async (_path: string, _method?: string, body?: unknown) => {
  if (!(body as { warningAccepted: boolean }).warningAccepted) throw new SetupError("warning_required", terms);
  return attempt("anthropic", "waiting-browser");
};

it("shows the terms box before a first Claude sign-in, and Cancel starts nothing", async () => {
  vi.mocked(request).mockImplementation(firstClaudeSignIn);
  mount();
  await loaded();
  fireEvent.click(button(claudeRow(), "Sign in"));
  const box = await waitFor(() => claudeRow().getByRole("alertdialog", { name: "Before you sign in to Claude" }));
  expect(box.textContent).toContain(terms);
  expect(box.textContent).not.toContain("API key.");
  expect(claudeRow().queryByRole("button", { name: "Sign in" })).toBeNull();
  fireEvent.click(within(box).getByRole("button", { name: "Cancel" }));
  expect(claudeRow().queryByRole("alertdialog")).toBeNull();
  expect(claudeRow().getByText("Not signed in")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(button(claudeRow(), "Sign in"));
  fireEvent.click(await waitFor(() => button(claudeRow(), "Sign in anyway")));
  await waitFor(() => expect(claudeRow().getByText("Finish the sign-in in your browser")).toBeTruthy());
  expect(request).toHaveBeenLastCalledWith("model-access/oauth/anthropic", "POST", { warningAccepted: true, replace: false });
});

it("says in the same box that a Claude sign-in replaces the saved Anthropic key", async () => {
  saved.owned = [apiKey("anthropic", "Anthropic")];
  vi.mocked(request).mockImplementation(firstClaudeSignIn);
  mount();
  await loaded();
  fireEvent.click(button(claudeRow(), "Sign in"));
  const box = await waitFor(() => claudeRow().getByRole("alertdialog"));
  expect(box.textContent).toContain(terms);
  expect(box.textContent).toContain(replacesKey);
  fireEvent.click(within(box).getByRole("button", { name: "Sign in anyway" }));
  await waitFor(() => expect(claudeRow().getByText("Finish the sign-in in your browser")).toBeTruthy());
  expect(request).toHaveBeenLastCalledWith("model-access/oauth/anthropic", "POST", { warningAccepted: true, replace: true });
});

it("signs in to ChatGPT with no box", async () => {
  vi.mocked(request).mockResolvedValue(attempt("openai-codex", "waiting-browser"));
  mount();
  await loaded();
  fireEvent.click(button(chatgptRow(), "Sign in"));
  await waitFor(() => expect(chatgptRow().getByText("Finish the sign-in in your browser")).toBeTruthy());
  expect(chatgptRow().queryByRole("alertdialog")).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it("shows an open attempt after a reload, takes the sign-in code and finishes", async () => {
  saved.owned = [claude("expired")];
  saved.attempts = [attempt("anthropic", "waiting-code")];
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (method !== "POST") return attempt("anthropic", "waiting-code");
    saved = { ...saved, owned: [claude()], attempts: [] };
    return attempt("anthropic", "done");
  });
  mount();
  await loaded();
  expect(claudeRow().getByText("Finish the sign-in in your browser")).toBeTruthy();
  expect(button(claudeRow(), "Cancel")).toBeTruthy();
  expect(claudeRow().queryByRole("button", { name: /More for|Sign in/ })).toBeNull();
  expect(claudeRow().queryByRole("textbox", { name: "Sign-in code" })).toBeNull();
  fireEvent.click(button(claudeRow(), "Browser didn’t return to Mage?"));
  fireEvent.input(claudeRow().getByRole("textbox", { name: "Sign-in code" }), { target: { value: "fake-code" } });
  fireEvent.click(button(claudeRow(), "Submit code"));
  await waitFor(() => expect(claudeRow().getByText("Signed in")).toBeTruthy());
  expect(request).toHaveBeenCalledWith("model-access/oauth/attempts/h-anthropic/answer", "POST", { code: "fake-code" });
});

it("offers no code field when the attempt takes no code", async () => {
  saved.attempts = [attempt("openai-codex", "waiting-browser")];
  vi.mocked(request).mockResolvedValue(attempt("openai-codex", "waiting-browser"));
  mount();
  await loaded();
  expect(chatgptRow().getByText("Finish the sign-in in your browser")).toBeTruthy();
  expect(chatgptRow().queryByRole("button", { name: "Browser didn’t return to Mage?" })).toBeNull();
});

it("keeps the saved sign-in after Cancel", async () => {
  saved.owned = [claude("expired")];
  vi.mocked(request).mockImplementation(async (path) => attempt("anthropic", path.endsWith("/cancel") ? "cancelled" : "waiting-browser"));
  mount();
  await loaded();
  fireEvent.click(button(claudeRow(), "Sign in again"));
  fireEvent.click(await enabled(claudeRow(), "Cancel"));
  await waitFor(() => expect(claudeRow().getByText("Sign-in expired")).toBeTruthy());
  expect(request).toHaveBeenCalledWith("model-access/oauth/attempts/h-anthropic/cancel", "POST", undefined);
  expect(signOutProvider).not.toHaveBeenCalled();
  expect(readAccess).toHaveBeenCalledTimes(2);
});

it("shows why a sign-in failed, and Try again keeps the saved sign-in's one click", async () => {
  saved.owned = [claude("expired")];
  vi.mocked(request).mockImplementation(async (_path, method) => method === "POST"
    ? attempt("anthropic", "waiting-browser")
    : attempt("anthropic", "failed", "The sign-in took too long. Try again."));
  mount();
  await loaded();
  fireEvent.click(button(claudeRow(), "Sign in again"));
  await waitFor(() => expect(claudeRow().getByRole("alert").textContent).toBe("Sign-in failed"), { timeout: 3_000 });
  expect(claudeRow().getByText("The sign-in took too long. Try again.")).toBeTruthy();
  await enabled(claudeRow(), "More for Claude subscription");
  expect(menuItems(claudeRow(), "Claude subscription")).toEqual(["Sign out"]);
  vi.mocked(request).mockClear();
  fireEvent.click(await enabled(claudeRow(), "Try again"));
  await waitFor(() => expect(claudeRow().getByText("Finish the sign-in in your browser")).toBeTruthy());
  expect(request).toHaveBeenCalledWith("model-access/oauth/anthropic", "POST", { warningAccepted: true, replace: true });
});

it("does not repeat Sign-in failed in the reason, and sends Try again with no saved sign-in as a first sign-in", async () => {
  vi.mocked(request).mockImplementation(async () => attempt("openai-codex", "failed", "Sign-in failed. Try again."));
  mount();
  await loaded();
  fireEvent.click(button(chatgptRow(), "Sign in"));
  await waitFor(() => expect(chatgptRow().getByText("Sign-in failed")).toBeTruthy());
  expect(chatgptRow().getByText("Try again.")).toBeTruthy();
  expect(chatgptRow().queryByRole("button", { name: /More for/ })).toBeNull();
  vi.mocked(request).mockClear();
  fireEvent.click(await enabled(chatgptRow(), "Try again"));
  await waitFor(() => expect(request).toHaveBeenCalledWith("model-access/oauth/openai-codex", "POST", { warningAccepted: false, replace: false }));
});

const dialog = (role: "dialog" | "alertdialog", name: string) => within(getByRole(document.body, role, { name }));

it("asks before a sign-out, shows an error in the dialog, and then shows the terms box again", async () => {
  saved.owned = [claude()];
  vi.mocked(signOutProvider)
    .mockRejectedValueOnce(new SetupError("provider_busy", "The provider is busy."))
    .mockImplementation(async () => { saved.owned = []; });
  vi.mocked(request).mockImplementation(firstClaudeSignIn);
  mount();
  await loaded();
  const open = () => {
    menuItems(claudeRow(), "Claude subscription");
    fireEvent.click(claudeRow().getByRole("menuitem", { name: "Sign out" }));
    return dialog("alertdialog", "Sign out of Claude?");
  };
  const first = open();
  expect(first.getByText("Agents that use your Claude subscription stop until you sign in again or pick another model.")).toBeTruthy();
  fireEvent.click(first.getByRole("button", { name: "Cancel" }));
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
  expect(signOutProvider).not.toHaveBeenCalled();
  const box = open();
  fireEvent.click(box.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(box.getByRole("alert").textContent).toBe("The provider is busy."));
  fireEvent.click(box.getByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(queryByRole(document.body, "alertdialog")).toBeNull());
  expect(claudeRow().getByText("Not signed in")).toBeTruthy();
  expect(signOutProvider).toHaveBeenLastCalledWith("anthropic");
  fireEvent.click(await enabled(claudeRow(), "Sign in"));
  await waitFor(() => expect(claudeRow().getByRole("alertdialog", { name: "Before you sign in to Claude" })).toBeTruthy());
});

const addKey = () => {
  fireEvent.click(button(within(getByRole(root, "region", { name: "API keys" })), "Add a key"));
  return dialog("dialog", "Add a key");
};
const pick = (box: ReturnType<typeof dialog>, name: string) => {
  fireEvent.click(box.getByRole("button", { name: /^Provider:/ }));
  fireEvent.click(box.getByRole("option", { name }));
};
const typeKey = (box: ReturnType<typeof dialog>, value: string) => fireEvent.input(box.getByLabelText("API key"), { target: { value } });

it("lists the saved keys with their hints", async () => {
  saved.owned = [apiKey("openrouter", "OpenRouter", "sk-o…4f2a"), apiKey("deepseek", "DeepSeek")];
  mount();
  await loaded();
  expect(row("OpenRouter API key").getByText("sk-o…4f2a")).toBeTruthy();
  expect(menuItems(row("OpenRouter API key"), "OpenRouter")).toEqual(["Replace key", "Remove key"]);
  expect(row("DeepSeek API key")).toBeTruthy();
  expect(root.textContent).not.toContain("No keys saved.");
});

it("adds a key from the onboarding providers, in their order and with search", async () => {
  vi.mocked(request).mockImplementation(async () => { saved.owned = [apiKey("zeta", "Zeta Labs", "sk-z…0001")]; return {}; });
  mount();
  await loaded();
  const box = addKey();
  expect(button(box, "Save key").disabled).toBe(true);
  fireEvent.click(box.getByRole("button", { name: "Provider: Select a provider" }));
  expect(box.getAllByRole("option").map((option) => option.textContent)).toEqual(
    ["Anthropic", "OpenAI", "Google", "OpenRouter", "Z.AI", "OpenCode", "DeepSeek", "Abacus", "Zeta Labs"]);
  fireEvent.input(box.getByRole("combobox", { name: "Search providers" }), { target: { value: "zeta" } });
  fireEvent.click(box.getByRole("option", { name: "Zeta Labs" }));
  typeKey(box, "fake-zeta-key-0001");
  fireEvent.click(button(box, "Save key"));
  await waitFor(() => expect(row("Zeta Labs API key")).toBeTruthy());
  expect(queryByRole(document.body, "dialog", { name: "Add a key" })).toBeNull();
  expect(request).toHaveBeenCalledWith("model-access/api-key", "POST", { provider: "zeta", key: "fake-zeta-key-0001", replace: false });
  expect(document.body.textContent).not.toContain("fake-zeta-key-0001");
});

const replacesSignIn = "This key replaces your Claude subscription sign-in. Mage keeps one login for Anthropic.";

it.each(["ok", "expired"] as const)("warns that an Anthropic key replaces a Claude sign-in that is %s", async (status) => {
  saved.owned = [claude(status)];
  vi.mocked(request).mockResolvedValue({});
  mount();
  await loaded();
  let box = addKey();
  pick(box, "OpenAI");
  expect(box.queryByText(replacesSignIn)).toBeNull();
  pick(box, "Anthropic");
  expect(box.getByText(replacesSignIn)).toBeTruthy();
  expect(box.queryByRole("button", { name: "Save key" })).toBeNull();
  typeKey(box, "fake-anthropic-key");
  fireEvent.click(button(box, "Cancel"));
  expect(request).not.toHaveBeenCalled();
  box = addKey();
  pick(box, "Anthropic");
  typeKey(box, "fake-anthropic-key");
  fireEvent.click(button(box, "Replace sign-in"));
  await waitFor(() => expect(request).toHaveBeenCalledWith("model-access/api-key", "POST", { provider: "anthropic", key: "fake-anthropic-key", replace: true }));
});

it("asks before it replaces a saved key, and keeps the dialog open on a refused key", async () => {
  saved.owned = [apiKey("openai", "OpenAI")];
  vi.mocked(request).mockImplementation(async (_path, _method, body) => {
    if (!(body as { replace: boolean }).replace) throw new SetupError("replacement_required", "replacement_required");
    throw new SetupError("key_check_failed", "The API key check failed.");
  });
  mount();
  await loaded();
  const box = addKey();
  pick(box, "OpenAI");
  typeKey(box, "fake-openai-key");
  fireEvent.click(button(box, "Save key"));
  const question = await waitFor(() => within(box.getByRole("alertdialog", { name: "Confirm the replacement" })));
  expect(question.getByText("Replace the current credential for this provider?")).toBeTruthy();
  fireEvent.click(question.getByRole("button", { name: "Cancel" }));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(await enabled(box, "Save key"));
  fireEvent.click(within(await waitFor(() => box.getByRole("alertdialog"))).getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(box.getByRole("alert").textContent).toBe("The API key check failed."));
  expect(box.getByLabelText("API key")).toBeTruthy();
});

it("replaces a saved key from its menu, with only the key field", async () => {
  saved.owned = [apiKey("openrouter", "OpenRouter", "sk-o…4f2a")];
  vi.mocked(request).mockImplementation(async () => { saved.owned = [apiKey("openrouter", "OpenRouter", "sk-o…9999")]; return {}; });
  mount();
  await loaded();
  menuItems(row("OpenRouter API key"), "OpenRouter");
  fireEvent.click(row("OpenRouter API key").getByRole("menuitem", { name: "Replace key" }));
  const box = dialog("dialog", "Replace the OpenRouter key");
  expect(box.queryByRole("button", { name: /^Provider:/ })).toBeNull();
  typeKey(box, "fake-openrouter-key-9999");
  fireEvent.click(button(box, "Save key"));
  await waitFor(() => expect(row("OpenRouter API key").getByText("sk-o…9999")).toBeTruthy());
  expect(request).toHaveBeenCalledWith("model-access/api-key", "POST", { provider: "openrouter", key: "fake-openrouter-key-9999", replace: true });
});

it("asks before it removes a key", async () => {
  saved.owned = [apiKey("openrouter", "OpenRouter")];
  vi.mocked(signOutProvider).mockImplementation(async () => { saved.owned = []; });
  mount();
  await loaded();
  const open = () => {
    menuItems(row("OpenRouter API key"), "OpenRouter");
    fireEvent.click(row("OpenRouter API key").getByRole("menuitem", { name: "Remove key" }));
    return dialog("alertdialog", "Remove the OpenRouter key?");
  };
  const first = open();
  expect(first.getByText("Agents that use it stop until you add a key again. Mage doesn’t delete the key at OpenRouter.")).toBeTruthy();
  fireEvent.click(first.getByRole("button", { name: "Cancel" }));
  expect(signOutProvider).not.toHaveBeenCalled();
  fireEvent.click(open().getByRole("button", { name: "Remove key" }));
  await waitFor(() => expect(root.textContent).toContain("No keys saved."));
  expect(signOutProvider).toHaveBeenCalledWith("openrouter");
});

it("shows a failed Cancel under the waiting row", async () => {
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.endsWith("/cancel")) throw new SetupError("request_failed", "Couldn’t reach the gateway.");
    return attempt("openai-codex", "waiting-browser");
  });
  mount();
  await loaded();
  fireEvent.click(button(chatgptRow(), "Sign in"));
  fireEvent.click(await enabled(chatgptRow(), "Cancel"));
  await waitFor(() => expect(chatgptRow().getByRole("alert").textContent).toBe("Couldn’t reach the gateway."));
  expect(chatgptRow().getByText("Finish the sign-in in your browser")).toBeTruthy();
});

it("turns row menus off until the logins are read again, so a stale Sign out cannot delete the new key", async () => {
  saved.owned = [claude()];
  vi.mocked(request).mockImplementation(async () => {
    saved.owned = [apiKey("anthropic", "Anthropic")];
    return {};
  });
  mount();
  await loaded();
  let finishRead!: () => void;
  vi.mocked(readAccess).mockImplementation(() => new Promise((resolve) => { finishRead = () => resolve(structuredClone(saved)); }));
  const box = addKey();
  pick(box, "Anthropic");
  typeKey(box, "fake-anthropic-key");
  fireEvent.click(button(box, "Replace sign-in"));
  await waitFor(() => expect(queryByRole(document.body, "dialog", { name: "Add a key" })).toBeNull());
  await waitFor(() => expect(button(claudeRow(), "More for Claude subscription").disabled).toBe(true));
  finishRead();
  await waitFor(() => expect(claudeRow().getByText("Not signed in")).toBeTruthy());
  expect((await enabled(row("Anthropic API key"), "More for Anthropic")).disabled).toBe(false);
});

it("keeps the Remove key dialog open with the error of a refused removal", async () => {
  saved.owned = [apiKey("openrouter", "OpenRouter")];
  vi.mocked(signOutProvider).mockRejectedValue(new SetupError("provider_busy", "The provider is busy."));
  mount();
  await loaded();
  menuItems(row("OpenRouter API key"), "OpenRouter");
  fireEvent.click(row("OpenRouter API key").getByRole("menuitem", { name: "Remove key" }));
  const box = dialog("alertdialog", "Remove the OpenRouter key?");
  fireEvent.click(box.getByRole("button", { name: "Remove key" }));
  await waitFor(() => expect(box.getByRole("alert").textContent).toBe("The provider is busy."));
  expect(row("OpenRouter API key")).toBeTruthy();
});

it("keeps the menu of a key off while a sign-in that replaces it is open", async () => {
  saved.owned = [apiKey("anthropic", "Anthropic"), apiKey("openrouter", "OpenRouter")];
  saved.attempts = [attempt("anthropic", "waiting-browser")];
  let finished = false;
  vi.mocked(request).mockImplementation(async () => {
    if (!finished) return attempt("anthropic", "waiting-browser");
    saved = { ...saved, owned: [claude()], attempts: [] };
    return attempt("anthropic", "done");
  });
  mount();
  await loaded();
  expect(button(row("Anthropic API key"), "More for Anthropic").disabled).toBe(true);
  expect(button(row("OpenRouter API key"), "More for OpenRouter").disabled).toBe(false);
  finished = true;
  await waitFor(() => expect(claudeRow().getByText("Signed in")).toBeTruthy(), { timeout: 3_000 });
});

const onMultiUser = (localClis = false) => setCapabilitiesForTests({ multiUser: true, modelAccess: true, localClis });

it("speaks of the gateway on a multi-user one, and warns about a shared subscription", async () => {
  onMultiUser();
  saved.owned = [claude(), apiKey("openrouter", "OpenRouter")];
  mount();
  await loaded();
  expect(root.textContent).toContain("The logins and API keys Mage uses to run models on this gateway.");
  const warning = within(getByRole(root, "region", { name: "Subscriptions" })).getByRole("note");
  expect(warning.textContent).toBe("A personal subscription shared by a team reaches its limits faster, and the provider can limit or close the account. For a team, use API keys.");
  expect(warning.compareDocumentPosition(getByRole(root, "region", { name: "Claude subscription" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(root.textContent).toContain("Claude Code, Codex and other CLIs keep their own logins.");
  expect(root.textContent).not.toContain("See them in");

  menuItems(claudeRow(), "Claude subscription");
  fireEvent.click(claudeRow().getByRole("menuitem", { name: "Sign out" }));
  const signOut = dialog("alertdialog", "Sign out of Claude?");
  expect(signOut.getByText("This affects everyone on this gateway. Agents that use the Claude subscription stop until a superadmin signs in again, or until their model changes.")).toBeTruthy();
  fireEvent.click(signOut.getByRole("button", { name: "Cancel" }));

  menuItems(row("OpenRouter API key"), "OpenRouter");
  fireEvent.click(row("OpenRouter API key").getByRole("menuitem", { name: "Remove key" }));
  expect(dialog("alertdialog", "Remove the OpenRouter key?").getByText(
    "This affects everyone on this gateway. Agents that use this key stop until a superadmin adds a key again. Mage doesn’t delete the key at OpenRouter.")).toBeTruthy();
});

it("links to Server CLIs from a multi-user gateway that shows them", async () => {
  onMultiUser(true);
  mount();
  await loaded();
  expect(root.textContent).toContain("keep their own logins. See them in Server CLIs.");
  expect(getByRole(root, "link", { name: "Server CLIs" }).getAttribute("href")).toBe("/settings/admin/server-clis");
});

const claudeLink = "https://claude.ai/oauth/authorize?state=fake-state";
const chatgptLink = "https://auth.openai.com/codex/device";
const externalLink = (scope: ReturnType<typeof row>, name: string) => {
  const link = scope.getByRole("link", { name });
  return [link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")];
};

it("waits for Claude with a link and an open code field, also after a reload, and takes the code", async () => {
  onMultiUser();
  const waiting: Attempt = { ...attempt("anthropic", "waiting-code"), authUrl: claudeLink };
  saved.attempts = [waiting];
  const open = vi.spyOn(window, "open");
  vi.mocked(request).mockImplementation(async (_path, method) => {
    if (method !== "POST") return structuredClone(waiting);
    // The gateway drops the link once it has the code.
    return attempt("anthropic", "waiting-browser");
  });
  mount();
  await loaded();
  expect(claudeRow().getByText("Finish the sign-in in your browser")).toBeTruthy();
  expect(externalLink(claudeRow(), "Open the Claude sign-in page")).toEqual([claudeLink, "_blank", "noopener noreferrer"]);
  expect(claudeRow().getByText("Sign in, copy the code that Claude shows, and paste it here.")).toBeTruthy();
  expect(claudeRow().queryByRole("button", { name: /Browser didn’t return/ })).toBeNull();
  expect(button(claudeRow(), "Cancel")).toBeTruthy();
  fireEvent.input(claudeRow().getByRole("textbox", { name: "Sign-in code" }), { target: { value: "fake-code" } });
  fireEvent.click(button(claudeRow(), "Submit code"));
  await waitFor(() => expect(claudeRow().getByText("Connecting to Claude…")).toBeTruthy());
  expect(claudeRow().queryByRole("link")).toBeNull();
  expect(claudeRow().queryByRole("textbox")).toBeNull();
  expect(button(claudeRow(), "Cancel")).toBeTruthy();
  expect(request).toHaveBeenCalledWith("model-access/oauth/attempts/h-anthropic/answer", "POST", { code: "fake-code" });
  expect(open).not.toHaveBeenCalled();
});

it("waits for ChatGPT with a link, a code to copy and the help line, once the gateway has them", async () => {
  onMultiUser();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  vi.mocked(request).mockImplementation(async (_path, method) => method === "POST"
    ? attempt("openai-codex", "waiting-browser")
    : { ...attempt("openai-codex", "waiting-browser"), authUrl: chatgptLink, userCode: "ABCD-12345" });
  mount();
  await loaded();
  fireEvent.click(button(chatgptRow(), "Sign in"));
  await waitFor(() => expect(chatgptRow().getByText("Connecting to ChatGPT…")).toBeTruthy());
  await waitFor(() => expect(chatgptRow().getByText("ABCD-12345")).toBeTruthy(), { timeout: 3_000 });
  expect(chatgptRow().getByText("Finish the sign-in in your browser")).toBeTruthy();
  expect(externalLink(chatgptRow(), "Open the ChatGPT sign-in page")).toEqual([chatgptLink, "_blank", "noopener noreferrer"]);
  expect(chatgptRow().getByText("Enter this code on that page:")).toBeTruthy();
  expect(chatgptRow().getByText("Does ChatGPT refuse the code? Turn on device code sign-in in the ChatGPT security settings, or ask the admin of your ChatGPT workspace.")).toBeTruthy();
  expect(chatgptRow().queryByRole("textbox")).toBeNull();
  fireEvent.click(button(chatgptRow(), "Copy"));
  await waitFor(() => expect(button(chatgptRow(), "Copied")).toBeTruthy());
  expect(writeText).toHaveBeenCalledWith("ABCD-12345");
  vi.unstubAllGlobals();
});

it("says that another superadmin is signing in", async () => {
  onMultiUser();
  const busy = "Another superadmin is signing in to this provider. Try again in a few minutes.";
  vi.mocked(request).mockRejectedValue(new SetupError("provider_busy", busy));
  mount();
  await loaded();
  fireEvent.click(button(chatgptRow(), "Sign in"));
  await waitFor(() => expect(chatgptRow().getByText(busy)).toBeTruthy());
});

it("keeps a typed code of the single-user page while its field is closed", async () => {
  saved.attempts = [attempt("anthropic", "waiting-code")];
  vi.mocked(request).mockResolvedValue(attempt("anthropic", "waiting-code"));
  mount();
  await loaded();
  const toggle = () => fireEvent.click(button(claudeRow(), "Browser didn’t return to Mage?"));
  toggle();
  fireEvent.input(claudeRow().getByRole("textbox", { name: "Sign-in code" }), { target: { value: "half-a-code" } });
  toggle();
  toggle();
  expect(claudeRow().getByRole<HTMLInputElement>("textbox", { name: "Sign-in code" }).value).toBe("half-a-code");
});

it("keeps the ChatGPT code on screen when the browser has no clipboard", async () => {
  onMultiUser();
  vi.stubGlobal("navigator", { userAgent: navigator.userAgent });
  const waiting: Attempt = { ...attempt("openai-codex", "waiting-browser"), authUrl: chatgptLink, userCode: "ABCD-12345" };
  saved.attempts = [waiting];
  vi.mocked(request).mockResolvedValue(waiting);
  const failed = vi.fn();
  window.addEventListener("error", failed);
  mount();
  await loaded();
  fireEvent.click(button(chatgptRow(), "Copy"));
  await Promise.resolve();
  expect(failed).not.toHaveBeenCalled();
  expect(chatgptRow().getByText("ABCD-12345")).toBeTruthy();
  expect(button(chatgptRow(), "Copy")).toBeTruthy();
  window.removeEventListener("error", failed);
  vi.unstubAllGlobals();
});

// This computer is single-user: every text and every call is that of the linked gateway.
it("reads and changes only the logins of the linked gateway that it has", async () => {
  const prefix = "relay/gateways/Harbor/api/model-access";
  saved.owned = [claude(), apiKey("openrouter", "OpenRouter")];
  saved.attempts = [{ ...attempt("openai-codex", "waiting-browser"), authUrl: chatgptLink, userCode: "ABCD-12345" }];
  vi.mocked(request).mockImplementation(async (path) => path.includes("oauth/attempts")
    ? attempt("openai-codex", path.endsWith("/cancel") ? "cancelled" : "waiting-browser") : attempt("anthropic", "done"));
  mount({ gateway: "Harbor", localClis: true });
  await loaded();
  expect(root.textContent).toContain("on this gateway.");
  expect(getByRole(root, "link", { name: "Server CLIs" }).getAttribute("href")).toBe("/settings/admin/server-clis?gateway=Harbor");
  expect(readAccess).toHaveBeenCalledWith("Harbor");

  fireEvent.click(button(chatgptRow(), "Cancel"));
  await waitFor(() => expect(request).toHaveBeenCalledWith(`${prefix}/oauth/attempts/h-openai-codex/cancel`, "POST", undefined));
  await enabled(claudeRow(), "More for Claude subscription");
  menuItems(claudeRow(), "Claude subscription");
  fireEvent.click(claudeRow().getByRole("menuitem", { name: "Sign in again" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(`${prefix}/oauth/anthropic`, "POST", { warningAccepted: true, replace: true }));

  // Each read draws the key rows again.
  const keyMenuReady = async (reads: number) => {
    await waitFor(() => expect(readAccess).toHaveBeenCalledTimes(reads));
    await waitFor(() => expect(button(row("OpenRouter API key"), "More for OpenRouter").disabled).toBe(false));
    menuItems(row("OpenRouter API key"), "OpenRouter");
  };
  await keyMenuReady(3);
  fireEvent.click(row("OpenRouter API key").getByRole("menuitem", { name: "Replace key" }));
  const form = dialog("dialog", "Replace the OpenRouter key");
  fireEvent.input(form.getByLabelText("API key"), { target: { value: "fake-key" } });
  fireEvent.click(form.getByRole("button", { name: "Save key" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(`${prefix}/api-key`, "POST", { provider: "openrouter", key: "fake-key", replace: true }));

  await keyMenuReady(4);
  fireEvent.click(row("OpenRouter API key").getByRole("menuitem", { name: "Remove key" }));
  fireEvent.click(dialog("alertdialog", "Remove the OpenRouter key?").getByRole("button", { name: "Remove key" }));
  await waitFor(() => expect(signOutProvider).toHaveBeenCalledWith("openrouter", "Harbor"));
  expect(vi.mocked(request).mock.calls.filter(([path]) => !path.startsWith(`${prefix}/`))).toEqual([]);
});
