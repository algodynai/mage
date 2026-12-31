// @vitest-environment jsdom
import { findByRole, fireEvent, getByLabelText, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { A, Route, Router } from "@solidjs/router";
import { ribbonAvatarSchema } from "@mage/shared/ribbon-avatar";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { PageToolbarSlot } from "../components/PageToolbar";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { resetSidebarArrangementForTests, sidebarArrangement } from "../lib/sidebar-arrangement";
import { NewAgent } from "./NewAgent";

let dispose: (() => void) | undefined;
// The app shell draws the page's toolbar; tests draw it the same way.
const Shell = (props: { children: unknown }) => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header>{props.children as never}</>}</PageToolbarSlot>;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-mage-desktop");
  resetSidebarArrangementForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ALG-815 Testing Decisions, approved in Thinh's Groom GO, cover the form and its create request.
it("protects the draft and creates with the selected gateway's model and optional folder", async () => {
  history.replaceState(null, "", "/agents/new");
  document.documentElement.setAttribute("data-mage-desktop", "");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const writes: Array<{ path: string; body: unknown }> = [];
  let reply!: (response: Response) => void;
  vi.stubGlobal("fetch", async (path: string, options: RequestInit) => {
    if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }, { name: "west" }] });
    if (path.endsWith("/permissions")) return Response.json({ canCreate: !path.includes("/west/") });
    if (path === "/api/model-access") return Response.json({ external: [], owned: [{ providerId: "openai", type: "api_key" }] });
    if (path.endsWith("/models")) {
      const linked = path.includes("/east/");
      return Response.json({ models: [{ provider: linked ? "anthropic" : "openai", model: linked ? "reed" : "oak", name: linked ? "Reed" : "Oak", source: "owned", credentialType: "api_key", ready: true }] });
    }
    if (path.endsWith("/agents") && options.method === "POST") {
      writes.push({ path, body: JSON.parse(String(options.body)) });
      return new Promise<Response>((resolve) => { reply = resolve; });
    }
    return Response.json({}, { status: 404 });
  });
  dispose = render(() => <Shell><Router>
    <Route path="/agents/new" component={NewAgent} />
    <Route path="/agents" component={() => <h1>Agents</h1>} />
    <Route path="/chat/:agentId" component={() => <h1>Chat opened</h1>} />
  </Router></Shell>, document.body);

  const byRole = (role: string, name: string | RegExp) => getByRole(document.body, role, { name });
  const create = byRole("button", "Create agent") as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  const role = byRole("textbox", /^Role/);
  fireEvent.input(role, { target: { value: "Garden planner" } });
  const name = byRole("textbox", "Name");
  fireEvent.click(document.body);
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
  fireEvent.keyDown(role, { key: "Escape" });
  expect(byRole("alertdialog", "Discard this new agent?")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(byRole("button", "Keep editing")));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
  expect(writes).toHaveLength(0);
  fireEvent.input(name, { target: { value: "Garden Guide" } });
  expect(byRole("heading", "Garden Guide")).toBeTruthy();
  const description = byRole("textbox", /^Description/) as HTMLTextAreaElement;
  expect(description.tagName).toBe("TEXTAREA");
  expect(description.maxLength).toBe(2000);
  fireEvent.input(description, { target: { value: "Plan the beds.\nTrack the harvest." } });

  const pickModel = async (provider: string, local: boolean) => {
    await waitFor(() => expect((byRole("button", /^Model:/) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(byRole("button", /^Model:/));
    await waitFor(() => expect(Boolean(queryByRole(document.body, "button", { name: "Add model access" }))).toBe(local));
    const search = byRole("combobox", "Search models");
    fireEvent.input(search, { target: { value: provider } });
    fireEvent.keyDown(search, { key: "Enter" });
  };
  await pickModel("openai", true);
  expect(create.disabled).toBe(false);
  expect(queryByRole(document.body, "checkbox", { name: "Choose folder" })).toBeNull();
  expect(queryByRole(document.body, "radio", { name: "west" })).toBeNull();
  fireEvent.click(byRole("radio", "east"));
  await waitFor(() => expect(create.disabled).toBe(true));
  fireEvent.click(byRole("checkbox", "Choose folder"));
  fireEvent.input(byRole("textbox", "Agent folder"), { target: { value: "~/discarded" } });
  fireEvent.click(byRole("radio", "This computer"));
  expect(queryByRole(document.body, "checkbox", { name: "Choose folder" })).toBeNull();
  fireEvent.click(byRole("radio", "east"));
  expect((byRole("checkbox", "Choose folder") as HTMLInputElement).checked).toBe(false);
  await pickModel("anthropic", false);
  fireEvent.click(create);
  await waitFor(() => expect(writes).toHaveLength(1));
  fireEvent.keyDown(name, { key: "Escape" });
  fireEvent.click(byRole("button", "Back"));
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
  expect(location.pathname).toBe("/agents/new");
  const screen = byRole("dialog", "Agent creation");
  expect(within(screen).getByRole("status").textContent).toContain("Crafting Garden Guide");
  reply(Response.json({ message: "The discovery rules do not allow this agent." }, { status: 409 }));
  expect((await findByRole(document.body, "alert")).textContent).toBe("The discovery rules do not allow this agent.");
  expect(queryByRole(document.body, "dialog", { name: "Agent creation" })).toBeNull();
  expect(writes[0].body).not.toHaveProperty("folder");
  fireEvent.click(byRole("checkbox", "Choose folder"));
  const folder = byRole("textbox", "Agent folder");
  expect((folder as HTMLInputElement).value).toBe("");
  expect(create.disabled).toBe(true);
  fireEvent.input(folder, { target: { value: "garden-guide" } });
  fireEvent.click(create);
  expect(writes).toHaveLength(1);
  expect(byRole("alert", "").textContent).toContain("absolute folder path");
  fireEvent.input(folder, { target: { value: "  ~/garden-guide  " } });
  fireEvent.click(create);
  await waitFor(() => expect(writes).toHaveLength(2));
  reply(Response.json({ message: "The parent folder must already exist on the gateway." }, { status: 400 }));
  expect((await findByRole(document.body, "alert")).textContent).toBe("The parent folder must already exist on the gateway.");
  fireEvent.click(create);
  await waitFor(() => expect(writes).toHaveLength(3));
  reply(Response.json({ id: "garden-guide" }, { status: 201 }));
  const finish = await findByRole(document.body, "heading", { name: "Garden Guide is ready." });
  expect(finish).toBeTruthy();
  expect(location.pathname).toBe("/agents/new");
  await waitFor(() => expect(byRole("heading", "Chat opened")).toBeTruthy(), { timeout: 1800 });
  expect(location.pathname).toBe("/chat/garden-guide%40east");
  expect(writes[0]).toEqual({ path: "/api/relay/gateways/east/api/agent-management/agents", body: expect.objectContaining({ name: "Garden Guide", role: "Garden planner", purpose: "Plan the beds.\nTrack the harvest.", avatar: 1, model: { provider: "anthropic", model: "reed", source: "owned" } }) });
  expect(writes[1]).toEqual({ path: writes[0].path, body: { ...(writes[0].body as object), folder: "~/garden-guide" } });
  expect(writes[2]).toEqual(writes[1]);
});

it("keeps ribbon choices on an older linked gateway and sends uploads with an integer", async () => {
  history.replaceState(null, "", "/agents/new");
  vi.stubGlobal("scrollTo", vi.fn());
  const uploads: FormData[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "east" }] });
    if (path.endsWith("/permissions")) return Response.json({ canCreate: path.includes("/east/") });
    if (path.endsWith("/models")) return Response.json({ models: [{ provider: "openai", model: "oak", name: "Oak", source: "owned", credentialType: "api_key", ready: true }] });
    if (path.endsWith("/east/api/agent-management/agents") && init?.method === "POST") {
      if (init.body instanceof FormData) uploads.push(init.body);
      return Response.json({ message: "Fixture stopped the create." }, { status: 409 });
    }
    return Response.json({}, { status: 404 });
  });
  const prototype = HTMLDialogElement.prototype;
  const showModal = Object.getOwnPropertyDescriptor(prototype, "showModal");
  const close = Object.getOwnPropertyDescriptor(prototype, "close");
  Object.defineProperties(prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  try {
    dispose = render(() => <Router><Route path="/agents/new" component={NewAgent} /></Router>, document.body);
    const button = (name: string | RegExp) => getByRole(document.body, "button", { name });
    fireEvent.input(getByRole(document.body, "textbox", { name: "Name" }), { target: { value: "Linked guide" } });
    await waitFor(() => expect((button(/^Model:/) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button(/^Model:/));
    fireEvent.keyDown(getByRole(document.body, "combobox", { name: "Search models" }), { key: "Enter" });

    fireEvent.click(button("Customize avatar"));
    const dialog = within(getByRole(document.body, "dialog", { name: "Customize avatar" }));
    fireEvent.click(dialog.getByRole("button", { name: "Surprise me" }));
    fireEvent.click(dialog.getByRole("button", { name: "Save avatar" }));
    fireEvent.click(button("Create agent"));
    expect((await findByRole(document.body, "alert")).textContent).toContain("This gateway does not support ribbon choices.");
    expect(uploads).toHaveLength(0);

    const image = new File(["image bytes"], "face.png", { type: "image/png" });
    fireEvent.change(getByLabelText(document.body, "Avatar image"), { target: { files: [image] } });
    fireEvent.click(button("Create agent"));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(JSON.parse(String(uploads[0].get("fields")))).toMatchObject({ avatar: 1 });
    expect(uploads[0].get("image")).toBe(image);
  } finally {
    dispose?.();
    dispose = undefined;
    if (showModal) Object.defineProperty(prototype, "showModal", showModal);
    else Reflect.deleteProperty(prototype, "showModal");
    if (close) Object.defineProperty(prototype, "close", close);
    else Reflect.deleteProperty(prototype, "close");
  }
});

it("submits and retries with the same UUID on plain HTTP", async () => {
  history.replaceState(null, "", "/agents/new");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const requestIds: string[] = [];
  vi.stubGlobal("fetch", async (path: string, options: RequestInit) => {
    if (path === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (path === "/api/agent-management/permissions") return Response.json({ canCreate: true });
    if (path === "/api/agent-management/models") {
      return Response.json({ models: [{ provider: "openai", model: "oak", name: "Oak", source: "owned", credentialType: "api_key", ready: true }] });
    }
    if (path === "/api/agent-management/agents" && options.method === "POST") {
      requestIds.push(JSON.parse(String(options.body)).requestId);
      if (requestIds.length === 1) throw new TypeError("Connection lost");
      return Response.json({ id: "orchard-guide" }, { status: 200 });
    }
    return Response.json({}, { status: 404 });
  });
  dispose = render(() => <Router>
    <Route path="/agents/new" component={NewAgent} />
    <Route path="/chat/:agentId" component={() => <h1>Chat opened</h1>} />
  </Router>, document.body);

  const byRole = (role: string, name: string | RegExp) => getByRole(document.body, role, { name });
  fireEvent.input(byRole("textbox", "Name"), { target: { value: "Orchard Guide" } });
  const model = byRole("button", /^Model:/) as HTMLButtonElement;
  await waitFor(() => expect(model.disabled).toBe(false));
  fireEvent.click(model);
  fireEvent.keyDown(byRole("combobox", "Search models"), { key: "Enter" });
  const create = byRole("button", "Create agent");
  fireEvent.click(create);

  await waitFor(() => expect(getByRole(document.body, "alert").textContent).toBe("Could not reach the gateway. Try again."));
  expect(requestIds).toEqual([expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)]);
  fireEvent.click(create);

  await waitFor(() => expect(byRole("heading", "Chat opened")).toBeTruthy());
  expect(location.pathname).toBe("/chat/orchard-guide");
  expect(requestIds).toEqual([requestIds[0], requestIds[0]]);
});

// ALG-1088 Testing Decisions (Groom GO on the issue) approve the New agent page seam: the rendered page against a stubbed gateway.
type Row = { provider: string; model: string; name: string; source: string; runtime?: string; credentialType: string; ready: boolean; default?: boolean };
// An older linked gateway still flags a default row.
const heron: Row = { provider: "anthropic", model: "heron", name: "Heron", source: "owned", runtime: "claude-cli", credentialType: "api_key", ready: true, default: true };
const linden: Row = { provider: "openai", model: "linden", name: "Linden", source: "owned", credentialType: "api_key", ready: true };
const byRole = (role: string, name: string | RegExp) => getByRole(document.body, role, { name });

function stubGateways(options: {
  linked?: string[];
  canCreate?: (gateway: string | undefined) => boolean;
  models?: (gateway: string | undefined) => Row[] | Response;
  create?: (gateway: string | undefined, body: Record<string, unknown>) => Response;
  ribbonAvatars?: boolean;
} = {}) {
  const created: Array<{ gateway?: string; image?: FormDataEntryValue | null; body: { model?: unknown } & Record<string, unknown> }> = [];
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/relay/gateways") return Response.json({ gateways: (options.linked ?? []).map((name) => ({ name })) });
    const match = /^(?:\/api\/relay\/gateways\/([^/]+))?\/api\/agent-management\/(permissions|models|agents)$/.exec(path);
    if (!match) return Response.json({}, { status: 404 });
    const [, gateway, kind] = match;
    if (kind === "permissions") return Response.json({ canCreate: options.canCreate?.(gateway) ?? true, ribbonAvatars: options.ribbonAvatars });
    if (kind === "models") {
      const reply = options.models?.(gateway) ?? [heron, linden];
      return reply instanceof Response ? reply : Response.json({ models: reply });
    }
    const form = init?.body instanceof FormData ? init.body : undefined;
    const body = JSON.parse(String(form ? form.get("fields") : init?.body));
    created.push({ gateway, image: form?.get("image"), body });
    return options.create?.(gateway, body) ?? Response.json({ id: "nora" });
  });
  return created;
}

function mountPage() {
  history.replaceState(null, "", "/agents/new");
  dispose = render(() => <Shell><Router root={(shell) => <><A href="/agents">Agents link</A>{shell.children}</>}>
    <Route path="/agents/new" component={NewAgent} />
    <Route path="/agents" component={() => <h1>Agents</h1>} />
    <Route path="/chat/:agentId" component={() => <h1>Chat opened</h1>} />
  </Router></Shell>, document.body);
}

const modelTrigger = () => byRole("button", /^Model:/) as HTMLButtonElement;
const modelReady = () => waitFor(() => expect(modelTrigger().disabled).toBe(false));

const pickOption = (name: RegExp) => {
  fireEvent.click(modelTrigger());
  fireEvent.click(byRole("option", name));
};
const createButton = () => byRole("button", "Create agent") as HTMLButtonElement;

// ALG-1264 "Testing Decisions": no model is preselected.
it("opens with no model, and keeps Create disabled until one is picked", async () => {
  const created = stubGateways();
  mountPage();
  await modelReady();
  expect(modelTrigger().textContent).toContain("Select a model");
  fireEvent.input(byRole("textbox", "Name"), { target: { value: "Nora" } });
  expect(createButton().disabled).toBe(true);
  pickOption(/Heron/);
  expect(createButton().disabled).toBe(false);
  fireEvent.click(createButton());
  await waitFor(() => expect(created).toHaveLength(1));
  expect(created[0].body.model).toStrictEqual({ provider: "anthropic", model: "heron", source: "owned", runtime: "claude-cli" });
});

it("leaves an untouched form without asking, and asks once a model is picked", async () => {
  stubGateways();
  mountPage();
  await modelReady();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(byRole("heading", "Agents")).toBeTruthy());
  dispose?.();
  document.body.replaceChildren();

  mountPage();
  await modelReady();
  pickOption(/Linden/);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(byRole("alertdialog", "Discard this new agent?")).toBeTruthy();
  expect(location.pathname).toBe("/agents/new");
});

it("keeps a picked model on a gateway that has it, and empties the field on one that does not", async () => {
  const finch: Row = { provider: "google", model: "finch", name: "Finch", source: "owned", credentialType: "api_key", ready: true };
  stubGateways({ linked: ["Mac-Studio", "Orchard"], models: (gateway) => gateway === "Orchard" ? [finch] : [heron, linden] });
  mountPage();
  await modelReady();
  pickOption(/Linden/);
  fireEvent.click(byRole("radio", "Mac-Studio"));
  await modelReady();
  expect(modelTrigger().textContent).toContain("Linden");
  fireEvent.click(byRole("radio", "Orchard"));
  await waitFor(() => expect(modelTrigger().textContent).toContain("Select a model"));
  await modelReady();
  expect(createButton().disabled).toBe(true);
});

it.each([
  { target: "a linked gateway", linked: ["Mac-Studio"], pick: "Mac-Studio", copy: "Couldn’t load the models on Mac-Studio." },
  { target: "this computer", linked: [], pick: undefined, copy: "Couldn’t load the models on this computer." },
])("names $target when its models fail to load, and retries on request", async ({ linked, pick, copy }) => {
  let failing = true;
  const reads: Array<string | undefined> = [];
  stubGateways({
    linked,
    models: (gateway) => {
      reads.push(gateway);
      return failing && (!pick || gateway === pick) ? new Response(JSON.stringify({ message: "Fixture models failure." }), { status: 500 }) : [heron];
    },
  });
  mountPage();
  if (pick) {
    await waitFor(() => expect(byRole("radio", pick)).toBeTruthy());
    fireEvent.click(byRole("radio", pick));
  }
  const notice = await findByRole(document.body, "alert");
  expect(notice.textContent).toContain(copy);
  expect(modelTrigger().disabled).toBe(true);
  expect((byRole("button", "Create agent") as HTMLButtonElement).disabled).toBe(true);
  const before = reads.length;
  failing = false;
  fireEvent.click(within(notice).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(queryByRole(document.body, "alert")).toBeNull());
  expect(reads.length).toBe(before + 1);
  await modelReady();
  expect(modelTrigger().textContent).toContain("Select a model");
});

it.each([
  { multiUser: true, copy: "No connected gateway lets you create agents. Ask a superadmin to change “Who can create and edit agents”." },
  { multiUser: false, copy: "This gateway doesn’t allow creating agents from this address." },
])("explains in a notice under the header why nothing can be created (multi-user: $multiUser)", async ({ multiUser, copy }) => {
  setCapabilitiesForTests({ multiUser });
  try {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => { answer = resolve; });
    stubGateways({ canCreate: () => false });
    const fetchStub = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path.endsWith("/permissions")) await gate;
      return fetchStub(path, init);
    });
    mountPage();
    expect(queryByRole(document.body, "alert")).toBeNull();
    answer();
    const notice = await findByRole(document.body, "alert");
    expect(notice.textContent).toBe(copy);
    expect(queryByRole(document.body, "radiogroup", { name: "Create on" })).toBeNull();
    expect(modelTrigger().disabled).toBe(true);
    expect((byRole("button", "Create agent") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(byRole("textbox", "Name"), { target: { value: "Nora" } });
    expect((byRole("textbox", "Name") as HTMLInputElement).value).toBe("Nora");
  } finally {
    resetCapabilitiesForTests();
  }
});

it("titles the page with the typed name and names the agent in the description hint", async () => {
  stubGateways();
  mountPage();
  expect(byRole("heading", "New agent")).toBeTruthy();
  expect(document.body.textContent).toContain("Used to write the agent’s instructions.");
  fireEvent.input(byRole("textbox", "Name"), { target: { value: "  Nora " } });
  expect(byRole("heading", "Nora")).toBeTruthy();
  expect(document.body.textContent).toContain("Nora’s instructions are written from this.");
  expect(byRole("textbox", /^Role · optional/)).toBeTruthy();
  expect(byRole("textbox", /^Description · optional/)).toBeTruthy();
});

it("goes back through the discard guard, with a body line that says nothing was created", async () => {
  stubGateways();
  mountPage();
  await modelReady();
  fireEvent.input(byRole("textbox", "Name"), { target: { value: "Nora" } });
  fireEvent.click(byRole("button", "Back"));
  const dialog = byRole("alertdialog", "Discard this new agent?");
  expect(dialog.textContent).toContain("Nothing has been created yet. What you typed is lost.");
  expect(location.pathname).toBe("/agents/new");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
  fireEvent.click(byRole("button", "Back"));
  fireEvent.click(within(byRole("alertdialog", "Discard this new agent?")).getByRole("button", { name: "Discard" }));
  await waitFor(() => expect(byRole("heading", "Agents")).toBeTruthy());
  expect(location.pathname).toBe("/agents");
});

it("goes back at once from a blank form", async () => {
  stubGateways();
  mountPage();
  await modelReady();
  fireEvent.click(byRole("button", "Back"));
  await waitFor(() => expect(byRole("heading", "Agents")).toBeTruthy());
  expect(queryByRole(document.body, "alertdialog")).toBeNull();
});

it("shows the folder rules under Agent folder when a linked gateway is chosen", async () => {
  stubGateways({ linked: ["Mac-Studio"] });
  mountPage();
  await waitFor(() => expect(byRole("radio", "Mac-Studio")).toBeTruthy());
  expect(byRole("radiogroup", "Create on")).toBeTruthy();
  expect(queryByRole(document.body, "checkbox", { name: "Choose folder" })).toBeNull();
  fireEvent.click(byRole("radio", "Mac-Studio"));
  fireEvent.click(byRole("checkbox", "Choose folder"));
  const folder = byRole("textbox", "Agent folder");
  expect(document.getElementById(folder.getAttribute("aria-describedby")!)?.textContent)
    .toBe("Start with / or ~/. The folder must be new or empty, inside a folder that already exists.");
});

it("sends a shuffled face, and asks before an in-app link drops the draft", async () => {
  const created = stubGateways({ ribbonAvatars: true });
  mountPage();
  await modelReady();
  fireEvent.click(byRole("link", "Agents link"));
  await waitFor(() => expect(byRole("heading", "Agents")).toBeTruthy());
  dispose?.();
  document.body.replaceChildren();

  mountPage();
  await modelReady();
  fireEvent.click(byRole("button", "Shuffle face"));
  fireEvent.click(byRole("link", "Agents link"));
  const dialog = byRole("alertdialog", "Discard this new agent?");
  expect(location.pathname).toBe("/agents/new");
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
  fireEvent.input(byRole("textbox", "Name"), { target: { value: "Nora" } });
  pickOption(/Linden/);
  fireEvent.click(byRole("button", "Create agent"));
  await waitFor(() => expect(created).toHaveLength(1));
  expect(ribbonAvatarSchema.safeParse(created[0].body.avatar).success).toBe(true);
});

it("highlights the avatar row while an image is dragged over it, and creates with the dropped image", async () => {
  const created = stubGateways();
  mountPage();
  await modelReady();
  const row = byRole("button", "Customize avatar").closest(".agent-avatar-field") as HTMLElement;
  const image = new File(["image bytes"], "nora.png", { type: "image/png" });
  fireEvent.dragOver(row, { dataTransfer: { types: ["Files"], files: [image] } });
  expect(within(row).getByText("Drop image")).toBeTruthy();
  fireEvent.drop(row, { dataTransfer: { types: ["Files"], files: [image] } });
  expect(within(row).queryByText("Drop image")).toBeNull();
  expect(within(row).getByRole("button", { name: "Remove image" })).toBeTruthy();
  fireEvent.input(byRole("textbox", "Name"), { target: { value: "Nora" } });
  pickOption(/Linden/);
  fireEvent.click(byRole("button", "Create agent"));
  await waitFor(() => expect(created).toHaveLength(1));
  expect(created[0].image).toBe(image);
});

// ALG-1229 "Testing Decisions": the trap of the store.
it("puts the new agent first in its group and keeps all groups, though the order was not read before", async () => {
  history.replaceState(null, "", "/agents/new?group=b");
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const groups = [{ id: "a", name: "Alpha", items: ["agent/one"] }, { id: "b", name: "Beta", items: ["agent/two"] }];
  const stored = { items: ["group/a", "group/b"], pinned: [], groups };
  const writes: unknown[] = [];
  const reads: Array<() => void> = [];
  vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
    if (path === "/api/relay/gateways") return Response.json({ gateways: [] });
    if (path === "/api/agent-management/permissions") return Response.json({ canCreate: true });
    if (path === "/api/agent-management/models") {
      return Response.json({ models: [{ provider: "openai", model: "oak", name: "Oak", source: "owned", credentialType: "api_key", ready: true }] });
    }
    if (path === "/api/agent-management/agents" && options.method === "POST") return Response.json({ id: "fern" }, { status: 201 });
    if (path === "/api/me/sidebar-arrangement") {
      if (options.method === "PUT") {
        writes.push(JSON.parse(String(options.body)));
        return Response.json(writes.at(-1));
      }
      await new Promise<void>((resolve) => reads.push(resolve));
      return Response.json(stored);
    }
    return Response.json({}, { status: 404 });
  });
  dispose = render(() => <Shell><Router>
    <Route path="/agents/new" component={NewAgent} />
    <Route path="/chat/:agentId" component={() => <h1>Chat opened</h1>} />
  </Router></Shell>, document.body);
  fireEvent.input(getByRole(document.body, "textbox", { name: "Name" }), { target: { value: "Fern" } });
  const button = (name: string | RegExp) => getByRole(document.body, "button", { name }) as HTMLButtonElement;
  await waitFor(() => expect(button(/^Model:/).disabled).toBe(false));
  fireEvent.click(button(/^Model:/));
  fireEvent.keyDown(getByRole(document.body, "combobox", { name: "Search models" }), { key: "Enter" });
  await waitFor(() => expect(button("Create agent").disabled).toBe(false));
  fireEvent.click(button("Create agent"));
  await waitFor(() => expect(reads).toHaveLength(1), { timeout: 3000 });
  // A second read starts while the first one runs, as on window focus.
  const other = sidebarArrangement().read();
  reads[0]!();
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ items: ["agent/fern", "group/a", "group/b"], pinned: [], groups: [
    groups[0], { id: "b", name: "Beta", items: ["agent/fern", "agent/two"] },
  ] });
  reads[1]!();
  await other;
  await waitFor(() => expect(getByRole(document.body, "heading", { name: "Chat opened" })).toBeTruthy(), { timeout: 2000 });
});

it("returns to its group on Back and on Cancel", async () => {
  for (const name of ["Back", "Cancel"]) {
    history.replaceState(null, "", "/agents/new?group=b");
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 404 }));
    dispose?.();
    document.body.replaceChildren();
    dispose = render(() => <Shell><Router>
      <Route path="/agents/new" component={NewAgent} />
      <Route path="/groups/:groupId" component={() => <h1>Group page</h1>} />
    </Router></Shell>, document.body);
    fireEvent.click(getByRole(document.body, "button", { name }));
    await waitFor(() => expect(location.pathname).toBe("/groups/b"));
  }
});
