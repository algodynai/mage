// @vitest-environment jsdom
// Whole app with HTTP fixtures, the main seam of the Testing Decisions of ALG-1163 (approved by Pom on the issue).
import { fireEvent, findByRole, findByText, getByRole, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import type { Features as FeatureAnswer } from "./api/features";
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
  agentConversations: { state: "on" },
  subagents: { state: "on" },
  projects: { state: "off", projects: 0, naturalConversations: true } as FeatureAnswer["projects"],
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
  hopLimit: number;
  /** Answers a request in place of the fixture. */
  answer?: (resource: string, method: string) => Response | Promise<Response> | undefined;
};

function gateway(change: (features: Features) => void = () => {}): Gateway {
  const state = features();
  change(state);
  return { features: state, capabilities: { scheduler: true, agentConversations: state.agentConversations.state === "on", subagents: state.subagents.state === "on",
    projects: state.projects?.state === "on", orchestrator: state.orchestrator.state === "on" }, writes: [], hopLimit: 3 };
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
    if (resource === "/api/admin/agent-conversations") {
      if (method !== "PUT") return Response.json({ hopLimit: target.hopLimit });
      const body = JSON.parse(String(init!.body));
      target.writes.push({ path: resource, body });
      target.hopLimit = body.hopLimit;
      return Response.json({ ok: true });
    }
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
const computerLinks = (navigation: Awaited<ReturnType<typeof sidebar>>) => navigation.getAllByRole("link")
  .map((link) => link.textContent!.trim()).filter((_, index) => !navigation.getAllByRole("link")[index]!.getAttribute("href")!.startsWith("/settings/admin/"));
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
    "Agents ask each other for help, in chats and rooms.",
    "Agents hand work to other models and get the result back.",
    "An agent leads a piece of work in its own chat, with workers and a task list.",
    "Agents pick up issues from Linear or Plane and work on them.", "Needs a project folder",
    "Sends every agent run to Langfuse, so you can trace what happened.", "Needs Langfuse API keys",
    "Webhooks, heartbeats and chat channels like Slack are set on each agent.",
  ]) expect(text).toContain(line);
  expect(text).not.toContain("computer");
  expect(page.getAllByRole("switch").map((item) => [item.getAttribute("aria-label"), item.getAttribute("aria-checked")])).toEqual([
    ["Scheduled jobs", "true"], ["Agent Conversations", "true"], ["Subagents", "true"], ["Projects", "false"], ["Orchestrator", "false"], ["Langfuse tracing", "false"],
  ]);
  expect(page.getByRole("link", { name: "Choose the models" }).getAttribute("href")).toBe("/settings/subagents");
  expect(page.getByRole("link", { name: "Set the hop limit" }).getAttribute("href")).toBe("/settings/agent-conversations");
  expect(page.queryByRole("button", { name: /^Edit/ })).toBeNull();
  const navigation = await sidebar();
  expect(computerLinks(navigation).slice(-4, -1)).toEqual(["Skills", "Agent Conversations", "Subagents"]);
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

const naturalRequirement = "You need Natural conversations to use it.";
const workerRequirement = "Workers need Subagents. Turn it on in the row above.";
const projectsDialog = () => findByRole(document.body, "alertdialog", { name: "Turn off Projects?" });
const oneProjectWarning = "1 project and its files stay. Its chat is read-only until you turn this back on. Schedules and webhooks do not wake it.";

it("shows both Projects requirements without blocking the switch and needs no dialog without projects", async () => {
  const local = gateway((state) => {
    state.projects = { state: "off", projects: 0, naturalConversations: false };
    state.subagents.state = "off";
  });
  open("/settings/features", { local });
  const control = await toggle("Projects");
  const page = within(await main());
  const text = (await main()).textContent!;
  expect(text.indexOf(naturalRequirement)).toBeGreaterThanOrEqual(0);
  expect(text.indexOf(workerRequirement)).toBeGreaterThan(text.indexOf(naturalRequirement));
  expect(page.getByRole("link", { name: "Turn it on in General" }).getAttribute("href")).toBe("/settings/general");
  control.click();
  await waitFor(() => expect(checked(control)).toBe("true"));
  expect(page.getByText(workerRequirement)).toBeTruthy();
  expect(page.getByText(naturalRequirement)).toBeTruthy();

  await press("Subagents");
  await waitFor(() => expect(page.queryByText(workerRequirement)).toBeNull());
  expect(page.getByText(naturalRequirement)).toBeTruthy();
  control.click();
  await waitFor(() => expect(checked(control)).toBe("false"));
  expect(queryByRole(document.body, "alertdialog", { name: "Turn off Projects?" })).toBeNull();
  expect(local.writes).toEqual([
    { path: "/api/admin/features/projects", body: { enabled: true } },
    { path: "/api/admin/features/subagents", body: { enabled: true } },
    { path: "/api/admin/features/projects", body: { enabled: false } },
  ]);
});

it("warns about one project without Administration copy on the single-user gateway", async () => {
  const local = gateway((state) => { state.projects = { state: "on", projects: 1, naturalConversations: true }; });
  open("/settings/features", { local });
  await press("Projects");
  expect(within(await main()).queryByRole("link", { name: "Choose who can use it" })).toBeNull();
  expect(within(await projectsDialog()).getByText(oneProjectWarning, { exact: true })).toBeTruthy();
  expect(local.writes).toEqual([]);
});

it("asks before it turns Projects off if the fresh count is higher", async () => {
  const local = gateway((state) => { state.projects = { state: "on", projects: 0, naturalConversations: true }; });
  open("/settings/features", { local });
  const control = await toggle("Projects");
  const held = Promise.withResolvers<Response>();
  const refresh = vi.fn(() => held.promise);
  local.answer = (resource, method) => resource === "/api/admin/features" && method === "GET" ? refresh() : undefined;
  control.click();
  expect(control.getAttribute("aria-busy")).toBe("true");
  control.click();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(local.writes).toEqual([]);
  held.resolve(Response.json({ ...local.features, projects: { state: "on", projects: 1, naturalConversations: true } }));
  expect(within(await projectsDialog()).getByText(oneProjectWarning, { exact: true })).toBeTruthy();
  expect(checked(control)).toBe("true");
  expect(local.writes).toEqual([]);
});

it("keeps Projects on and shows the save error if the fresh read fails", async () => {
  const local = gateway((state) => { state.projects = { state: "on", projects: 0, naturalConversations: true }; });
  open("/settings/features", { local });
  const control = await toggle("Projects");
  local.answer = (resource, method) => resource === "/api/admin/features" && method === "GET"
    ? Response.json({}, { status: 504 }) : undefined;
  control.click();
  expect((await alert()).textContent).toBe("Couldn’t turn off: Couldn’t reach this gateway.");
  expect(control.getAttribute("aria-busy")).toBeNull();
  expect(checked(control)).toBe("true");
  expect(local.writes).toEqual([]);
});

it("warns about one project and links to Projects settings on the direct gateway", async () => {
  const local = gateway((state) => { state.projects = { state: "on", projects: 1, naturalConversations: true }; });
  open("/settings/admin/features", { role: "superadmin", local });
  await press("Projects");
  const question = within(await projectsDialog());
  expect(question.getByText(`${oneProjectWarning} This applies to everyone on this gateway.`)).toBeTruthy();
  question.getByRole("button", { name: "Cancel" }).click();
  expect(within(await main()).getByRole("link", { name: "Choose who can use it" }).getAttribute("href")).toBe("/settings/admin/projects");
  expect(local.writes).toEqual([]);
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

const superadminLinks = ["Users", "Teams", "Agent management", "Features", "Extensions", "MCP servers", "Skills", "Agent Conversations", "Quota"];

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

it("changes Projects only on the linked gateway and links to its settings only when ready", async () => {
  const harbor = gateway((state) => {
    state.projects = { state: "on", projects: 3, naturalConversations: true };
    state.subagents.state = "off";
  });
  const local = open("/settings/admin/features?gateway=Harbor", { linked: { Harbor: harbor } });
  const control = await toggle("Projects");
  const page = within(await main());
  const rights = () => page.queryByRole("link", { name: "Choose who can use it" });
  expect(page.getByText(workerRequirement)).toBeTruthy();
  expect(rights()).toBeNull();
  await press("Subagents");
  await waitFor(() => expect(rights()?.getAttribute("href")).toBe("/settings/admin/projects?gateway=Harbor"));
  expect(page.queryByText(workerRequirement)).toBeNull();
  harbor.writes.length = 0;

  control.click();
  const question = within(await projectsDialog());
  expect(question.getByText("3 projects and their files stay. Their chats are read-only until you turn this back on. Schedules and webhooks do not wake them. This applies to everyone on Harbor.")).toBeTruthy();
  question.getByRole("button", { name: "Cancel" }).click();
  expect(harbor.writes).toEqual([]);
  control.click();
  within(await projectsDialog()).getByRole("button", { name: "Turn off" }).click();
  await waitFor(() => expect(checked(control)).toBe("false"));
  expect(rights()).toBeNull();
  expect(harbor.writes).toEqual([{ path: "/api/admin/features/projects", body: { enabled: false } }]);
  expect(local.writes).toEqual([]);
});

it("keeps the other rows on a linked gateway that does not report Projects", async () => {
  const harbor = gateway((state) => { state.projects = undefined; });
  open("/settings/admin/features?gateway=Harbor", { linked: { Harbor: harbor } });
  await toggle("Subagents");
  const page = within(await main());
  expect(page.getByRole("switch", { name: "Scheduled jobs" })).toBeTruthy();
  expect(page.getByRole("switch", { name: "Orchestrator" })).toBeTruthy();
  expect(page.queryByRole("switch", { name: "Projects" })).toBeNull();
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

// Seam of the Testing Decisions of ALG-1166 (spec approved by Pom on the issue): the whole app with HTTP fixtures.
it("switches Agent Conversations off and on without a reload, with its link and menu item", async () => {
  const local = gateway();
  open("/settings/features", { local });
  const navigation = await sidebar();
  const item = () => navigation.queryByRole("link", { name: "Agent Conversations" });
  const link = async () => queryByRole(await main(), "link", { name: "Set the hop limit" });
  const control = await press("Agent Conversations");
  await waitFor(() => expect(checked(control)).toBe("false"));
  await waitFor(() => expect(item()).toBeNull());
  expect(await link()).toBeNull();
  control.click();
  await waitFor(() => expect(item()).toBeTruthy());
  expect(await link()).toBeTruthy();
  expect(local.writes.map((write) => write.body)).toEqual([{ enabled: false }, { enabled: true }]);
});

it("switches Agent Conversations of a linked gateway, and only its menu follows", async () => {
  const harbor = gateway();
  const local = open("/settings/admin/features?gateway=Harbor", { linked: { Harbor: harbor } });
  const control = await toggle("Agent Conversations");
  const navigation = await sidebar();
  const items = () => navigation.queryAllByRole("link", { name: "Agent Conversations" }).map((link) => link.getAttribute("href"));
  await waitFor(() => expect(items()).toEqual(["/settings/agent-conversations", "/settings/admin/agent-conversations?gateway=Harbor"]));
  expect(within(await main()).getByRole("link", { name: "Set the hop limit" }).getAttribute("href")).toBe("/settings/admin/agent-conversations?gateway=Harbor");
  control.click();
  await waitFor(() => expect(items()).toEqual(["/settings/agent-conversations"]));
  control.click();
  await waitFor(() => expect(items()).toEqual(["/settings/agent-conversations", "/settings/admin/agent-conversations?gateway=Harbor"]));
  expect(local.writes).toEqual([]);
});

it("shows in the row why the Agent Conversations switch failed, with the real state", async () => {
  const local = gateway();
  local.answer = (resource, method) => method === "PUT" ? Response.json({}, { status: 500 }) : undefined;
  open("/settings/features", { local });
  const control = await press("Agent Conversations");
  expect((await alert()).textContent).toBe("Couldn’t turn off: Try again.");
  expect(checked(control)).toBe("true");
});

const hopPage = () => findByRole(document.body, "main", { name: "Agent Conversations" });
const stepper = async () => within(await within(await hopPage()).findByRole("group", { name: "Hop limit" }));
const hopValue = async () => (await stepper()).getByRole("status").textContent;
const step = async (name: "More hops" | "Fewer hops") => fireEvent.click((await stepper()).getByRole("button", { name }));
const help = (hops: string, turns: number) => `How many times two agents can go back and forth in one conversation. A hop is one question and its reply, so ${hops} up to ${turns} turns between the same two agents. It doesn’t limit how many agents a conversation can reach.`;

it("shows the hop limit of this computer on its own page, also while Subagents is off", async () => {
  open("/settings/agent-conversations", { desktop: true, local: gateway((state) => { state.subagents.state = "off"; }) });
  expect(await hopValue()).toBe("3");
  const page = within(await hopPage());
  expect(page.getByRole("heading", { level: 1, name: "Agent Conversations" })).toBeTruthy();
  expect((await hopPage()).textContent).toContain("How agents on this computer ask each other for help.");
  expect(page.getByText("Hop limit")).toBeTruthy();
  expect(page.getByText(help("3 hops are", 6))).toBeTruthy();
  expect((await sidebar()).getByRole("link", { name: "Agent Conversations", current: "page" })).toBeTruthy();
});

it("steps the hop limit within its bounds and saves only the last of fast clicks", async () => {
  const local = gateway();
  const sent: number[] = [];
  const answers: (() => void)[] = [];
  local.answer = (resource, method) => {
    if (resource !== "/api/admin/agent-conversations") return undefined;
    if (method !== "PUT") return Response.json({ hopLimit: local.hopLimit });
    return new Promise((resolve) => answers.push(() => resolve(Response.json({ ok: true }))));
  };
  open("/settings/agent-conversations", { local });
  const read = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PUT") sent.push(JSON.parse(String(init.body)).hopLimit);
    return read(input, init);
  });
  await hopValue();
  await step("Fewer hops");
  await step("Fewer hops");
  expect(await hopValue()).toBe("1");
  expect((await stepper()).getByRole<HTMLButtonElement>("button", { name: "Fewer hops" }).disabled).toBe(true);
  expect((await hopPage()).textContent).toContain(help("1 hop is", 2));
  for (let index = 0; index < 12; index++) await step("More hops");
  expect(await hopValue()).toBe("10");
  expect((await stepper()).getByRole<HTMLButtonElement>("button", { name: "More hops" }).disabled).toBe(true);
  // One save runs at a time, and the last value follows it.
  expect(sent).toEqual([2]);
  local.hopLimit = 10;
  answers[0]!();
  await waitFor(() => expect(sent).toEqual([2, 10]));
  answers[1]!();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(await hopValue()).toBe("10");
  expect(sent).toEqual([2, 10]);
});

it("goes back to the saved hop limit and says that the save failed", async () => {
  const local = gateway();
  local.answer = (resource, method) => method === "PUT" ? Response.json({}, { status: 500 }) : undefined;
  open("/settings/agent-conversations", { local });
  await step("More hops");
  expect((await within(await hopPage()).findByRole("alert")).textContent).toBe("Couldn’t save. Try again.");
  expect(await hopValue()).toBe("3");
});

it("shows the loading rows of the hop limit, then a failure that Retry ends", async () => {
  const local = gateway();
  const held = Promise.withResolvers<Response>();
  local.answer = (resource) => resource === "/api/admin/agent-conversations" ? held.promise : undefined;
  open("/settings/agent-conversations", { local });
  expect(await within(await hopPage()).findByRole("status", { name: "Loading Agent Conversations settings" })).toBeTruthy();
  held.resolve(Response.json({}, { status: 500 }));
  expect((await within(await hopPage()).findByRole("alert")).textContent).toContain("Couldn’t load the Agent Conversations settings.");
  delete local.answer;
  within(await hopPage()).getByRole("button", { name: "Retry" }).click();
  expect(await hopValue()).toBe("3");
});

it("opens the hop limit of a linked gateway from its Features row, and saves it there", async () => {
  const harbor = gateway();
  harbor.hopLimit = 5;
  const local = open("/settings/admin/features?gateway=Harbor", { linked: { Harbor: harbor } });
  (await within(await main()).findByRole("link", { name: "Set the hop limit" })).click();
  expect(await hopValue()).toBe("5");
  expect(location_()).toBe("/settings/admin/agent-conversations?gateway=Harbor");
  expect((await hopPage()).textContent).toContain("How agents on Harbor ask each other for help.");
  expect((await sidebar()).getByRole("link", { name: "Agent Conversations", current: "page" }).getAttribute("href"))
    .toBe("/settings/admin/agent-conversations?gateway=Harbor");
  await step("More hops");
  await waitFor(() => expect(harbor.writes).toEqual([{ path: "/api/admin/agent-conversations", body: { hopLimit: 6 } }]));
  expect(local.writes).toEqual([]);
});

it("shows the hop limit to the superadmin of a direct gateway", async () => {
  open("/settings/admin/agent-conversations", { role: "superadmin" });
  expect(await hopValue()).toBe("3");
  expect((await hopPage()).textContent).toContain("How agents on this gateway ask each other for help.");
});

it.each(["admin", "user"])("has no Agent Conversations item for a %s and refuses the page", async (role) => {
  let read = false;
  const local = gateway();
  local.answer = (resource) => { if (resource === "/api/admin/agent-conversations") read = true; return undefined; };
  open("/settings/admin/agent-conversations", { local, role });
  await findByText(document.body, "You do not have access to this page.");
  expect((await sidebar()).queryByRole("link", { name: "Agent Conversations" })).toBeNull();
  expect(read).toBe(false);
});

it("says that a linked gateway was not reached, with a retry", async () => {
  const harbor = gateway();
  harbor.answer = (resource) => resource === "/api/admin/agent-conversations" ? Response.json({}, { status: 502 }) : undefined;
  open("/settings/admin/agent-conversations?gateway=Harbor", { linked: { Harbor: harbor } });
  const notice = await within(await hopPage()).findByText("Couldn’t reach Harbor. Its settings are unchanged.");
  delete harbor.answer;
  within(notice.closest<HTMLElement>('[role="alert"]')!).getByRole("button", { name: "Retry" }).click();
  expect(await hopValue()).toBe("3");
});

it.each([
  ["a single-user gateway", "/settings/agent-conversations", undefined, "/settings/features"],
  ["a direct gateway", "/settings/admin/agent-conversations", "superadmin", "/settings/admin/features"],
])("goes from the page of %s to its Features while Agent Conversations is off", async (_name, path, role, target) => {
  open(path, { role, local: gateway((state) => { state.agentConversations.state = "off"; }) });
  await waitFor(() => expect(location_()).toBe(target));
  await toggle("Agent Conversations");
  expect((await sidebar()).queryByRole("link", { name: "Agent Conversations" })).toBeNull();
});

it("goes to the Features of a linked gateway that has Agent Conversations off", async () => {
  const harbor = gateway((state) => { state.agentConversations.state = "off"; });
  open("/settings/admin/agent-conversations?gateway=Harbor", { linked: { Harbor: harbor } });
  await waitFor(() => expect(location_()).toBe("/settings/admin/features?gateway=Harbor"));
});

it("stays on the page when the capabilities could not be read", async () => {
  open("/settings/agent-conversations", { capabilities: () => Response.json({}, { status: 500 }) });
  expect(await hopValue()).toBe("3");
  expect(location_()).toBe("/settings/agent-conversations");
});

it("has no hop limit on the Subagents page or in Agent management", async () => {
  open("/settings/subagents");
  await findByRole(document.body, "switch", { name: "Built-in models" });
  expect(queryByRole(document.body, "group", { name: /hop/i })).toBeNull();
  dispose!();
  document.body.replaceChildren();
  open("/settings/admin/agent-management?gateway=Harbor", { linked: { Harbor: gateway() } });
  await findByRole(document.body, "heading", { name: "Subagents" });
  await findByRole(document.body, "switch", { name: "Built-in models" });
  expect(queryByRole(document.body, "group", { name: /hop/i })).toBeNull();
});

// ALG-1156: the whole app with HTTP fixtures, the web seam of its Testing Decisions (approved by Pom on the issue).
type MultiUser = { state: "on" | "off"; webAddress?: string; hasSuperadmin?: boolean; linkedGateways?: string[]; cliAgents?: boolean; googleRedirectUrl?: string };
const off = (value: Partial<MultiUser> = {}): MultiUser => ({ state: "off", hasSuperadmin: false, linkedGateways: [], cliAgents: false, ...value });
const withAccess = (multiUser: MultiUser) => gateway((state) => { Object.assign(state, { multiUser }); });
const access = async () => within(await main()).queryByRole("region", { name: "Access" });
const setupPath = "/api/admin/multi-user/setup";

/** The page loads that leave the app. */
function pageLoads() {
  const assign = vi.fn();
  const real = window.location;
  // `Location` does not let a property be replaced, so the stub reads the others from the real object.
  vi.stubGlobal("location", {
    assign,
    get href() { return real.href; }, get origin() { return real.origin; }, get pathname() { return real.pathname; },
    get search() { return real.search; }, get hash() { return real.hash; }, get host() { return real.host; },
    get hostname() { return real.hostname; }, get protocol() { return real.protocol; },
  });
  return assign;
}

async function openSetup(multiUser: MultiUser, options: { desktop?: boolean; answer?: () => Response | Promise<Response> } = {}) {
  const local = withAccess(multiUser);
  local.answer = (resource, method) => resource === setupPath && method === "POST" ? options.answer?.() : undefined;
  const sent: unknown[] = [];
  open("/settings/features", { local, desktop: options.desktop });
  const fixture = window.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === setupPath) {
      sent.push(JSON.parse(String(init!.body)));
      return Promise.resolve(options.answer?.() ?? Response.json({ ok: true }));
    }
    return fixture(input, init);
  });
  const page = within(await main());
  (await page.findByRole("button", { name: "Set up" })).click();
  const dialog = within(await findByRole(document.body, "dialog", { name: "Set up multi-user" }));
  return { dialog, sent };
}
type Dialog = Awaited<ReturnType<typeof openSetup>>["dialog"];
const control = (dialog: Dialog, label: string | RegExp) => dialog.getByLabelText(label) as HTMLInputElement;
const enter = (dialog: Dialog, label: string | RegExp, value: string) => fireEvent.input(control(dialog, label), { target: { value } });
const changes = (dialog: Dialog) => within(dialog.getByRole("list")).getAllByRole("listitem").map((item) => item.textContent);
const turnOn = (dialog: Dialog) => dialog.getByRole("button", { name: /Turn on|Turning on/ }) as HTMLButtonElement;

const first = "The first person to sign in becomes superadmin. Create your account as soon as the sign-in page opens.";
const chats = "Your current chats don’t carry over to the new accounts.";

it("shows the Access section with Set up on this single-user gateway", async () => {
  open("/settings/features", { local: withAccess(off()) });
  await toggle("Scheduled jobs");
  const section = within((await access())!);
  expect(section.getByText("People sign in, and teams decide which agents they can chat with.")).toBeTruthy();
  expect(section.getByRole("button", { name: "Set up" })).toBeTruthy();
});

it.each<[string, string, MultiUser | undefined, string | null]>([
  ["a multi-user gateway", "/settings/admin/features", { state: "on" }, "this gateway"],
  ["a linked multi-user gateway", "/settings/admin/features?gateway=ams", { state: "on" }, "ams"],
  ["a linked single-user gateway", "/settings/admin/features?gateway=ams", off(), null],
  ["a linked gateway that does not send multiUser", "/settings/admin/features?gateway=ams", undefined, null],
])("shows On, or no Access section, in Administration of %s", async (_name, path, multiUser, place) => {
  const target = gateway((state) => { Object.assign(state, multiUser && { multiUser }); });
  if (path.includes("gateway=")) open(path, { linked: { ams: target } });
  else open(path, { local: target, role: "superadmin" });
  await toggle("Scheduled jobs");
  const section = await access();
  if (!place) return void expect(section).toBeNull();
  expect(section!.textContent).toContain(`To turn it off, edit mage.json on the server. Without sign-in, anyone who can reach ${place} can use its agents.`);
  expect(within(section!).getByText("On")).toBeTruthy();
  expect(within(section!).queryByRole("button")).toBeNull();
});

it("sets up from a browser with email and Google, shows the redirect URL and opens the sign-in page", async () => {
  const assign = pageLoads();
  const { dialog, sent } = await openSetup(off({ cliAgents: true, linkedGateways: ["Mac-Studio", "Lab"] }));
  expect((await findByRole(document.body, "dialog")).textContent).toContain("Everyone who uses Mage on this gateway has to sign in, including you.");
  expect(control(dialog, "Web address").value).toBe(location.origin);
  expect(dialog.getByText("Where people open Mage. It’s the address you’re using now.")).toBeTruthy();
  expect(dialog.getByRole("switch", { name: "Email and password" }).getAttribute("aria-checked")).toBe("true");
  expect(dialog.queryByLabelText("Client ID")).toBeNull();
  expect(changes(dialog)).toEqual([first, chats,
    "Linked gateways stop working here. The agents of Mac-Studio and Lab leave this app.",
    "Agents on a local CLI, like Claude Code, stop until a superadmin allows them."]);

  dialog.getByRole("switch", { name: "Google" }).click();
  enter(dialog, "Web address", "https://mage.example.test/mage/");
  const shown = (await findByRole(document.body, "dialog")).textContent;
  expect(shown).toContain("https://mage.example.test/api/auth/callback/google");
  expect(shown).toContain("Add it to your OAuth client in Google Cloud.");
  expect(dialog.queryByText(/It’s the address you’re using now/)).toBeNull();
  enter(dialog, "Client ID", " client-one ");
  enter(dialog, "Client secret", "secret-one");
  expect(control(dialog, "Client secret").type).toBe("password");
  dialog.getByRole("switch", { name: "Google" }).click();
  dialog.getByRole("switch", { name: "Google" }).click();
  expect(control(dialog, "Client ID").value).toBe(" client-one ");
  enter(dialog, /Allowed email domains/, "example.test, example.org  example.net");

  turnOn(dialog).click();
  await waitFor(() => expect(assign).toHaveBeenCalledWith("https://mage.example.test/mage/login"));
  expect(sent).toEqual([{ webAddress: "https://mage.example.test/mage/", emailAndPassword: true,
    google: { clientId: "client-one", clientSecret: "secret-one" }, allowedDomains: ["example.test", "example.org", "example.net"] }]);
  expect(turnOn(dialog).textContent).toBe("Turning on…");
});

it("sets up in the Mac app with email only, without a web address or Google", async () => {
  const assign = pageLoads();
  const { dialog, sent } = await openSetup(off({ hasSuperadmin: true, linkedGateways: ["Mac-Studio"] }), { desktop: true });
  expect((await findByRole(document.body, "dialog")).textContent).toContain("Everyone who uses Mage on this computer has to sign in, including you.");
  expect(dialog.queryByLabelText("Web address")).toBeNull();
  expect(dialog.queryByRole("switch", { name: "Google" })).toBeNull();
  expect(changes(dialog)).toEqual(["Sign in with your existing account.", chats,
    "Only people using this computer can sign in. To share agents with a team, run Mage on a server.",
    "Linked gateways stop working here. Mac-Studio’s agents leave this app."]);
  turnOn(dialog).click();
  await waitFor(() => expect(assign).toHaveBeenCalledWith("/login"));
  expect(sent).toEqual([{ emailAndPassword: true }]);
});

// ALG-1167: the same web seam, from the Testing Decisions of ALG-1167 (approved by Pom on the issue).
it("sets up in the Mac app with Google, with the redirect URL of the gateway", async () => {
  const assign = pageLoads();
  const redirect = "http://127.0.0.1:4003/api/auth/callback/google";
  const { dialog, sent } = await openSetup(off({ googleRedirectUrl: redirect }), { desktop: true });
  expect(dialog.queryByLabelText("Web address")).toBeNull();
  dialog.getByRole("switch", { name: "Google" }).click();
  expect((await findByRole(document.body, "dialog")).textContent).toContain(redirect);
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  dialog.getByRole("button", { name: "Copy the redirect URL" }).click();
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(redirect));
  enter(dialog, "Client ID", "client-one");
  enter(dialog, "Client secret", "secret-one");
  turnOn(dialog).click();
  await waitFor(() => expect(assign).toHaveBeenCalledWith("/login"));
  expect(sent).toEqual([{ emailAndPassword: true, google: { clientId: "client-one", clientSecret: "secret-one" } }]);
});

it("needs a way to sign in and the required fields", async () => {
  const { dialog, sent } = await openSetup(off({ webAddress: "https://saved.example.test" }));
  expect(control(dialog, "Web address").value).toBe("https://saved.example.test");
  expect(dialog.queryByText(/It’s the address you’re using now/)).toBeNull();
  dialog.getByRole("switch", { name: "Email and password" }).click();
  expect(dialog.getByRole("alert").textContent).toBe("Turn on at least one.");
  expect(turnOn(dialog).disabled).toBe(true);

  dialog.getByRole("switch", { name: "Google" }).click();
  enter(dialog, "Web address", " ");
  turnOn(dialog).click();
  expect(dialog.getAllByRole("alert").map((item) => item.textContent))
    .toEqual(["Enter the address people open.", "Enter the client ID.", "Enter the client secret."]);
  expect(document.activeElement).toBe(control(dialog, /Web address/));
  enter(dialog, /Web address/, "https://saved.example.test");
  turnOn(dialog).click();
  expect(document.activeElement).toBe(control(dialog, /Client ID/));
  expect(sent).toEqual([]);
});

it.each([
  [500, { error: "apply_failed", message: "Port 4000 is taken." }, "Port 4000 is taken."],
  [400, { error: "invalid_body", message: "A domain is not valid." }, "A domain is not valid."],
  [403, { error: "untrusted_origin" }, "Mage doesn’t trust this address. Open Mage at localhost on the server, or set server.baseUrl in mage.json."],
])("keeps the dialog and the typed values after a %i answer", async (status, body, reason) => {
  const assign = pageLoads();
  const { dialog } = await openSetup(off(), { answer: () => Response.json(body, { status }) });
  enter(dialog, /Allowed email domains/, "example.test");
  turnOn(dialog).click();
  await waitFor(() => expect(dialog.getByRole("alert").textContent).toBe(reason));
  expect(control(dialog, /Allowed email domains/).value).toBe("example.test");
  expect(turnOn(dialog).textContent).toBe("Turn on");
  expect(assign).not.toHaveBeenCalled();
});

it.each([401, 409])("opens its own sign-in page on a %i answer, because multi-user is on", async (status) => {
  const assign = pageLoads();
  const { dialog } = await openSetup(off(), { answer: () => Response.json({ error: "already_on" }, { status }) });
  // The gateway did not check this address.
  enter(dialog, "Web address", "https://other.example.test");
  turnOn(dialog).click();
  await waitFor(() => expect(assign).toHaveBeenCalledWith("/login"));
});
