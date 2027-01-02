// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { createSignal, Show } from "solid-js";
import { saveDurableMode } from "../../api/durable-mode";
import type { Screen } from "../../lib/unread";
import { clearCached } from "../../api/cache";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetExtensionItemsForTests } from "../../lib/extension-items";
import { resetSidebarArrangementForTests } from "../../lib/sidebar-arrangement";
import type { Arrangement } from "../../lib/arrangement";
import { setImpersonationStatus } from "../ImpersonationBanner";
import { ToastHost } from "../../lib/toast";
import { DurableAgentList, type SidebarMenuProps } from "../DurableAgentList";
import { GroupPage } from "../group/GroupPage";
import { TurnNotifier } from "../TurnNotifier";
import { PageToolbarSlot } from "../PageToolbar";
import { sidebarSources } from "./sources";

function Menu(props: SidebarMenuProps) {
  const [open, setOpen] = createSignal(false);
  props.openWith?.(() => setOpen(true));
  return (
    <div>
      <button type="button" aria-label={props.label} onClick={() => setOpen(!open())}>{props.trigger}</button>
      <Show when={open()}>
        <div role="group" aria-label={props.label + " actions"} onClick={() => setOpen(false)}>{props.children}</div>
      </Show>
    </div>
  );
}

const connie = { id: "connie", name: "Connie", role: "Writer" };
let agents: object[];
let threadsAsTabs: boolean;
const plum = { type: "jar", id: "plum jam", key: "ext//pantry/jar/plum%20jam", title: "Plum jam", path: "/x/pantry/jar/plum",
  activityAt: Date.now() - 3_600_000, canRename: true,
  actions: [{ id: "seal", name: "Seal" }, { id: "discard", name: "Throw out", icon: "trash", confirm: "Throw this jar out?" }] };
const figs = { type: "crate", id: "figs", key: "ext//pantry/crate/figs", title: "Figs", path: "/x/pantry/crate/figs", unread: true, working: true };
const pantry = (items: object[] = [plum, figs]) => ({ id: "pantry", name: "Pantry", status: "ok",
  types: [{ id: "jar", name: "Jar", icon: "archive" }, { id: "crate", name: "Crate", icon: "no-such-icon" }],
  entries: [{ name: "New jar", icon: "plus", path: "/x/pantry/new" }], items });
const broken = { id: "pantry", name: "Pantry", status: "unavailable" };

let answer: () => Promise<Response> | Response;
let stored: Arrangement;
let posts: unknown[];
let actionError: string | undefined;
let calls: string[];
let dispose: (() => void) | undefined;

const give = (...extensions: object[]) => { answer = () => Response.json({ extensions }); };

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: false });
  stored = { items: [], pinned: [], groups: [] };
  posts = []; calls = []; actionError = undefined;
  give(pantry());
  agents = [connie];
  threadsAsTabs = true;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true, threadsAsTabs });
    if (url === "/api/me/sidebar-extensions") return answer();
    if (url === "/api/me/sidebar-extensions/action") {
      posts.push(JSON.parse(String(init!.body)));
      return actionError ? Response.json({ error: actionError }, { status: 502 }) : Response.json({ ok: true });
    }
    if (url === "/api/me/sidebar-arrangement") {
      if (init?.method === "PUT") stored = JSON.parse(String(init.body));
      return Response.json(stored);
    }
    if (url === "/api/me/agent-activity") return Response.json({ agents: {}, threads: [], threadGateways: {} });
    if (url === "/api/agents") return Response.json(agents);
    if (url === "/api/rooms") return Response.json({ items: [] });
    if (url === "/api/relay/gateways") return Response.json({ gateways: [] });
    return Response.json({});
  }));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
  history.replaceState(null, "", "/");
  clearCached();
  resetSidebarArrangementForTests();
  resetExtensionItemsForTests();
  resetCapabilitiesForTests();
  setImpersonationStatus(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(path = "/", on: { selectedId?: string; screen?: Screen } = {}) {
  await saveDurableMode(true);
  history.replaceState(null, "", path);
  const container = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <Router><Route path="*" component={() =>
    <DurableAgentList selectedId={on.selectedId} selectedPath={path.split("?")[0]!} visible screen={on.screen ?? {}} now={Date.now()} relativeTime={() => "1h"} Menu={Menu}
      dismissMenu={() => {}} announceFinish={() => {}} />} /></Router>, container);
  const view = within(container);
  await vi.waitFor(() => expect(view.getByRole("link", { name: /Connie/ })).toBeTruthy());
  const row = (name: string) => view.getByRole("link", { name: new RegExp("^" + name) });
  const menu = (label: string) => {
    view.getByRole("button", { name: label }).click();
    return within(view.getByRole("group", { name: label + " actions" }));
  };
  const shown = async (name: string) => vi.waitFor(() => expect(row(name)).toBeTruthy());
  return { container, view, row, menu, shown };
}

describe("extension rows", () => {
  it("shows each item with its icon, time, marks and address", async () => {
    const { row, shown } = await mount("/items/pantry/jar/plum%20jam");
    await shown("Plum jam");
    expect(row("Plum jam").getAttribute("href")).toBe("/items/pantry/jar/plum%20jam");
    expect(row("Plum jam").getAttribute("aria-current")).toBe("page");
    expect(row("Plum jam").textContent).toBe("Plum jam1h");
    expect(row("Plum jam").querySelector(".lucide-archive")).toBeTruthy();
    expect(row("Figs").textContent).toContain(", working");
    expect(row("Figs").querySelector(".lucide-puzzle")).toBeTruthy();
    expect(within(row("Figs")).getByRole("img", { name: "Unread" })).toBeTruthy();
  });
});

// ALG-1292: a question that waits. Seams of the issue's "Testing Decisions" (Pom: "accepted as written").
const billing = { type: "jar", id: "billing", key: "ext//pantry/jar/billing", title: "Billing tests", path: "/x/pantry/jar/billing",
  activityAt: Date.now() - 3_600_000, question: "Which database?" };

describe("an item with a question that waits", () => {
  it("has the dot in place of the time, also after its reply is read, and says that it needs you", async () => {
    give(pantry([{ ...billing, unread: false }]));
    const { row, shown } = await mount();
    await shown("Billing tests");
    expect(within(row("Billing tests")).getByRole("img", { name: "Needs you" })).toBeTruthy();
    expect(within(row("Billing tests")).queryByRole("img", { name: "Unread" })).toBeNull();
    expect(row("Billing tests").textContent).toBe("Billing tests");
    expect(row("Billing tests").parentElement!.classList.contains("unread")).toBe(true);
  });

  it("has the dot on its pinned tile", async () => {
    stored = { items: [], pinned: [billing.key], groups: [] };
    give(pantry([billing]));
    const { row, shown } = await mount();
    await shown("Billing tests");
    expect(row("Billing tests").parentElement!.classList.contains("durable-pinned-tile")).toBe(true);
    expect(within(row("Billing tests")).getByRole("img", { name: "Needs you" })).toBeTruthy();
  });

  it("has no dot on the row of its open chat", async () => {
    give(pantry([{ ...talk, unread: false, question: "Which database?" }]));
    const { row, shown, container } = await mount("/chat/connie?thread=t-1", inThread);
    await shown("Talk");
    expect(current(row("Talk"))).toBe("page");
    expect(container.querySelector(".durable-agent-dot")).toBeNull();
  });

  it.each([
    ["closed", true],
    ["pinned", false],
  ])("marks a %s group, and counts it apart from the new messages", async (_name, closed) => {
    const working = { ...billing, working: true, unread: true };
    const group = { id: "g1", name: "Autumn", items: [billing.key, figs.key] };
    stored = { items: [], pinned: closed ? [] : ["group/g1"], groups: [group] };
    if (closed) localStorage.setItem("mage:collapsed-agent-groups", JSON.stringify(["g1"]));
    give(pantry([working, { ...figs, working: false }]));
    const { view } = await mount();
    const heading = () => view.getAllByRole("link", { name: /^Autumn/ }).at(closed ? -1 : 0)!;
    await vi.waitFor(() => expect(heading().textContent).toContain(", 1 needs you"));
    expect(heading().textContent).toContain(", 1 with new messages");
    expect(heading().textContent).toContain("something is working");
    // The dot takes the place of the spinner of a closed group. A pinned one shows both.
    expect(heading().querySelector(".durable-agent-dot")).toBeTruthy();
    expect(!!heading().querySelector("canvas")).toBe(!closed);
  });

  it("says that it needs you on the group page, and keeps its time", async () => {
    stored = { items: [], pinned: [], groups: [{ id: "g1", name: "Autumn", items: [billing.key] }] };
    give(pantry([billing]));
    await saveDurableMode(true);
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() =>
      <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><GroupPage groupId="g1" sources={sidebarSources({
        selectedPath: "/groups/g1", visible: true, screen: {}, now: Date.now(), relativeTime: () => "1h",
      })} /></>}</PageToolbarSlot>} /></Router>, container);
    const view = within(container);
    const link = await vi.waitFor(() => view.getByRole("link", { name: /Billing tests/ }));
    expect(within(link).getByRole("img", { name: "Needs you" })).toBeTruthy();
    expect(link.textContent).toBe("Billing testsJar1h");
  });
});

describe("a row that opens a thread", () => {
  it("has the address of its chat", async () => {
    give(pantry([{ type: "jar", id: "talk", key: "ext//pantry/jar/talk", title: "Talk", thread: { agentId: "cook", id: "t-1" } }]));
    const { row, shown } = await mount();
    await shown("Talk");
    expect(row("Talk").getAttribute("href")).toBe("/chat/cook?thread=t-1");
  });
});

describe("reading the items", () => {
  it("shows the agents while the read of the items never ends", async () => {
    answer = () => new Promise<Response>(() => {});
    const { view } = await mount();
    expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull();
  });

  it("reads the order again before a new key shows", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const base = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/api/me/sidebar-arrangement" || init?.method) return base(input, init);
      // As after a restart: the gateway knows the keys only after the read of the items.
      if (++reads === 1) return Response.json({ items: ["agent/connie"], pinned: [], groups: [] });
      await held;
      return Response.json({ items: ["agent/connie", plum.key, figs.key], pinned: [], groups: [] });
    }));
    const { view, container, shown } = await mount();
    await vi.waitFor(() => expect(reads).toBeGreaterThan(1));
    expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull();
    release();
    await shown("Plum jam");
    expect([...container.querySelectorAll(".durable-agent-name")].map((name) => name.textContent)).toEqual(["Connie", "Plum jam", "Figs"]);
  });

  it("hides the items of an unavailable extension, and brings them back after sidebar_changed", async () => {
    const { view, shown } = await mount();
    await shown("Plum jam");
    give(broken);
    window.dispatchEvent(new Event("sidebar-changed"));
    await vi.waitFor(() => expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull());
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    give(pantry());
    window.dispatchEvent(new Event("focus"));
    await shown("Plum jam");
  });

  it("keeps the last list when a read fails as a whole", async () => {
    const { row, shown } = await mount();
    await shown("Plum jam");
    const before = calls.filter((url) => url === "/api/me/sidebar-extensions").length;
    answer = () => new Response(null, { status: 500 });
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(calls.filter((url) => url === "/api/me/sidebar-extensions").length).toBe(before + 1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(row("Plum jam")).toBeTruthy();
  });
});

describe("New and row menus", () => {
  const items = (menu: ReturnType<Awaited<ReturnType<typeof mount>>["menu"]>) =>
    [...menu.getByRole("button", { name: /Pin/ }).parentElement!.children].map((element) => element.textContent).filter(Boolean);

  it("has the entries of extensions before New group", async () => {
    const { menu, shown } = await mount();
    await shown("Plum jam");
    const create = menu("New");
    const link = create.getByRole("link", { name: "New jar" });
    expect(link.getAttribute("href")).toBe("/items/new?entry=%2Fx%2Fpantry%2Fnew");
    expect(link.nextElementSibling?.textContent).toBe("New group");
  });

  it("renames an item, with the name of its type on the field", async () => {
    const { view, menu, shown } = await mount();
    await shown("Plum jam");
    menu("Plum jam menu").getByRole("button", { name: "Rename" }).click();
    const field = view.getByRole("textbox", { name: "Jar name" }) as HTMLInputElement;
    field.value = "Quince";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(posts).toEqual([{ extension: "pantry", type: "jar", id: "plum jam", rename: "Quince" }]));
  });

  it("lists Rename, then the actions, and offers Rename only when the item can", async () => {
    const { menu, shown } = await mount();
    await shown("Plum jam");
    expect(items(menu("Plum jam menu")).slice(-3)).toEqual(["Rename", "Seal", "Throw out"]);
    expect(menu("Figs menu").queryByRole("button", { name: "Rename" })).toBeNull();
  });

  it("runs an action at once, and shows its error in a toast", async () => {
    const { menu, shown } = await mount();
    await shown("Plum jam");
    const stopToasts = render(() => <ToastHost />, document.body.appendChild(document.createElement("div")));
    actionError = "This jar is stuck.";
    menu("Plum jam menu").getByRole("button", { name: "Seal" }).click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("This jar is stuck."));
    expect(posts).toEqual([{ extension: "pantry", type: "jar", id: "plum jam", action: "seal" }]);
    stopToasts();
  });

  it("asks before an action with a question, and keeps a failure in the dialog", async () => {
    const { view, menu, shown } = await mount();
    await shown("Plum jam");
    actionError = "This jar is stuck.";
    menu("Plum jam menu").getByRole("button", { name: "Throw out" }).click();
    const dialog = within(view.getByRole("alertdialog", { name: "Throw this jar out?" }));
    expect(posts).toEqual([]);
    dialog.getByRole("button", { name: "Throw out" }).click();
    await vi.waitFor(() => expect(dialog.getByRole("alert").textContent).toBe("This jar is stuck."));
    actionError = undefined;
    dialog.getByRole("button", { name: "Throw out" }).click();
    await vi.waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(posts).toHaveLength(2);
  });

  it("has no entry, Rename or action during impersonation", async () => {
    setImpersonationStatus({ active: true } as never);
    const { menu, shown } = await mount();
    await shown("Plum jam");
    expect(menu("New").queryByRole("link", { name: "New jar" })).toBeNull();
    const row = menu("Plum jam menu");
    expect(row.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(row.queryByRole("button", { name: "Seal" })).toBeNull();
    expect(row.getByRole("button", { name: "Pin" })).toBeTruthy();
  });
});

const projects = (newProject = true) => ({ id: "projects", name: "Projects", status: "ok", newProject,
  types: [{ id: "project", name: "Project", icon: "square-kanban" }], entries: [], items: [] });
const lead = { id: "project-lead", name: "Project Lead" };

/** The two routes of the form, by URL. Other requests keep the answers of the sidebar fixture. */
function formRoutes(routes: Record<string, (body?: unknown) => Response | Promise<Response>>) {
  const sent: [string, unknown][] = [];
  const base = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const route = routes[String(input)];
    // A gateway without the model route, as an older one, unless a test gives it.
    if (!route && String(input).includes("/api/projects/models")) return Response.json({ error: "not_found" }, { status: 404 });
    if (!route) return base(input, init);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (body) sent.push([String(input), body]);
    return route(body);
  }));
  return sent;
}

async function openForm() {
  const mounted = await mount();
  const menu = mounted.menu("New");
  (await vi.waitFor(() => menu.getByRole("button", { name: "New project" }))).click();
  const dialog = await within(document.body).findByRole("dialog", { name: "New project" });
  const form = within(dialog);
  const type = (label: string | RegExp, value: string) => fireEvent.input(form.getByLabelText(label), { target: { value } });
  const submit = () => form.getByRole("button", { name: "Create project" }) as HTMLButtonElement;
  return { ...mounted, dialog, form, type, submit };
}

describe("New project", () => {
  it("creates with Project Lead as the default, and opens the chat", async () => {
    give(projects());
    const sent = formRoutes({
      "/api/projects/new": () => Response.json({ chooseFolder: false, leads: [lead, connie] }),
      "/api/projects": () => Response.json({ id: "p1", leadAgentId: "project-lead", threadId: "t-9" }),
    });
    const { form, type, submit } = await openForm();
    await vi.waitFor(() => expect(form.getByRole("button", { name: "Who leads it" }).textContent).toContain("Project Lead"));
    expect(submit().disabled).toBe(true);
    expect(form.queryByText("Gateway")).toBeNull();
    expect(form.getByText("The project gets its own folder for its files.")).toBeTruthy();
    type("Name", "Orchard");
    submit().click();
    await vi.waitFor(() => expect(location.pathname + location.search).toBe("/chat/project-lead?thread=t-9"));
    expect(sent).toEqual([["/api/projects", { title: "Orchard", lead: "project-lead" }]]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("brings the entry and takes it away when the right changes, without a reload", async () => {
    give(projects(false));
    const { menu } = await mount();
    const open = menu("New");
    expect(open.queryByRole("button", { name: "New project" })).toBeNull();
    give(projects());
    window.dispatchEvent(new Event("sidebar-changed"));
    await vi.waitFor(() => expect(open.queryByRole("button", { name: "New project" })).toBeTruthy());
    give(projects(false));
    window.dispatchEvent(new Event("sidebar-changed"));
    await vi.waitFor(() => expect(open.queryByRole("button", { name: "New project" })).toBeNull());
  });

  it("has no entry when no gateway allows it, or during impersonation", async () => {
    give(projects(false), pantry());
    const first = await mount();
    await first.shown("Plum jam");
    expect(first.menu("New").queryByRole("button", { name: "New project" })).toBeNull();
    dispose!();
    document.body.innerHTML = "";
    resetExtensionItemsForTests();
    setImpersonationStatus({ active: true } as never);
    give(projects(), pantry());
    const second = await mount();
    await second.shown("Plum jam");
    expect(second.menu("New").queryByRole("button", { name: "New project" })).toBeNull();
  });
});

const two = () => { answer = () => Response.json({ extensions: [projects()], linked: [
  { gateway: "studio", status: "ok", extensions: [projects()] },
] }); };
const local = "/api/projects/new";
const studioNew = "/api/relay/gateways/studio/api/projects/new";
const offers = (...leads: object[]) => () => Response.json({ chooseFolder: true, leads });

describe("New project with a linked gateway", () => {
  it("picks nothing at first, ignores a late answer and creates on the chosen gateway", async () => {
    two();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const sent = formRoutes({
      [local]: offers(lead),
      [studioNew]: async () => { await held; return Response.json({ chooseFolder: true, leads: [{ id: "moss", name: "Moss" }] }); },
      "/api/relay/gateways/studio/api/projects": () => Response.json({ id: "p1", leadAgentId: "moss", threadId: "t-9" }),
    });
    const { form, type, submit } = await openForm();
    type("Name", "Orchard");
    const radios = () => form.getAllByRole("radio") as HTMLInputElement[];
    expect(radios().map((radio) => [radio.parentElement!.textContent, radio.checked])).toEqual([["This computer", false], ["studio", false]]);
    expect(submit().disabled).toBe(true);
    expect(form.queryByText(/sleeps/)).toBeNull();
    const before = form.getByRole("button", { name: "Who leads it" }) as HTMLButtonElement;
    expect([before.textContent?.includes("Project Lead"), before.disabled]).toEqual([true, true]);

    radios()[1]!.click();
    expect(form.getByText("The project keeps running when this computer sleeps.")).toBeTruthy();
    expect(form.getByRole("status").textContent).toContain("Loading");
    radios()[0]!.click();
    expect(form.getByText("The project pauses when this computer sleeps.")).toBeTruthy();
    await vi.waitFor(() => expect(form.getByRole("button", { name: "Who leads it" }).textContent).toContain("Project Lead"));
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(form.getByRole("button", { name: "Who leads it" }).textContent).toContain("Project Lead");

    radios()[1]!.click();
    await vi.waitFor(() => expect(form.getByRole("button", { name: "Who leads it" }).textContent).toContain("Choose a lead"));
    expect(submit().disabled).toBe(true);
    form.getByRole("button", { name: "Who leads it" }).click();
    form.getByRole("option", { name: "Moss" }).click();
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
    submit().click();
    await vi.waitFor(() => expect(sent).toEqual([["/api/relay/gateways/studio/api/projects", { title: "Orchard", lead: "moss" }]]));
    await vi.waitFor(() => expect(location.pathname).toBe("/chat/moss%40studio"));
    expect(location.search).toBe("?thread=t-9");
  });

  it("says when a gateway does not answer, keeps the name and tries again", async () => {
    answer = () => Response.json({ extensions: [projects()], linked: [{ gateway: "studio", status: "unavailable" }] });
    let up = false;
    formRoutes({ [local]: offers(lead), [studioNew]: () => up ? offers(lead)() : Response.json({ error: "gateway_offline" }, { status: 502 }) });
    const { form, type, submit } = await openForm();
    type("Name", "Orchard");
    form.getByRole("radio", { name: "studio" }).click();
    await vi.waitFor(() => expect(form.getByText("studio isn't answering. Check that it's awake and online.")).toBeTruthy());
    expect(form.queryByText("Who leads it")).toBeNull();
    expect(form.queryByText(/^Folder/)).toBeNull();
    expect(submit().disabled).toBe(true);
    up = true;
    form.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
    expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("Orchard");
  });

  it("shows the sentence of a refusal, or its own for a gateway without the route", async () => {
    two();
    const off = "Turn on Natural conversations on this gateway to start a project.";
    let asked = 0;
    formRoutes({
      [local]: () => Response.json({ error: "not_found" }, { status: 404 }),
      [studioNew]: () => ++asked === 1 ? Response.json({ error: off }, { status: 403 }) : Response.json({ error: "not_found" }, { status: 404 }),
    });
    const { form, submit } = await openForm();
    form.getByRole("radio", { name: "studio" }).click();
    await vi.waitFor(() => expect(form.getByText(off)).toBeTruthy());
    expect(submit().disabled).toBe(true);
    form.getByRole("radio", { name: "This computer" }).click();
    await vi.waitFor(() => expect(form.getByText("You can't start a project on this computer.")).toBeTruthy());
    form.getByRole("radio", { name: "studio" }).click();
    await vi.waitFor(() => expect(form.getByText("You can't start a project on studio.")).toBeTruthy());
    expect(submit().disabled).toBe(true);
  });

  it("offers no linked gateway of an older version or with Projects off", async () => {
    const older = { ...projects(), newProject: undefined };
    answer = () => Response.json({ extensions: [projects()], linked: [
      { gateway: "studio", status: "ok", extensions: [projects()] },
      { gateway: "older", status: "ok", extensions: [older] },
      { gateway: "off", status: "ok", extensions: [] },
    ] });
    formRoutes({});
    const { form } = await openForm();
    expect(form.getAllByRole("radio").map((radio) => radio.parentElement!.textContent)).toEqual(["This computer", "studio"]);
  });

  it("does not wait for the agent list to offer the leads", async () => {
    give(projects());
    formRoutes({ [local]: offers(lead) });
    const { type, submit } = await openForm();
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/agents" ? new Promise<Response>(() => {}) : base(input, init)));
    type("Name", "Orchard");
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
  });

  it("keeps an error of the create in the form, and says when there is no lead", async () => {
    give(projects());
    let reply = () => Response.json({ error: "Choose an absolute folder." }, { status: 400 });
    formRoutes({ [local]: offers(lead), "/api/projects": () => reply() });
    const { form, type, submit, dialog } = await openForm();
    type("Name", "Orchard");
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
    submit().click();
    await vi.waitFor(() => expect(form.getByRole("alert").textContent).toBe("Choose an absolute folder."));
    reply = () => { throw new TypeError("offline"); };
    submit().click();
    await vi.waitFor(() => expect(form.getByRole("alert").textContent)
      .toBe("Mage did not answer. The project can still appear in the sidebar."));
    expect((form.getByLabelText("Name") as HTMLInputElement).value).toBe("Orchard");
    expect(dialog.isConnected).toBe(true);
  });

  it("says when no agent can lead", async () => {
    give(projects());
    formRoutes({ [local]: offers() });
    const { form, submit } = await openForm();
    await vi.waitFor(() => expect(form.getByText("No agent can lead your project yet. Ask a superadmin for help.")).toBeTruthy());
    expect(submit().disabled).toBe(true);
  });
});

// ALG-1318: the model and thinking level of the Lead. Seam of the issue's "Testing Decisions" (Pom: "go").
const row = (model: string, name: string, provider = "anthropic") => ({ provider, model, name, source: "environment", ready: true });
const opus = row("claude-opus-5-5", "Claude Opus 5.5");
const sonnet = row("claude-sonnet-5-6", "Claude Sonnet 5.6");
const choiceOf = ({ provider, model, source }: typeof opus) => ({ provider, model, source });
const models = (model = opus, thinking: string | null = "high", rows = [opus, sonnet]) => () =>
  Response.json({ models: rows, leadDefault: { model: choiceOf(model), thinking } });
const localModels = "/api/projects/models?lead=project-lead";
const created = () => Response.json({ id: "p1", leadAgentId: "project-lead", threadId: "t-9" });

async function leadForm(routes: Parameters<typeof formRoutes>[0]) {
  give(projects());
  const sent = formRoutes({
    "/api/projects/new": () => Response.json({ chooseFolder: false, leads: [lead, connie] }),
    "/api/projects": created,
    ...routes,
  });
  const opened = await openForm();
  const { form } = opened;
  const field = (label: string) => form.getByRole("button", { name: new RegExp(`^${label}:`) }) as HTMLButtonElement;
  const shows = (model: string, thinking: string) => vi.waitFor(() => {
    expect(field("Model").textContent).toContain(model);
    expect(field("Thinking").textContent).toBe(thinking);
  });
  const pickModel = (name: string) => { field("Model").click(); form.getByRole("option", { name: new RegExp(name) }).click(); };
  const pickThinking = (name: string) => { field("Thinking").click(); form.getByRole("option", { name }).click(); };
  const create = async () => {
    opened.type("Name", "Orchard");
    await vi.waitFor(() => expect(opened.submit().disabled).toBe(false));
    opened.submit().click();
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    return sent.at(-1)![1];
  };
  return { ...opened, sent, field, shows, pickModel, pickThinking, create };
}

describe("New project with the model of the Lead", () => {
  it("starts with the setting of the Lead, and sends no choice", async () => {
    const { form, shows, create } = await leadForm({ [localModels]: models() });
    await shows("Claude Opus 5.5", "Default (High)");
    expect(form.getByText("Project Lead’s default.")).toBeTruthy();
    expect(await create()).toEqual({ title: "Orchard", lead: "project-lead" });
  });

  it("sends a chosen model, and no choice after a pick of the model of the Lead", async () => {
    const { form, shows, pickModel, create } = await leadForm({ [localModels]: models() });
    await shows("Claude Opus 5.5", "Default (High)");
    pickModel("Claude Sonnet 5.6");
    await shows("Claude Sonnet 5.6", "Default (High)");
    expect(form.getByText("Only for this project.")).toBeTruthy();
    expect(form.queryByText("Project Lead’s default.")).toBeNull();
    pickModel("Claude Opus 5.5");
    expect(form.getByText("Project Lead’s default.")).toBeTruthy();
    pickModel("Claude Sonnet 5.6");
    expect(await create()).toEqual({ title: "Orchard", lead: "project-lead", leadModel: { model: choiceOf(sonnet) } });
  });

  it("sends only the thinking level, until the default row takes it away", async () => {
    const { form, shows, pickThinking, create } = await leadForm({ [localModels]: models() });
    await shows("Claude Opus 5.5", "Default (High)");
    pickThinking("Off");
    await shows("Claude Opus 5.5", "Off");
    expect(form.getByText("Only for this project.")).toBeTruthy();
    pickThinking("Default (High)");
    expect(form.getByText("Project Lead’s default.")).toBeTruthy();
    pickThinking("Max");
    expect(await create()).toEqual({ title: "Orchard", lead: "project-lead", leadModel: { thinking: "max" } });
  });

  it("goes back to the setting of the Lead in one press", async () => {
    const { form, shows, pickModel, pickThinking, create } = await leadForm({ [localModels]: models(opus, null) });
    await shows("Claude Opus 5.5", "Default");
    pickModel("Claude Sonnet 5.6");
    pickThinking("Low");
    form.getByRole("button", { name: "Use Project Lead’s default" }).click();
    await shows("Claude Opus 5.5", "Default");
    expect(form.getByText("Project Lead’s default.")).toBeTruthy();
    expect(await create()).toEqual({ title: "Orchard", lead: "project-lead" });
  });

  const pickLead = (form: Awaited<ReturnType<typeof leadForm>>["form"], name: string) => {
    form.getByRole("button", { name: "Who leads it" }).click();
    form.getByRole("option", { name }).click();
  };
  const gpt = row("gpt-5.5", "GPT-5.5", "openai");

  it("starts again with the default of another Lead, and ignores the late list of the earlier one", async () => {
    const held = Promise.withResolvers<Response>();
    let hold = false;
    const { form, field, shows, pickThinking, create } = await leadForm({
      [localModels]: () => hold ? held.promise : models()(),
      "/api/projects/models?lead=connie": models(sonnet, "low"),
    });
    await shows("Claude Opus 5.5", "Default (High)");
    pickThinking("Off");
    pickLead(form, "Connie");
    await shows("Claude Sonnet 5.6", "Default (Low)");
    expect(form.getByText("Connie’s default.")).toBeTruthy();
    hold = true;
    pickLead(form, "Project Lead");
    await vi.waitFor(() => expect([field("Model").disabled, field("Thinking").disabled]).toEqual([true, true]));
    expect(field("Model").getAttribute("aria-label")).toBe("Model: Loading models");
    pickLead(form, "Connie");
    await shows("Claude Sonnet 5.6", "Default (Low)");
    held.resolve(models(gpt, "max", [gpt])());
    await new Promise((resolve) => setTimeout(resolve, 20));
    await shows("Claude Sonnet 5.6", "Default (Low)");
    expect(await create()).toEqual({ title: "Orchard", lead: "connie" });
  });

  it("shows the models of the chosen gateway, and starts again after another gateway", async () => {
    const held = Promise.withResolvers<Response>();
    let hold = false;
    const studioModels = "/api/relay/gateways/studio/api/projects/models?lead=project-lead";
    two();
    const sent = formRoutes({
      [local]: offers(lead), [studioNew]: offers(lead),
      [localModels]: () => hold ? held.promise : models()(),
      [studioModels]: models(gpt, "low", [gpt, sonnet]),
      "/api/relay/gateways/studio/api/projects": created,
    });
    const { form, type, submit } = await openForm();
    const model = () => form.getByRole("button", { name: /^Model:/ });
    const thinking = () => form.getByRole("button", { name: /^Thinking:/ });
    expect(form.queryByRole("button", { name: /^Model:/ })).toBeNull();
    form.getByRole("radio", { name: "This computer" }).click();
    await vi.waitFor(() => expect(model().textContent).toContain("Claude Opus 5.5"));
    thinking().click();
    form.getByRole("option", { name: "Off" }).click();
    form.getByRole("radio", { name: "studio" }).click();
    await vi.waitFor(() => expect(model().textContent).toContain("GPT-5.5"));
    expect(thinking().textContent).toBe("Default (Low)");
    expect(form.getByText("Project Lead’s default.")).toBeTruthy();
    hold = true;
    form.getByRole("radio", { name: "This computer" }).click();
    await vi.waitFor(() => expect(model().getAttribute("aria-label")).toBe("Model: Loading models"));
    form.getByRole("radio", { name: "studio" }).click();
    await vi.waitFor(() => expect(model().textContent).toContain("GPT-5.5"));
    held.resolve(models()());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(model().textContent).toContain("GPT-5.5");
    model().click();
    form.getByRole("option", { name: /Claude Sonnet 5.6/ }).click();
    type("Name", "Orchard");
    submit().click();
    await vi.waitFor(() => expect(sent).toEqual([["/api/relay/gateways/studio/api/projects",
      { title: "Orchard", lead: "project-lead", leadModel: { model: choiceOf(sonnet) } }]]));
  });

  it("creates while the list loads", async () => {
    const { field, create } = await leadForm({ [localModels]: () => new Promise<Response>(() => {}) });
    await vi.waitFor(() => expect(field("Model").disabled).toBe(true));
    expect(await create()).toEqual({ title: "Orchard", lead: "project-lead" });
  });

  it("says when the list fails, creates all the same, and reads again", async () => {
    let up = false;
    const { form, shows, create } = await leadForm({
      [localModels]: () => up ? models()() : Response.json({ error: "Broken." }, { status: 500 }),
      "/api/projects": () => Response.json({ error: "Choose an absolute folder." }, { status: 400 }),
    });
    await vi.waitFor(() => expect(form.getByText("Couldn’t load models.")).toBeTruthy());
    up = true;
    form.getByRole("button", { name: "Try again" }).click();
    await shows("Claude Opus 5.5", "Default (High)");
    expect(form.queryByText("Couldn’t load models.")).toBeNull();
    up = false;
    form.getByRole("button", { name: "Who leads it" }).click();
    form.getByRole("option", { name: "Connie" }).click();
    form.getByRole("button", { name: "Who leads it" }).click();
    form.getByRole("option", { name: "Project Lead" }).click();
    await vi.waitFor(() => expect(form.getByText("Couldn’t load models.")).toBeTruthy());
    expect(await create()).toEqual({ title: "Orchard", lead: "project-lead" });
  });

  it("keeps the choice after a refused create", async () => {
    const { form, shows, pickThinking, create } = await leadForm({
      [localModels]: models(), "/api/projects": () => Response.json({ error: "You cannot give this project that level." }, { status: 400 }),
    });
    await shows("Claude Opus 5.5", "Default (High)");
    pickThinking("Max");
    await create();
    await vi.waitFor(() => expect(form.getByRole("alert").textContent).toBe("You cannot give this project that level."));
    await shows("Claude Opus 5.5", "Max");
  });

  it("is the form of before on a gateway without the model route", async () => {
    const { form, create } = await leadForm({});
    await vi.waitFor(() => expect(form.getByRole("button", { name: "Who leads it" })).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(form.queryByRole("button", { name: /^(Model|Thinking):/ })).toBeNull();
    expect(form.queryByText("Project Lead’s default.")).toBeNull();
    expect(await create()).toEqual({ title: "Orchard", lead: "project-lead" });
  });
});

const folders = "/api/projects/folders";
const start = { recent: [{ path: "~/code/orchard", git: true, by: "Design QA", at: new Date(Date.now() - 6 * 60_000).toISOString() }],
  places: [{ path: "~" }, { path: "/Volumes/Archive" }] };
const picker = (name = "Choose a folder") => within(within(document.body).getByRole("dialog", { name }));
const newProject = () => within(within(document.body).getByRole("dialog", { name: "New project" }));
const option = (name: RegExp) => vi.waitFor(() => picker().getByRole("option", { name }));

describe("New project with a folder", () => {
  it("offers the recent folders, and sends the clicked one until Remove", async () => {
    give(projects());
    const sent = formRoutes({ [local]: offers(lead), [folders]: () => Response.json(start),
      "/api/projects": () => Response.json({ error: "Choose an absolute folder." }, { status: 400 }) });
    await openForm();
    (await vi.waitFor(() => newProject().getByRole("button", { name: /Choose a folder/ }))).click();
    const recent = await option(/orchard/);
    expect(recent.textContent).toBe("orchard~/code/orchardDesign QA, 6m ago");
    expect(picker().getByRole("option", { name: /Home/ })).toBeTruthy();
    expect(picker().getByRole("option", { name: /Archive/ })).toBeTruthy();
    recent.click();
    await vi.waitFor(() => expect((newProject().getByLabelText("Name") as HTMLInputElement).value).toBe("orchard"));
    const submit = () => newProject().getByRole("button", { name: "Create project" }) as HTMLButtonElement;
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
    submit().click();
    await vi.waitFor(() => expect(newProject().getByRole("alert").textContent).toBe("Choose an absolute folder."));
    newProject().getByRole("button", { name: "Remove folder" }).click();
    submit().click();
    await vi.waitFor(() => expect(sent.map(([, body]) => body)).toEqual([
      { title: "orchard", lead: "project-lead", folder: "~/code/orchard" }, { title: "orchard", lead: "project-lead" },
    ]));
  });

  const at = (path: string) => `${folders}?${new URLSearchParams({ path })}`;
  const listing = (path: string, ...rows: object[]) => () => Response.json({ path, found: true, folders: rows });
  /** Home with one Git repo `code`, which holds `docs`. */
  const tree = () => ({ [local]: offers(lead), [folders]: () => Response.json(start),
    [at("~")]: listing("~", { path: "~/code", git: true }, { path: "~/notes" }),
    [at("~/code")]: listing("~/code", { path: "~/code/docs" }), [at("~/notes")]: listing("~/notes") });
  async function openPicker(routes: Parameters<typeof formRoutes>[0] = tree()) {
    give(projects());
    const sent = formRoutes(routes);
    await openForm();
    (await vi.waitFor(() => newProject().getByRole("button", { name: /Choose a folder/ }))).click();
    return sent;
  }
  const way = () => picker().getByRole("navigation", { name: "Location" }).textContent;
  const chosen = (path: string) => vi.waitFor(() => expect(newProject().getByRole("button", { name: `Change folder, now ${path}` })).toBeTruthy());

  it("opens folders, goes back by the way above the list, and uses the open folder", async () => {
    await openPicker();
    (await option(/Home/)).click();
    expect((await option(/code/)).textContent).toBe("codeGit repo");
    expect(way()).toBe("This computerHome");
    expect(picker().getByText("Pick a folder inside")).toBeTruthy();
    expect(picker().queryByRole("button", { name: /^Use/ })).toBeNull();
    picker().getByRole("option", { name: /code/ }).click();
    await option(/docs/);
    expect(way()).toBe("This computerHomecode");
    picker().getByRole("button", { name: "Home" }).click();
    (await option(/code/)).click();
    await option(/docs/);
    picker().getByRole("button", { name: "Use “code”" }).click();
    await chosen("~/code");
  });

  it("checks the name of a new folder, and chooses the new path without a write", async () => {
    const sent = await openPicker();
    (await option(/Home/)).click();
    await option(/notes/);
    picker().getByRole("button", { name: "New folder" }).click();
    const field = picker().getByRole("textbox", { name: "New folder name" });
    const create = (name: string) => {
      fireEvent.input(field, { target: { value: name } });
      picker().getByRole("button", { name: "Create" }).click();
    };
    const refusal = () => picker().getByRole("alert").textContent;
    create(" ");
    expect(refusal()).toBe("Type a name.");
    create("a:b");
    expect(refusal()).toBe("A folder name can’t contain / or :");
    for (const name of [".", ".."]) {
      create("a:b");
      create(" ");
      create(name);
      expect(refusal()).toBe("A folder name can’t contain / or :");
    }
    create("Notes");
    expect(refusal()).toBe("Home already has a folder called “Notes”.");
    create("orchard");
    await chosen("~/orchard");
    expect(sent).toEqual([]);
  });

  const field = () => picker().getByRole("combobox", { name: "Search folders or type a path" }) as HTMLInputElement;
  const write = (value: string) => fireEvent.input(field(), { target: { value } });
  const search = (text: string, path?: string) => `${folders}?${new URLSearchParams({ search: text, ...(path && { path }) })}`;
  const options = () => picker().queryAllByRole("option").map((row) => row.textContent);
  const shows = (...rows: string[]) => vi.waitFor(() => expect(options()).toEqual(rows));
  const button = (name: string) => picker().queryByRole("button", { name });

  it("searches from the open folder in two groups, and ignores a late answer", async () => {
    let answer!: (response: Response) => void;
    let cancelled: AbortSignal | null | undefined;
    await openPicker({ ...tree(),
      [search("bil", "~/code")]: () => new Promise<Response>((resolve) => { answer = resolve; }),
      [search("bill", "~/code")]: () => Response.json({ cut: true, folders: [{ path: "~/code/billing", git: true }, { path: "~/old/Billing" }] }),
      [search("zz", "~/code")]: () => Response.json({ folders: [] }) });
    const held = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === search("bil", "~/code")) cancelled = init?.signal;
      return held(input, init);
    }));
    (await option(/Home/)).click();
    (await option(/code/)).click();
    await option(/docs/);
    write("bil");
    await vi.waitFor(() => expect(answer).toBeTruthy());
    write("bill");
    await shows("billing~/code/billingGit repo", "Billing~/old/Billing");
    expect(cancelled?.aborted).toBe(true);
    answer(Response.json({ folders: [{ path: "~/late" }] }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(options()).toHaveLength(2);
    expect(picker().getByRole("group", { name: "In code" }).textContent).toContain("billing");
    expect(picker().getByRole("group", { name: "Elsewhere on this computer" }).textContent).toContain("~/old/Billing");
    expect(picker().getAllByRole("option")[1]!.querySelector("b")!.textContent).toBe("Bill");
    expect(picker().getByText("The search stopped early. Type more of the name, or the full path.")).toBeTruthy();
    picker().getByRole("button", { name: "Clear" }).click();
    await shows("docs");
    write("zz");
    await vi.waitFor(() => expect(picker().getByText("No folder name contains “zz”.")).toBeTruthy());
    expect(picker().getByText("Try a shorter word, or type the full path.")).toBeTruthy();
  });

  /** `/srv/repos` holds `website`. `.cache` is hidden, so it is in no list. */
  const server = () => ({ ...tree(),
    [at("/srv/repos")]: listing("/srv/repos", { path: "/srv/repos/website", git: true }, { path: "/srv/repos/api" }),
    [at("/srv/repos/website")]: listing("/srv/repos/website"),
    [at("/srv/repos/.cache")]: listing("/srv/repos/.cache"),
    ...Object.fromEntries(["websit", "wbsite", "fresh", "web"].map((name) =>
      [at(`/srv/repos/${name}`), () => Response.json({ path: `/srv/repos/${name}`, found: false, folders: [] })])),
    [at("/no/where")]: () => Response.json({ path: "/no/where", found: false, folders: [] }),
    [at("/no")]: () => Response.json({ path: "/no", found: false, folders: [] }) });

  it("reads a typed or pasted path, also in quotes, with a slash, or of a hidden folder", async () => {
    await openPicker(server());
    await option(/Home/);
    write("'/srv/repos/'");
    await shows("websiteGit repo", "api");
    expect(way()).toBe("This computer/srvrepos");
    write("/srv/repos/web");
    await shows("websiteGit repo");
    expect(button("Use “web”")).toBeNull();
    write("/srv/repos/.cache");
    await vi.waitFor(() => expect(button("Use “.cache”")).toBeTruthy());
    write("\"/srv/repos/website\"");
    await vi.waitFor(() => expect(button("Use “website”")).toBeTruthy());
    button("Use “website”")!.click();
    await chosen("/srv/repos/website");
  });

  it("offers near names and to create a missing folder, and says when a path has nothing", async () => {
    const sent = await openPicker(server());
    await option(/Home/);
    write("/no/where");
    await vi.waitFor(() => expect(picker().getByText("Nothing at /no/where.")).toBeTruthy());
    expect(picker().getByText("Start with ~ for your home folder.")).toBeTruthy();
    write("/srv/repos/wbsite");
    await vi.waitFor(() => expect(picker().getByText("There’s no “wbsite” in repos.")).toBeTruthy());
    expect(picker().getByRole("group", { name: "Did you mean" }).textContent).toContain("/srv/repos/website");
    write("/srv/repos/fresh");
    await vi.waitFor(() => expect(picker().getByText("There’s no “fresh” in repos.")).toBeTruthy());
    picker().getByRole("button", { name: "Create it" }).click();
    await chosen("/srv/repos/fresh");
    expect(sent).toEqual([]);
  });

  const press = (key: string, more: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });
  const highlighted = () => document.getElementById(field().getAttribute("aria-activedescendant") ?? "")?.textContent;

  it("works with the keys: highlight, open, go up, complete a path and use a folder", async () => {
    await openPicker();
    await option(/Home/);
    await vi.waitFor(() => expect(document.activeElement).toBe(field()));
    expect(highlighted()).toContain("orchard");
    press("ArrowDown");
    expect(highlighted()).toBe("Home");
    press("ArrowUp");
    press("ArrowUp");
    expect(highlighted()).toBe("Archive");
    fireEvent.pointerMove(picker().getByRole("option", { name: /Home/ }), { pointerType: "mouse" });
    expect(highlighted()).toBe("Home");
    press("Enter");
    await shows("codeGit repo", "notes");
    press("ArrowRight");
    await shows("docs");
    press("Backspace");
    await shows("codeGit repo", "notes");
    expect(highlighted()).toBe("codeGit repo");
    press("ArrowLeft");
    await option(/Home/);
    expect(highlighted()).toBe("Home");
    write("~/co");
    await shows("codeGit repo");
    press("Tab");
    await shows("docs");
    expect(field().value).toBe("~/code/");
    press("Enter");
    await chosen("~/code");

    // A chosen folder opens its parent, with the folder highlighted.
    newProject().getByRole("button", { name: "Change folder, now ~/code" }).click();
    await shows("codeGit repo", "notes");
    expect(highlighted()).toBe("codeGit repo");
    press("ArrowDown");
    press("Enter");
    await vi.waitFor(() => expect(picker().getByText("No folders in here.")).toBeTruthy());
    expect(way()).toBe("This computerHomenotes");
    press("Enter", { metaKey: true });
    await chosen("~/notes");
  });

  it("closes the name field, then clears the text, then closes the picker with Escape, never the form", async () => {
    await openPicker();
    (await option(/Home/)).click();
    await option(/notes/);
    picker().getByRole("button", { name: "New folder" }).click();
    await vi.waitFor(() => expect(document.activeElement).toBe(picker().getByRole("textbox", { name: "New folder name" })));
    press("Escape");
    expect(picker().queryByRole("textbox", { name: "New folder name" })).toBeNull();
    write("~/co");
    press("Escape");
    expect(field().value).toBe("");
    press("Escape");
    expect(newProject().getByRole("button", { name: "Choose a folder" })).toBeTruthy();
  });

  it("does not focus the field on a touch screen, so no keyboard opens", async () => {
    const media = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({ ...media?.(query), matches: query.includes("pointer: coarse"), addEventListener() {}, removeEventListener() {} }));
    await openPicker();
    await option(/Home/);
    expect(document.activeElement).toBe(picker().getByRole("button", { name: "Back" }));
    picker().getByRole("option", { name: /Home/ }).click();
    await option(/notes/);
    expect(document.activeElement).not.toBe(field());
    // Back in the form, no text field has the focus.
    picker().getByRole("button", { name: "Back" }).click();
    const box = await vi.waitFor(() => newProject().getByRole("button", { name: "Choose a folder" }));
    await vi.waitFor(() => expect(document.activeElement).toBe(box));
  });

  it("focuses the name again after the picker in a narrow window with a mouse", async () => {
    const media = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({ ...media?.(query), matches: query.includes("max-width: 760px"), addEventListener() {}, removeEventListener() {} }));
    await openPicker();
    await option(/Home/);
    picker().getByRole("button", { name: "Back" }).click();
    await vi.waitFor(() => expect(document.activeElement).toBe(newProject().getByRole("textbox", { name: "Name" })));
  });

  it("shows a slow gateway, then no folder at all when it does not answer, until Try again", async () => {
    let reply!: (response: Response) => void;
    await openPicker({ ...tree(), [at("~")]: () => new Promise<Response>((resolve) => { reply = resolve; }) });
    (await option(/Home/)).click();
    await vi.waitFor(() => expect(picker().getByRole("status", { name: "Loading folders" })).toBeTruthy());
    expect(way()).toBe("This computerHome");
    expect(field()).toBeTruthy();
    await vi.waitFor(() => expect(reply).toBeTruthy());
    reply(Response.json({ error: "gateway_offline" }, { status: 502 }));
    await vi.waitFor(() => expect(picker().getByText("Mage isn’t answering.")).toBeTruthy());
    expect(picker().getByText("Check that it’s awake and online. You can also go back and leave the folder empty.")).toBeTruthy();
    expect(options()).toEqual([]);
    expect(picker().queryByRole("navigation", { name: "Location" })).toBeNull();
    picker().getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(picker().getByRole("status", { name: "Loading folders" })).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 0));
    reply(Response.json({ path: "~", found: true, folders: [{ path: "~/code" }] }));
    await shows("code");
  });

  it.each([
    [403, "You can’t choose folders on this gateway.", false],
    [500, "Couldn’t load the folders.", true],
  ])("says why after a %s", async (status, text, retry) => {
    await openPicker({ [local]: offers(lead), [folders]: () => Response.json({ error: "no" }, { status }) });
    await vi.waitFor(() => expect(picker().getByText(text)).toBeTruthy());
    expect(!!button("Try again")).toBe(retry);
  });

  it.each([
    ["macos", "macOS won’t let Mage look in Documents.", false],
    ["permission", "Mage has no permission to look in Documents.", false],
    ["timeout", "Documents isn’t answering.", true],
  ])("shows a folder with the problem %s, which cannot be used", async (problem, text, retry) => {
    await openPicker({ ...tree(), [at("~")]: listing("~", { path: "~/Documents" }),
      [at("~/Documents")]: () => Response.json({ path: "~/Documents", found: true, folders: [], problem }) });
    (await option(/Home/)).click();
    (await option(/Documents/)).click();
    await vi.waitFor(() => expect(picker().getByText(text)).toBeTruthy());
    expect(button("Use “Documents”")).toBeNull();
    expect(button("New folder")).toBeNull();
    expect(!!button("Try again")).toBe(retry);
    picker().getByRole("button", { name: "Home" }).click();
    expect((await option(/Documents/)).querySelector(".lucide-folder-lock") !== null).toBe(problem !== "timeout");
  });

  it.each([
    [{ found: false }, "New folder. Mage makes it with the project."],
    [{ found: true, project: "Design QA", git: { branch: "main" } }, "Design QA works in this folder too."],
    [{ found: true, git: { branch: "main" } }, "Git repo, on main."],
    [{ found: true, git: {} }, "Git repo."],
    [{ found: true }, "Not a Git repo, so workers can’t open PRs from here."],
    [{ found: true, problem: "timeout" }, ""],
  ])("tells below the chosen folder about %j", async (facts, text) => {
    await openPicker({ ...tree(), [at("~/code/orchard")]: () => Response.json({ path: "~/code/orchard", folders: [], ...facts }) });
    (await option(/orchard/)).click();
    const line = () => document.getElementById(newProject().getByRole("button", { name: /Change folder/ }).getAttribute("aria-describedby")!)!;
    await chosen("~/code/orchard");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(line().textContent).toBe(text);
  });
});

describe("groups", () => {
  beforeEach(() => {
    stored = { items: [], pinned: [], groups: [{ id: "g1", name: "Autumn", items: [plum.key, figs.key] }] };
    give(pantry([{ ...plum, lastMessage: "Two left" }, figs]));
  });

  it("marks a closed group for a working and an unread item", async () => {
    localStorage.setItem("mage:collapsed-agent-groups", JSON.stringify(["g1"]));
    const { view } = await mount();
    await vi.waitFor(() => expect(view.getByRole("link", { name: /^Autumn/ }).textContent).toContain("something is working"));
    expect(view.getByRole("link", { name: /^Autumn/ }).textContent).toContain("1 with new messages");
  });

  it("shows the spinner, not the dot, on a closed group with an unread item that asks nothing", async () => {
    localStorage.setItem("mage:collapsed-agent-groups", JSON.stringify(["g1"]));
    const { view } = await mount();
    await vi.waitFor(() => expect(view.getByRole("link", { name: /^Autumn/ }).textContent).toContain("something is working"));
    const heading = view.getByRole("link", { name: /^Autumn/ });
    expect(heading.querySelector("canvas")).toBeTruthy();
    expect(heading.querySelector(".durable-agent-dot")).toBeNull();
  });

  it("puts a new project from Add at the top of its group, and opens its chat", async () => {
    await saveDurableMode(true);
    const made = { type: "project", id: "p1", key: "ext//projects/project/p1", title: "Orchard", thread: { agentId: "project-lead", id: "t-9" } };
    let created = false;
    answer = () => Response.json({ extensions: [pantry([plum, figs]), { ...projects(), items: created ? [made] : [] }] });
    formRoutes({
      "/api/projects/new": () => Response.json({ chooseFolder: false, leads: [lead] }),
      "/api/projects": () => { created = true; return Response.json({ id: "p1", leadAgentId: "project-lead", threadId: "t-9" }); },
    });
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() =>
      <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><GroupPage groupId="g1" sources={sidebarSources({
        selectedPath: "/groups/g1", visible: true, screen: {}, now: Date.now(), relativeTime: () => "1h",
      })} /></>}</PageToolbarSlot>} /></Router>, container);
    const view = within(container);
    await vi.waitFor(() => expect(view.getByRole("link", { name: /Plum jam/ })).toBeTruthy());
    view.getByRole("button", { name: "Add" }).click();
    (await within(document.body).findByRole("button", { name: "New project" })).click();
    const form = within(await within(document.body).findByRole("dialog", { name: "New project" }));
    fireEvent.input(form.getByLabelText("Name"), { target: { value: "Orchard" } });
    const submit = form.getByRole("button", { name: "Create project" }) as HTMLButtonElement;
    await vi.waitFor(() => expect(submit.disabled).toBe(false));
    submit.click();
    await vi.waitFor(() => expect(location.pathname + location.search).toBe("/chat/project-lead?thread=t-9"));
    expect(stored.groups[0]!.items).toEqual([made.key, plum.key, figs.key]);
  });

  it("shows type, message and state on the group page, and Add has the entry with the group", async () => {
    await saveDurableMode(true);
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() =>
      <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><GroupPage groupId="g1" sources={sidebarSources({
        selectedPath: "/groups/g1", visible: true, screen: {}, now: Date.now(), relativeTime: () => "1h",
      })} /></>}</PageToolbarSlot>} /></Router>, container);
    const view = within(container);
    await vi.waitFor(() => expect(view.getByRole("link", { name: /Plum jam/ }).textContent).toBe("Plum jamJarTwo left1h"));
    expect(view.getByRole("link", { name: /Figs/ }).textContent).toBe("FigsCrateWorking");
    view.getByRole("button", { name: "Add" }).click();
    const entry = await within(document.body).findByRole("link", { name: "New jar" });
    expect(entry.getAttribute("href")).toBe("/items/new?entry=%2Fx%2Fpantry%2Fnew&group=g1");
  });
});

describe("following changes", () => {
  const reads = () => calls.filter((url) => url === "/api/me/sidebar-extensions").length;

  it("reads again every 15 seconds only while an extension is unavailable", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { view, shown } = await mount();
    await shown("Plum jam");
    vi.advanceTimersByTime(15_000);
    expect(reads()).toBe(1);
    give(broken);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull());
    give(pantry());
    vi.advanceTimersByTime(15_000);
    await shown("Plum jam");
  });
});

describe("an extension that changes its answer", () => {
  it("shows no time for a time that is not a date", async () => {
    give(pantry([{ ...plum, activityAt: Date.now() * 1_000_000 }]));
    const { row, shown } = await mount();
    await shown("Plum jam");
    expect(row("Plum jam").textContent).toBe("Plum jam");
  });
});

const studio = (items: object[] = [{ ...plum, key: "ext/Mac-Studio/pantry/jar/plum%20jam" }], rest: object = {}) =>
  ({ gateway: "Mac-Studio", status: "ok", extensions: [{ ...pantry(items), ...rest }] });
const away = { gateway: "Mac-Studio", status: "unavailable" };
const giveBoth = (local: object[], ...linked: object[]) => { answer = () => Response.json({ extensions: local, linked }); };

describe("items of a linked gateway", () => {
  it("shows the name of the gateway, with a row of its own for the same ID", async () => {
    giveBoth([pantry([plum])], studio());
    const { view } = await mount("/items/Mac-Studio/pantry/jar/plum%20jam");
    await vi.waitFor(() => expect(view.getAllByRole("link", { name: /^Plum jam/ }).length).toBeGreaterThan(0));
    const rows = view.getAllByRole("link", { name: /^Plum jam/ });
    expect(rows.map((row) => [row.getAttribute("href"), row.textContent, row.getAttribute("aria-current")])).toEqual([
      ["/items/pantry/jar/plum%20jam", "Plum jam1h", null],
      ["/items/Mac-Studio/pantry/jar/plum%20jam", "Plum jam@Mac-Studio, on Mac-Studio1h", "page"],
    ]);
  });
});

describe("following a linked gateway", () => {
  it("drops the items of a gateway that goes offline, and brings them back, without a reload", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    giveBoth([], studio());
    const { view, shown } = await mount();
    await shown("Plum jam");
    // Nothing tells the browser that the gateway went away: only the timer can.
    giveBoth([], away);
    vi.advanceTimersByTime(15_000);
    await vi.waitFor(() => expect(view.queryByRole("link", { name: /^Plum jam/ })).toBeNull());
    giveBoth([], studio());
    vi.advanceTimersByTime(15_000);
    await shown("Plum jam");
  });
});

describe("a read with the same answer", () => {
  it("leaves the open New menu and its focus", async () => {
    giveBoth([pantry([])], studio([]));
    const { menu } = await mount();
    await vi.waitFor(() => expect(calls).toContain("/api/me/sidebar-extensions"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const create = menu("New");
    const entry = create.getAllByText("New jar")[0]!.closest<HTMLElement>("a, button")!;
    entry.focus();
    const reads = calls.filter((url) => url === "/api/me/sidebar-extensions").length;
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(calls.filter((url) => url === "/api/me/sidebar-extensions").length).toBe(reads + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(entry);
    expect(entry.isConnected).toBe(true);
  });
});

const newJar = "/items/new?entry=%2Fx%2Fpantry%2Fnew";

describe("New with linked gateways", () => {
  async function open(local: object[], ...linked: object[]) {
    giveBoth(local, ...linked);
    const mounted = await mount();
    await vi.waitFor(() => expect(calls).toContain("/api/me/sidebar-extensions"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    return mounted;
  }

  it("asks for the gateway when several have the entry, and starts again after a close", async () => {
    const { view, menu } = await open([pantry([])], studio([], { entries: [{ name: "New crock", icon: "plus", path: "/x/pantry/new" }] }));
    const create = menu("New");
    expect(create.queryByRole("link", { name: "New jar" })).toBeNull();
    expect(create.queryByText("New crock")).toBeNull();
    create.getByRole("button", { name: "New jar" }).click();
    expect(create.getByText("New jar on")).toBeTruthy();
    expect(create.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["This computer", newJar], ["Mac-Studio", newJar + "&gateway=Mac-Studio"],
    ]);
    expect(create.queryByRole("button", { name: "New group" })).toBeNull();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("This computer"));
    view.getByRole("button", { name: "New" }).click();
    expect(menu("New").getByRole("button", { name: "New jar" })).toBeTruthy();
  });

  it("opens the page at once when only one gateway has the entry", async () => {
    const { menu } = await open([], studio([]));
    expect(menu("New").getByRole("link", { name: "New jar" }).getAttribute("href")).toBe(newJar + "&gateway=Mac-Studio");
  });
});

describe("Add with linked gateways", () => {
  it("asks in place of all its content, with the group in each address, also after a read", async () => {
    stored = { items: [], pinned: [], groups: [{ id: "g1", name: "Autumn", items: [] }] };
    giveBoth([pantry([plum])], studio([]));
    await saveDurableMode(true);
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() =>
      <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><GroupPage groupId="g1" sources={sidebarSources({
        selectedPath: "/groups/g1", visible: true, screen: {}, now: Date.now(), relativeTime: () => "1h",
      })} /></>}</PageToolbarSlot>} /></Router>, container);
    (await within(container).findByRole("button", { name: "Add" })).click();
    const add = within(await within(document.body).findByRole("group", { name: "Add to group" }));
    (await add.findByRole("button", { name: "New jar" })).click();
    expect(add.queryByRole("searchbox")).toBeNull();
    expect(add.queryByText("Move to this group")).toBeNull();
    expect(add.getByText("New jar on")).toBeTruthy();
    const choices = () => add.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(choices()).toEqual([newJar + "&group=g1", newJar + "&gateway=Mac-Studio&group=g1"]);
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("This computer"));
    // A changed answer keeps the question.
    giveBoth([pantry([figs])], studio([], { entries: [] }));
    const reads = calls.filter((url) => url === "/api/me/sidebar-extensions").length;
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(calls.filter((url) => url === "/api/me/sidebar-extensions").length).toBe(reads + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(add.getByText("New jar on")).toBeTruthy();
  });
});

describe("row actions of a linked item", () => {
  const relay = "/api/relay/gateways/Mac-Studio/api/me/sidebar-extensions/action";
  const silent = "The gateway “Mac-Studio” did not answer.";

  async function linked(response: () => Response) {
    giveBoth([], studio([{ ...plum, key: "ext/Mac-Studio/pantry/jar/plum%20jam" }]));
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== relay) return base(input, init);
      calls.push(relay);
      posts.push(JSON.parse(String(init!.body)));
      return response();
    }));
    const mounted = await mount();
    await mounted.shown("Plum jam");
    return mounted;
  }

  it("renames through the gateway of the item", async () => {
    const { view, menu } = await linked(() => Response.json({ ok: true }));
    menu("Plum jam menu").getByRole("button", { name: "Rename" }).click();
    const field = view.getByRole("textbox", { name: "Jar name" }) as HTMLInputElement;
    field.value = "Quince";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(posts).toEqual([{ extension: "pantry", type: "jar", id: "plum jam", rename: "Quince" }]));
    expect(calls).toContain(relay);
  });

  it("says that the gateway did not answer, and never shows a code", async () => {
    let error = "gateway_offline";
    const { view, menu } = await linked(() => Response.json({ error }, { status: 502 }));
    menu("Plum jam menu").getByRole("button", { name: "Throw out" }).click();
    const dialog = within(view.getByRole("alertdialog", { name: "Throw this jar out?" }));
    const confirm = () => dialog.getByRole("button", { name: "Throw out" }).click();
    confirm();
    await vi.waitFor(() => expect(dialog.getByRole("alert").textContent).toBe(silent));
    error = "This jar is stuck.";
    confirm();
    await vi.waitFor(() => expect(dialog.getByRole("alert").textContent).toBe("This jar is stuck."));
    error = "invalid_request";
    confirm();
    await vi.waitFor(() => expect(dialog.getByRole("alert").textContent).toBe("The action failed."));
  });

  it("says the same when no answer comes", async () => {
    const { view, menu } = await linked(() => { throw new TypeError("Failed to fetch"); });
    menu("Plum jam menu").getByRole("button", { name: "Throw out" }).click();
    const dialog = within(view.getByRole("alertdialog", { name: "Throw this jar out?" }));
    dialog.getByRole("button", { name: "Throw out" }).click();
    await vi.waitFor(() => expect(dialog.getByRole("alert").textContent).toBe(silent));
  });
});

describe("one gateway that lists an entry twice", () => {
  it("still opens the page without a question", async () => {
    const entry = { name: "New jar", icon: "plus", path: "/x/pantry/new" };
    giveBoth([{ ...pantry([]), entries: [entry, entry] }]);
    const { menu } = await mount();
    await vi.waitFor(() => expect(calls).toContain("/api/me/sidebar-extensions"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(menu("New").getByRole("link", { name: "New jar" }).getAttribute("href")).toBe(newJar);
  });
});

describe("the failure text of a local action", () => {
  it("shows as the extension wrote it", async () => {
    const { view, menu, shown } = await mount();
    await shown("Plum jam");
    actionError = "shelf_full";
    menu("Plum jam menu").getByRole("button", { name: "Throw out" }).click();
    const dialog = within(view.getByRole("alertdialog", { name: "Throw this jar out?" }));
    dialog.getByRole("button", { name: "Throw out" }).click();
    await vi.waitFor(() => expect(dialog.getByRole("alert").textContent).toBe("shelf_full"));
  });
});

describe("an agent that is hidden from the sidebar", () => {
  const otto = { id: "otto", name: "Otto", hiddenFromSidebar: true };
  const arrangement = () => ({ items: ["agent/otto", "agent/connie"], pinned: [],
    groups: [{ id: "g1", name: "Autumn", items: ["agent/otto"] }] });

  it("has no row, keeps its place, and comes back without the field", async () => {
    agents = [connie, otto];
    stored = arrangement();
    stored.pinned = ["agent/otto"];
    const { view, row } = await mount();
    expect(view.queryByRole("link", { name: /^Otto/ })).toBeNull();
    expect(stored.pinned).toEqual(["agent/otto"]);
    agents = [connie, { id: "otto", name: "Otto" }];
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(row("Otto")).toBeTruthy());
  });

  it("is on no group page and not among the items that Add can move", async () => {
    agents = [connie, otto];
    stored = arrangement();
    agents = [connie, otto, { id: "pia", name: "Pia", hiddenFromSidebar: true }];
    stored.groups[0]!.items = ["agent/otto", "agent/connie"];
    await saveDurableMode(true);
    const container = document.body.appendChild(document.createElement("div"));
    dispose = render(() => <Router><Route path="*" component={() =>
      <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><GroupPage groupId="g1" sources={sidebarSources({
        selectedPath: "/groups/g1", visible: true, screen: {}, now: Date.now(), relativeTime: () => "1h",
      })} /></>}</PageToolbarSlot>} /></Router>, container);
    const view = within(container);
    await vi.waitFor(() => expect(view.getByRole("link", { name: /Connie/ })).toBeTruthy());
    expect(view.queryByRole("link", { name: /Otto/ })).toBeNull();
    view.getByRole("button", { name: "Add" }).click();
    const add = within(await within(document.body).findByRole("group", { name: "Add to group" }));
    // Pia is in no group, so only the hidden field keeps it out of Add.
    expect(add.queryByText("Pia")).toBeNull();
  });
});

/** The project of an agent: an item that is a thread of that agent. */
const talk = { type: "jar", id: "talk", key: "ext//pantry/jar/talk", title: "Talk",
  thread: { agentId: "connie", id: "t-1" }, lastMessage: "Lead: Done.", unread: true };
const inThread = { selectedId: "connie", screen: { agentId: "connie", thread: "t-1" } };
const inMain = { selectedId: "connie", screen: { agentId: "connie" } };
const current = (link: HTMLElement) => link.getAttribute("aria-current");

describe("the open project", () => {
  beforeEach(() => give(pantry([talk])));

  it.each([
    ["in the list", { items: [], pinned: [], groups: [] }],
    ["as a pinned tile", { items: [], pinned: [talk.key], groups: [] }],
    ["in a group", { items: [], pinned: [], groups: [{ id: "g1", name: "Autumn", items: [talk.key] }] }],
  ])("is selected and has no dot, %s", async (_place, arrangement) => {
    stored = arrangement;
    const { row, shown, container } = await mount("/chat/connie?thread=t-1", inThread);
    await shown("Talk");
    expect(current(row("Talk"))).toBe("page");
    expect(container.querySelector(".durable-agent-dot")).toBeNull();
  });

  it("is not selected in Main of its agent, and keeps its dot", async () => {
    const { row, shown, container } = await mount("/chat/connie", inMain);
    await shown("Talk");
    expect(current(row("Talk"))).toBeNull();
    expect(container.querySelector(".durable-agent-dot")).toBeTruthy();
    expect(current(row("Connie"))).toBe("page");
  });
});

describe("the row of the lead", () => {
  beforeEach(() => give(pantry([talk])));

  it.each([true, false])("is not selected while its project is open, threads as tabs %s", async (tabs) => {
    threadsAsTabs = tabs;
    const { row, shown } = await mount("/chat/connie?thread=t-1", inThread);
    await shown("Talk");
    expect(current(row("Talk"))).toBe("page");
    await vi.waitFor(() => expect(current(row("Connie"))).toBeNull());
  });
});

describe("a project of a linked gateway", () => {
  it("names its gateway only in the tooltip, as a thread row does", async () => {
    const thread = { agentId: "connie@Mac-Studio", id: "t-1" };
    giveBoth([], studio([{ ...talk, key: "ext/Mac-Studio/pantry/jar/talk", thread }]));
    const { row, shown, container } = await mount();
    await shown("Talk");
    expect(row("Talk").textContent).toBe("Talk");
    expect(row("Talk").getAttribute("title")).toBe("Jar · Mac-Studio · Lead: Done.");
    expect(container.querySelector('[title^="Runs on"]')).toBeNull();
  });
});

describe("a run of an agent with a thread item", () => {
  class Socket {
    static OPEN = 1;
    static last: Socket;
    readyState = 1;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    constructor() { Socket.last = this; }
    send() {}
    close() {}
  }

  it("reads the items again, and an event of another agent does not", async () => {
    vi.stubGlobal("WebSocket", Socket);
    give(pantry([{ ...talk, working: false }]));
    const stopEvents = render(() => <TurnNotifier enabled={true} />, document.body.appendChild(document.createElement("div")));
    try {
      const { row, shown } = await mount();
      await shown("Talk");
      const reads = () => calls.filter((url) => url === "/api/me/sidebar-extensions").length;
      const before = reads();
      const activity = (agentId: string) =>
        Socket.last.onmessage!({ data: JSON.stringify({ type: "agent_activity", agentId }) });
      give(pantry([{ ...talk, working: true }]));
      activity("otto");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(reads()).toBe(before);
      activity("connie");
      await vi.waitFor(() => expect(row("Talk").textContent).toContain(", working"));
      expect(reads()).toBe(before + 1);
    } finally {
      stopEvents();
    }
  });
});

// ALG-1294: the entry of a list. Seam of the issue's "Testing Decisions" (Pom: "the groom result is accepted as written").
const everyJar = { type: "list", id: "all", key: "ext//pantry/list/all", title: "Jars", list: "jar" };
const listed = (...items: object[]) => ({ ...pantry(items),
  types: [{ id: "list", name: "Jar list", icon: "folder-kanban" }, { id: "jar", name: "Jar", icon: "archive" }], entries: [] });
const giveStudio = (local: object[], studio: object[]) => {
  answer = () => Response.json({ extensions: local, linked: [{ gateway: "Mac-Studio", status: "ok", extensions: studio }] });
};
const jarOf = (id: string, more: object = {}) => ({ type: "jar", id, key: "ext//pantry/jar/" + id, title: id, path: "/x/pantry/jar/" + id, ...more });

describe("the entry of a list", () => {
  it("is one entry for all gateways, without a gateway, and opens the local list", async () => {
    giveStudio([listed(everyJar)], [listed({ ...everyJar, title: "Studio jars" })]);
    const { view, row, shown } = await mount("/items/pantry/list/all");
    await shown("Jars");
    expect(view.getAllByRole("link", { name: /[Jj]ars/ })).toEqual([row("Jars")]);
    expect(row("Jars").getAttribute("href")).toBe("/items/pantry/list/all");
    expect(row("Jars").getAttribute("aria-current")).toBe("page");
    expect(row("Jars").textContent).toBe("Jars");
    expect(row("Jars").querySelector(".lucide-folder-kanban")).toBeTruthy();
  });

  it("comes from a linked gateway when only that one has it, with no gateway in its name or address", async () => {
    giveStudio([], [listed(everyJar)]);
    const { row, shown } = await mount();
    await shown("Jars");
    expect(row("Jars").getAttribute("href")).toBe("/items/pantry/list/all");
    expect(row("Jars").textContent).toBe("Jars");
  });

  it("needs you while an item of its list on any gateway has a question, also while it is open", async () => {
    const theirs = (more: object) => giveStudio([listed(everyJar, jarOf("plum", { unread: true }))], [listed(jarOf("figs", more))]);
    theirs({ question: "Which lid?" });
    const { row, shown } = await mount("/items/pantry/list/all");
    await shown("Jars");
    expect(within(row("Jars")).getByRole("img", { name: "Needs you" })).toBeTruthy();
    theirs({ unread: true });
    window.dispatchEvent(new Event("sidebar-changed"));
    await vi.waitFor(() => expect(within(row("Jars")).queryByRole("img")).toBeNull());
  });
});
