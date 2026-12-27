// @vitest-environment jsdom
// Whole app with HTTP fixtures, the main seam of the Testing Decisions of ALG-1163 (approved by Pom on the issue).
import { fireEvent, findByRole, findByText, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";
import { setSidebarCollapsedPersistent } from "./lib/layout";

const sessionState = vi.hoisted(() => ({ data: null as { user: { id: string; name: string; approved: boolean; role: string } } | null }));
vi.mock("./auth/client", () => ({
  useSession: () => () => ({ data: sessionState.data, isPending: false }),
  signOut: vi.fn(),
}));

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-mage-desktop");
  setSidebarCollapsedPersistent(false);
  localStorage.clear();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

type Features = ReturnType<typeof features>;
const features = () => ({
  scheduler: { state: "on", jobs: 4, agents: 2 },
  subagents: { state: "on" },
  orchestrator: { state: "needs_setup", projects: 0, settings: { projects: [] as string[], concurrency: 3 } },
  langfuse: { state: "needs_setup", host: "cloud.langfuse.com", settings: {
    publicKey: undefined as string | undefined, secretKeySet: false, baseUrl: "https://cloud.langfuse.com", locked: [] as string[],
  } },
});

type Write = { path: string; body: unknown };
type Gateway = {
  features: Features;
  capabilities: Record<string, boolean>;
  writes: Write[];
  /** Answers a request in place of the fixture. */
  answer?: (resource: string, method: string) => Response | Promise<Response> | undefined;
};

function gateway(change: (features: Features) => void = () => {}): Gateway {
  const state = features();
  change(state);
  return { features: state, capabilities: { scheduler: true, subagents: state.subagents.state === "on",
    orchestrator: state.orchestrator.state === "on" }, writes: [] };
}

/** What the real gateway does with a write, as far as the page can see it. */
function save(target: Gateway, id: keyof Features, body: { enabled?: boolean; settings?: Record<string, unknown> }) {
  const feature = target.features[id] as { state: string; settings?: Record<string, unknown>; projects?: number };
  if (body.settings) Object.assign(feature.settings!, body.settings);
  if (id === "orchestrator") feature.projects = (feature.settings!.projects as string[]).length;
  if (id === "langfuse" && body.settings?.secretKey) feature.settings!.secretKeySet = true;
  if (body.enabled !== undefined) {
    feature.state = body.enabled ? "on" : "off";
    if (id !== "langfuse") target.capabilities[id] = body.enabled || id === "scheduler";
  } else if (feature.state === "needs_setup") feature.state = "off";
  return feature;
}

function open(path: string, options: {
  local?: Gateway; role?: string; linked?: Record<string, Gateway>; mobile?: boolean; desktop?: boolean;
  capabilities?: () => Response | Promise<Response> | undefined;
} = {}) {
  const local = options.local ?? gateway();
  const user = options.role ? { id: "mira", name: "Mira", approved: true, role: options.role } : undefined;
  sessionState.data = user ? { user } : null;
  if (options.desktop) document.documentElement.setAttribute("data-mage-desktop", "");
  history.replaceState(null, "", path);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: !!options.mobile && query === "(max-width: 768px)", addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const full = new URL(String(input), location.origin).pathname;
    const relayed = /^\/api\/relay\/gateways\/([^/]+)(\/api\/.+)$/.exec(full);
    const target = relayed ? options.linked![relayed[1]!]! : local;
    const resource = relayed ? relayed[2]! : full;
    const method = init?.method ?? "GET";
    const answer = target.answer?.(resource, method);
    if (answer) return answer;
    if (resource === "/api/capabilities") {
      const override = !relayed && options.capabilities?.();
      if (override) return override;
      const extensions = Object.fromEntries(Object.entries(target.capabilities).filter(([, on]) => on));
      return Response.json(relayed
        ? { version: 2, multiUser: true, extensions, user: { id: "operator", role: "superadmin" } }
        : { version: 2, multiUser: !!user, extensions, agents: [], user, apps: { available: false }, relayLink: { available: !!options.linked } });
    }
    if (resource === "/api/admin/features") return Response.json(target.features);
    const write = /^\/api\/admin\/features\/(\w+)$/.exec(resource);
    if (write && method === "PUT") {
      const body = JSON.parse(String(init!.body));
      target.writes.push({ path: resource, body });
      return Response.json(save(target, write[1] as keyof Features, body));
    }
    if (resource === "/api/relay/gateways") return Response.json({ gateways: Object.keys(options.linked ?? {}).map((name) => ({ name })) });
    if (resource === "/api/admin/management-mode" || resource === "/api/admin/cli-runtimes") return Response.json({ mode: "off", locked: false });
    if (resource === "/api/admin/subagents") return Response.json({ available: true, builtinModels: true, profiles: [], builtin: [], clis: {} });
    if (resource === "/api/admin/subagents/models") return Response.json({ models: [] });
    return Response.json([]);
  });
  dispose = render(() => <App />, document.body);
  return local;
}

const main = () => findByRole(document.body, "main", { name: "Features" });
const sidebar = async () => within(await findByRole(document.body, "navigation", { name: "Settings" }));
const toggle = async (name: string) => within(await main()).findByRole("switch", { name });
const adminLinks = (navigation: Awaited<ReturnType<typeof sidebar>>) => navigation.getAllByRole("link")
  .filter((link) => link.getAttribute("href")?.startsWith("/settings/admin/")).map((link) => link.textContent?.trim());

it("lists the features of this gateway with their state, first in the This gateway group", async () => {
  open("/settings/features");
  const page = within(await main());
  await page.findByRole("switch", { name: "Scheduled jobs" });
  const text = (await main()).textContent;
  for (const line of [
    "Turn parts of Mage on or off for every agent on this gateway.",
    "Agents run work at set times, like a morning brief.", "4 jobs",
    "Agents hand work to other models and get the result back.",
    "Agents pick up issues from Linear or Plane and work on them.", "Needs a project folder",
    "Sends every agent run to Langfuse, so you can trace what happened.", "Needs Langfuse API keys",
    "Webhooks, heartbeats and chat channels like Slack are set on each agent.",
  ]) expect(text).toContain(line);
  expect(text).not.toContain("computer");
  expect(page.getAllByRole("switch").map((item) => [item.getAttribute("aria-label"), item.getAttribute("aria-checked")])).toEqual([
    ["Scheduled jobs", "true"], ["Subagents", "true"], ["Orchestrator", "false"], ["Langfuse tracing", "false"],
  ]);
  expect(page.getByRole("link", { name: "Choose the models" }).getAttribute("href")).toBe("/settings/subagents");
  expect(page.queryByRole("button", { name: /^Edit/ })).toBeNull();
  const navigation = await sidebar();
  expect(navigation.getByRole("link", { name: "Features", current: "page" }).getAttribute("href")).toBe("/settings/features");
  expect(navigation.getAllByRole("heading", { level: 3 }).map((item) => item.textContent)).toEqual(["Account", "This gateway"]);
});

it("says this computer in the Mac app, with the awake note, and offers Edit once a feature is set up", async () => {
  open("/settings/features", { desktop: true, local: gateway((state) => {
    state.scheduler.jobs = 1;
    state.orchestrator = { state: "off", projects: 1, settings: { projects: ["~/projects/website"], concurrency: 3 } };
    state.langfuse = { state: "on", host: "trace.example.test", settings: {
      publicKey: "pk", secretKeySet: true, baseUrl: "https://trace.example.test", locked: [] } };
  }) });
  await toggle("Scheduled jobs");
  const text = (await main()).textContent;
  for (const line of ["every agent on this computer.", "1 job · Run only while this computer is awake", "1 project", "trace.example.test"]) {
    expect(text).toContain(line);
  }
  const page = within(await main());
  expect(page.getByRole("button", { name: "Edit Orchestrator" })).toBeTruthy();
  expect(page.getByRole("button", { name: "Edit Langfuse tracing" })).toBeTruthy();
  expect((await sidebar()).getAllByRole("heading", { level: 3 }).map((item) => item.textContent)).toEqual(["Account", "This computer"]);
});

it.each([
  ["on", 0, "No jobs yet"],
  ["off", 0, "No jobs yet"],
  ["off", 4, "4 jobs paused"],
])("says what scheduled jobs that are %s with %i jobs do", async (state, jobs, line) => {
  open("/settings/features", { local: gateway((value) => { value.scheduler = { state, jobs, agents: jobs ? 1 : 0 }; }) });
  await toggle("Scheduled jobs");
  expect((await main()).textContent).toContain(line);
});

const alert = async () => within(await main()).findByRole("alert");
const press = async (name: string) => { const control = await toggle(name); control.focus(); control.click(); return control; };
const checked = (element: HTMLElement) => element.getAttribute("aria-checked");
const location_ = () => location.pathname + location.search;

it("turns features off and on without a reload, and removes and returns their menu items", async () => {
  const local = gateway((state) => {
    state.orchestrator = { state: "off", projects: 1, settings: { projects: ["~/a"], concurrency: 3 } };
  });
  const held = Promise.withResolvers<Response>();
  local.answer = (resource, method) => method === "PUT" && resource.endsWith("/subagents") ? held.promise : undefined;
  open("/settings/features", { local });
  const navigation = await sidebar();
  const orchestratorItem = () => queryByRole(document.body, "link", { name: "Orchestrator" });
  await waitFor(() => expect(navigation.queryByRole("link", { name: "Subagents" })).toBeTruthy());
  expect(orchestratorItem()).toBeNull();

  const orchestrator = await press("Orchestrator");
  await waitFor(() => expect(checked(orchestrator)).toBe("true"));
  await waitFor(() => expect(orchestratorItem()).toBeTruthy());
  // The page stays: the same switch holds the keyboard focus.
  expect(orchestrator.isConnected).toBe(true);
  expect(document.activeElement).toBe(orchestrator);
  expect(local.writes).toEqual([{ path: "/api/admin/features/orchestrator", body: { enabled: true } }]);

  const subagents = await press("Subagents");
  const row = within(await main());
  expect(await row.findByText("Turning off…")).toBeTruthy();
  expect(subagents.getAttribute("aria-busy")).toBe("true");
  expect(checked(subagents)).toBe("true");
  expect(document.activeElement).toBe(subagents);
  local.capabilities.subagents = false;
  held.resolve(Response.json({ state: "off" }));
  await waitFor(() => expect(checked(subagents)).toBe("false"));
  await waitFor(() => expect((navigation).queryByRole("link", { name: "Subagents" })).toBeNull());
  expect(row.queryByRole("link", { name: "Choose the models" })).toBeNull();
  expect(document.activeElement).toBe(subagents);
});

it("asks before scheduled jobs stop, and sends nothing on Cancel", async () => {
  const local = open("/settings/features");
  const control = await press("Scheduled jobs");
  const question = () => queryByRole(document.body, "alertdialog", { name: "Turn off scheduled jobs?" });
  expect(question()!.textContent).toContain("4 jobs stop running on this gateway. Agent heartbeats stop too. Nothing is deleted, and jobs resume when you turn this back on.");
  within(question()!).getByRole("button", { name: "Cancel" }).click();
  expect(question()).toBeNull();
  expect(local.writes).toEqual([]);
  expect(document.activeElement).toBe(control);
  await press("Scheduled jobs");
  within(question()!).getByRole("button", { name: "Turn off" }).click();
  expect(question()).toBeNull();
  await waitFor(() => expect(checked(control)).toBe("false"));
  expect((await main()).textContent).toContain("4 jobs paused");
  expect(local.writes).toEqual([{ path: "/api/admin/features/scheduler", body: { enabled: false } }]);
  expect(document.activeElement).toBe(control);
  // Turning on asks nothing.
  control.click();
  await waitFor(() => expect(checked(control)).toBe("true"));
});

it("warns about heartbeats alone when there are no jobs", async () => {
  open("/settings/features", { local: gateway((state) => { state.scheduler = { state: "on", jobs: 0, agents: 0 }; }) });
  await press("Scheduled jobs");
  expect(getByRole(document.body, "alertdialog").textContent).toContain("Agent heartbeats stop. Nothing is deleted, and they resume when you turn this back on.");
});

it.each([
  [400, { error: "langfuse_refused" }, "Langfuse refused the keys."],
  [400, { error: "langfuse_unreachable" }, "Langfuse did not answer. Check the server address."],
  [500, { error: "apply_failed", message: "Disk is full." }, "Disk is full."],
  [502, {}, "Couldn’t reach this gateway."],
  [400, { error: "locked" }, "Try again."],
])("keeps the switch and says why a turn-on failed (%i %o), then reads the features again", async (status, body, reason) => {
  const local = gateway((state) => { state.langfuse.state = "off"; });
  let reads = 0;
  local.answer = (resource, method) => {
    if (resource === "/api/admin/features") reads++;
    return method === "PUT" ? Response.json(body, { status }) : undefined;
  };
  open("/settings/features", { local });
  const control = await press("Langfuse tracing");
  expect((await alert()).textContent).toBe(`Couldn’t turn on: ${reason}`);
  expect(checked(control)).toBe("false");
  expect((await main()).textContent).not.toContain("cloud.langfuse.com");
  await waitFor(() => expect(reads).toBe(2));
  expect(document.activeElement).toBe(control);
  delete local.answer;
  control.click();
  await waitFor(() => expect(checked(control)).toBe("true"));
  expect(queryByRole(await main(), "alert")).toBeNull();
});

const dialog = () => findByRole(document.body, "dialog");
const field = (scope: HTMLElement, label: RegExp) => within(scope).getByLabelText(label) as HTMLInputElement;
const type = (input: HTMLInputElement, value: string) => fireEvent.input(input, { target: { value } });

it("sets up the Orchestrator on its first turn-on, keeps what was typed after a refused folder, then edits it", async () => {
  const local = gateway();
  local.answer = (resource, method) => method === "PUT" && local.writes.length === 0 && !refusedOnce
    ? (refusedOnce = true, Response.json({ error: "invalid_projects", issues: ["~/nope has no WORKFLOW.md"] }, { status: 400 })) : undefined;
  let refusedOnce = false;
  open("/settings/features", { local });
  const control = await press("Orchestrator");
  const setup = await dialog();
  expect(setup.getAttribute("aria-labelledby") && document.getElementById(setup.getAttribute("aria-labelledby")!)!.textContent).toBe("Set up Orchestrator");
  expect(setup.textContent).toContain("Point Mage at the projects agents should work on. Each folder needs a WORKFLOW.md that names its Linear or Plane project.");
  expect(setup.textContent).toContain("One per line.");
  expect(setup.textContent).toContain("Across all projects.");
  const folders = field(setup, /^Project folders/);
  const agents = field(setup, /^Agents working at once/);
  expect(folders.placeholder).toBe("~/projects/website");
  expect(agents.value).toBe("3");
  await waitFor(() => expect(document.activeElement).toBe(folders));
  const submit = () => within(setup).getByRole("button", { name: "Turn on" }).click();
  type(agents, "1.5");
  submit();
  expect(setup.textContent).toContain("Add at least one folder.");
  expect(setup.textContent).toContain("The number must be a whole number of 1 or more.");
  expect(local.writes).toEqual([]);

  type(folders, "~/nope\n");
  type(agents, "2");
  submit();
  await waitFor(() => expect(setup.textContent).toContain("~/nope has no WORKFLOW.md"));
  expect(folders.value).toBe("~/nope\n");
  expect(agents.value).toBe("2");

  type(folders, " ~/a \n\n~/b\n");
  submit();
  await waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull());
  expect(local.writes).toEqual([{ path: "/api/admin/features/orchestrator", body: { enabled: true, settings: { projects: ["~/a", "~/b"], concurrency: 2 } } }]);
  expect(checked(control)).toBe("true");
  expect(document.activeElement).toBe(control);
  expect((await main()).textContent).toContain("2 projects");
  await waitFor(() => expect(queryByRole(document.body, "link", { name: "Orchestrator" })).toBeTruthy());

  control.click();
  await waitFor(() => expect(checked(control)).toBe("false"));
  const edit = within(await main()).getByRole("button", { name: "Edit Orchestrator" });
  edit.focus();
  edit.click();
  const editing = await dialog();
  expect(editing.textContent).toContain("Edit Orchestrator");
  expect(field(editing, /^Project folders/).value).toBe("~/a\n~/b");
  within(editing).getByRole("button", { name: "Save" }).click();
  await waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull());
  expect(local.writes.at(-1)).toEqual({ path: "/api/admin/features/orchestrator", body: { settings: { projects: ["~/a", "~/b"], concurrency: 2 } } });
  expect(checked(control)).toBe("false");
  expect(document.activeElement).toBe(edit);
});

it("sets up Langfuse, cannot be closed while it saves, and keeps what was typed when it fails", async () => {
  const local = gateway();
  const held = Promise.withResolvers<Response>();
  local.answer = (_resource, method) => method === "PUT" ? held.promise : undefined;
  open("/settings/features", { local });
  await press("Langfuse tracing");
  const setup = await dialog();
  for (const text of ["Set up Langfuse tracing", "Langfuse receives the messages, tool calls and replies of every agent on this gateway.",
    "Both are in your Langfuse project, under Settings › API Keys.", "Change it if you host Langfuse yourself."]) expect(setup.textContent).toContain(text);
  const publicKey = field(setup, /^Public key/);
  const secretKey = field(setup, /^Secret key/);
  expect([publicKey.placeholder, secretKey.placeholder, secretKey.type, field(setup, /^Server/).value])
    .toEqual(["pk-lf-…", "sk-lf-…", "password", "https://cloud.langfuse.com"]);
  within(setup).getByRole("button", { name: "Turn on" }).click();
  expect(setup.textContent).toContain("Enter the public key.");
  expect(setup.textContent).toContain("Enter the secret key.");
  type(publicKey, "pk-test");
  type(secretKey, "sk-test");
  within(setup).getByRole("button", { name: "Turn on" }).click();
  expect(within(setup).getByRole("button", { name: "Turning on…" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(within(setup).getByRole<HTMLButtonElement>("button", { name: "Close" }).disabled).toBe(true);
  expect(within(setup).getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);
  expect(queryByRole(document.body, "dialog")).toBeTruthy();
  held.resolve(Response.json({ error: "langfuse_refused" }, { status: 400 }));
  expect(await within(setup).findByText("Langfuse refused the keys.")).toBeTruthy();
  expect([publicKey.value, secretKey.value]).toEqual(["pk-test", "sk-test"]);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(queryByRole(document.body, "dialog")).toBeNull();
});

it("does not send an empty secret key or a field that the environment sets", async () => {
  const local = open("/settings/features", { local: gateway((state) => {
    state.langfuse = { state: "off", host: "trace.example.test", settings: {
      publicKey: "pk-env", secretKeySet: true, baseUrl: "https://trace.example.test", locked: ["publicKey"] } };
  }) });
  await toggle("Langfuse tracing");
  within(await main()).getByRole("button", { name: "Edit Langfuse tracing" }).click();
  const editing = await dialog();
  const publicKey = field(editing, /^Public key/);
  const secretKey = field(editing, /^Secret key/);
  expect([publicKey.disabled, publicKey.value]).toEqual([true, "pk-env"]);
  expect([secretKey.disabled, secretKey.value, secretKey.placeholder]).toEqual([false, "", "••••••••••••"]);
  expect(editing.textContent).toContain("Set by the gateway’s environment.");
  expect(editing.textContent).toContain("Leave it empty to keep the saved key.");
  within(editing).getByRole("button", { name: "Save" }).click();
  await waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull());
  expect(local.writes).toEqual([{ path: "/api/admin/features/langfuse", body: { settings: { baseUrl: "https://trace.example.test" } } }]);
});

it("shows a locked secret key as dots and sends none of the locked fields", async () => {
  const local = open("/settings/features", { local: gateway((state) => {
    state.langfuse = { state: "off", host: "env.example.test", settings: {
      publicKey: "pk-env", secretKeySet: true, baseUrl: "https://env.example.test", locked: ["publicKey", "secretKey", "baseUrl"] } };
  }) });
  await toggle("Langfuse tracing");
  within(await main()).getByRole("button", { name: "Edit Langfuse tracing" }).click();
  const editing = await dialog();
  expect([field(editing, /^Secret key/).disabled, field(editing, /^Secret key/).value]).toEqual([true, "••••••••••••"]);
  within(editing).getByRole("button", { name: "Save" }).click();
  await waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull());
  expect(local.writes).toEqual([{ path: "/api/admin/features/langfuse", body: { settings: {} } }]);
});

it("stops sending a field that the environment took over while the dialog was open, and clears the old switch failure", async () => {
  const local = gateway((state) => {
    state.langfuse = { state: "off", host: "trace.example.test", settings: {
      publicKey: "pk", secretKeySet: true, baseUrl: "https://trace.example.test", locked: [] } };
  });
  let failures = 2;
  local.answer = (_resource, method) => {
    if (method !== "PUT" || !failures) return undefined;
    if (--failures === 0) Object.assign(local.features.langfuse.settings, {
      publicKey: "pk-env", baseUrl: "https://env.example.test", locked: ["publicKey", "baseUrl"] });
    return Response.json({ error: "langfuse_refused" }, { status: 400 });
  };
  open("/settings/features", { local });
  await press("Langfuse tracing");
  await alert();
  within(await main()).getByRole("button", { name: "Edit Langfuse tracing" }).click();
  expect(queryByRole(await main(), "alert")).toBeNull();
  const editing = await dialog();
  within(editing).getByRole("button", { name: "Save" }).click();
  await waitFor(() => expect(field(editing, /^Public key/).disabled).toBe(true));
  expect([field(editing, /^Public key/).value, field(editing, /^Server/).value]).toEqual(["pk-env", "https://env.example.test"]);
  within(editing).getByRole("button", { name: "Save" }).click();
  await waitFor(() => expect(queryByRole(document.body, "dialog")).toBeNull());
  expect(local.writes).toEqual([{ path: "/api/admin/features/langfuse", body: { settings: {} } }]);
});

it.each([
  ["/settings/subagents", undefined, "/settings/features"],
  ["/orchestrator", undefined, "/settings/features"],
  ["/orchestrator", "superadmin", "/settings/admin/features"],
  ["/settings/subagents", "superadmin", "/settings/admin/features"],
])("sends %s of a feature that is off to Features (%s)", async (path, role, target) => {
  open(path, { role, local: gateway((state) => { state.subagents.state = "off"; }) });
  await waitFor(() => expect(location_()).toBe(target));
  await toggle("Orchestrator");
});

it.each(["admin", "user"])("still shows Page not found on /orchestrator to a %s", async (role) => {
  open("/orchestrator", { role });
  await findByText(document.body, "Nothing lives at this address. The link may be old or mistyped.");
  expect(location_()).toBe("/orchestrator");
});

it.each(["/settings/subagents", "/orchestrator"])("keeps %s while the capabilities are slow, then goes to Features", async (path) => {
  const local = gateway((state) => { state.subagents = { state: "off" }; });
  const held = Promise.withResolvers<Response>();
  let reads = 0;
  open(path, { local, capabilities: () => reads++ ? undefined : held.promise });
  await waitFor(() => expect(reads).toBe(1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(location.pathname).toBe(path);
  held.resolve(Response.json({ version: 2, multiUser: false, extensions: { scheduler: true }, agents: [], apps: { available: false }, relayLink: { available: false } }));
  await waitFor(() => expect(location.pathname).toBe("/settings/features"));
});

it.each(["/settings/subagents", "/orchestrator"])("does not redirect %s when the capabilities could not be read", async (path) => {
  open(path, { capabilities: () => Response.json({}, { status: 500 }) });
  await findByRole(document.body, "navigation", { name: "Primary" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(location_()).toBe(path);
});

it("shows the loading rows, then a failure that Retry ends", async () => {
  const local = gateway();
  const held = Promise.withResolvers<Response>();
  local.answer = (resource) => resource === "/api/admin/features" ? held.promise : undefined;
  open("/settings/features", { local });
  expect(await within(await main()).findByRole("status", { name: "Loading features" })).toBeTruthy();
  expect(within(await main()).getByRole("heading", { level: 1, name: "Features" })).toBeTruthy();
  held.resolve(Response.json({}, { status: 500 }));
  expect((await alert()).textContent).toContain("Couldn’t load the features.");
  delete local.answer;
  within(await main()).getByRole("button", { name: "Retry" }).click();
  await toggle("Scheduled jobs");
  expect(queryByRole(await main(), "alert")).toBeNull();
});

const superadminLinks = ["Users", "Teams", "Agent management", "Features", "Extensions", "MCP servers", "Skills", "Quota"];

it("lets a superadmin change the features of a direct gateway", async () => {
  const local = gateway((state) => { state.scheduler = { state: "on", jobs: 9, agents: 5 }; });
  open("/settings/admin/features", { local, role: "superadmin" });
  const control = await toggle("Subagents");
  expect((await main()).textContent).toContain("every agent on this gateway.");
  expect((await main()).textContent).toContain("9 jobs from 5 agents");
  expect(within(await main()).getByRole("link", { name: "Choose the models" }).getAttribute("href")).toBe("/settings/admin/agent-management");
  expect(adminLinks(await sidebar())).toEqual(superadminLinks);
  (await press("Scheduled jobs"));
  expect(getByRole(document.body, "alertdialog").textContent).toContain("9 jobs from 5 agents stop running on this gateway, for everyone. Agent heartbeats stop too.");
  fireEvent.keyDown(window, { key: "Escape" });
  (await within(await main()).findByRole("switch", { name: "Orchestrator" })).click();
  expect((await dialog()).textContent).toContain("One per line, on the gateway’s server.");
  fireEvent.keyDown(window, { key: "Escape" });
  control.click();
  await waitFor(() => expect(checked(control)).toBe("false"));
  // Let the read of the capabilities after the write end, or it answers into the next test.
  await new Promise((resolve) => setTimeout(resolve, 20));
});

it("lets a superadmin change the features of a linked gateway", async () => {
  const harbor = gateway((state) => { state.orchestrator = { state: "off", projects: 1, settings: { projects: ["/srv/a"], concurrency: 3 } }; });
  const local = open("/settings/admin/features?gateway=Harbor", { linked: { Harbor: harbor } });
  const control = await toggle("Orchestrator");
  expect((await main()).textContent).toContain("every agent on Harbor.");
  within(await main()).getByRole("button", { name: "Edit Orchestrator" }).click();
  expect((await dialog()).textContent).toContain("One per line, on Harbor.");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(within(await main()).getByRole("link", { name: "Choose the models" }).getAttribute("href")).toBe("/settings/admin/agent-management?gateway=Harbor");
  control.focus();
  control.click();
  await waitFor(() => expect(checked(control)).toBe("true"));
  expect(control.isConnected).toBe(true);
  expect(document.activeElement).toBe(control);
  expect(harbor.writes).toEqual([{ path: "/api/admin/features/orchestrator", body: { enabled: true } }]);
  expect(local.writes).toEqual([]);
});

it.each(["admin", "user"])("has no Features item for a %s and refuses the admin page", async (role) => {
  let read = false;
  const local = gateway();
  local.answer = (resource) => { if (resource === "/api/admin/features") read = true; return undefined; };
  open("/settings/admin/features", { local, role });
  await findByText(document.body, "You do not have access to this page.");
  expect(queryByRole((await findByRole(document.body, "navigation", { name: "Settings" })), "link", { name: "Features" })).toBeNull();
  expect(read).toBe(false);
});

it.each([
  [502, "Couldn’t reach Harbor. Its features are unchanged.", "alert"],
  [404, "Update this gateway to change its features.", "status"],
] as const)("says why a linked gateway that answers %i shows no features", async (status, text, role) => {
  const harbor = gateway();
  harbor.answer = (resource) => resource === "/api/admin/features" ? Response.json({}, { status }) : undefined;
  open("/settings/admin/features?gateway=Harbor", { linked: { Harbor: harbor } });
  const notice = await within(await main()).findByText(text);
  expect(notice.closest(`[role="${role}"]`)).toBeTruthy();
  expect(queryByRole(await main(), "switch")).toBeNull();
});

it("hides the Subagents section of Agent management while Subagents is off there", async () => {
  const harbor = gateway((state) => { state.subagents.state = "off"; });
  const lookout = gateway();
  open("/settings/admin/agent-management?gateway=Harbor", { linked: { Harbor: harbor, Lookout: lookout } });
  await findByText(document.body, "Who builds agents, and who runs them on the server’s CLIs.");
  await findByRole(document.body, "heading", { name: "Permissions" });
  expect(queryByRole(document.body, "heading", { name: "Subagents" })).toBeNull();
  history.pushState(null, "", "/settings/admin/agent-management?gateway=Lookout");
  dispatchEvent(new PopStateEvent("popstate"));
  await findByRole(document.body, "heading", { name: "Subagents" });
});
