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

describe("New project with a folder", () => {
  it("keeps one folder for each gateway, takes the name from it and never sends the folder of another one", async () => {
    two();
    const sent = formRoutes({
      [local]: offers(lead), [studioNew]: offers(lead),
      "/api/projects": () => Response.json({ id: "p1", leadAgentId: "project-lead", threadId: "t-1" }),
    });
    const { form } = await openForm();
    const box = () => form.getByRole("button", { name: /Choose a folder/ }) as HTMLButtonElement;
    expect(box().disabled).toBe(true);
    expect(form.getByText("Pick a gateway first.")).toBeTruthy();
    form.getByRole("radio", { name: "studio" }).click();
    await vi.waitFor(() => expect(form.getByText("Folder on studio")).toBeTruthy());
    box().click();
    const path = within(document.body).getByRole("dialog", { name: "Choose a folder" });
    expect(within(document.body).queryByRole("dialog", { name: "New project" })).toBeNull();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(path.isConnected).toBe(false);
    const again = () => within(within(document.body).getByRole("dialog", { name: "New project" }));
    again().getByRole("button", { name: /Choose a folder/ }).click();
    const field = within(within(document.body).getByRole("dialog", { name: "Choose a folder" }));
    fireEvent.input(field.getByRole("textbox", { name: "Folder path" }), { target: { value: "/srv/repos/website/" } });
    field.getByRole("button", { name: "Use this folder" }).click();
    await vi.waitFor(() => expect(within(document.body).getByRole("dialog", { name: "New project" })).toBeTruthy());
    expect((again().getByLabelText("Name") as HTMLInputElement).value).toBe("website");
    expect(again().getByRole("button", { name: "Change folder, now /srv/repos/website/" }).textContent).toContain("Change");

    again().getByRole("radio", { name: "This computer" }).click();
    await vi.waitFor(() => expect(again().getByText("Folder on this computer")).toBeTruthy());
    await vi.waitFor(() => expect((again().getByRole("button", { name: "Create project" }) as HTMLButtonElement).disabled).toBe(false));
    expect(again().queryByRole("button", { name: /Change folder/ })).toBeNull();
    again().getByRole("button", { name: "Create project" }).click();
    await vi.waitFor(() => expect(sent).toEqual([["/api/projects", { title: "website", lead: "project-lead" }]]));
  });

  it("sends the folder, and drops it after Remove", async () => {
    give(projects());
    const sent = formRoutes({ [local]: offers(lead), "/api/projects": () => Response.json({ error: "Choose an absolute folder." }, { status: 400 }) });
    const { type } = await openForm();
    const form = () => within(within(document.body).getByRole("dialog", { name: "New project" }));
    const submit = () => form().getByRole("button", { name: "Create project" }) as HTMLButtonElement;
    type("Name", "Orchard");
    const choose = await vi.waitFor(() => form().getByRole("button", { name: /Choose a folder/ }));
    expect(form().getByText("Folder")).toBeTruthy();
    choose.click();
    const field = within(within(document.body).getByRole("dialog", { name: "Choose a folder" }));
    fireEvent.input(field.getByRole("textbox", { name: "Folder path" }), { target: { value: "~/code/orchard" } });
    field.getByRole("button", { name: "Use this folder" }).click();
    await vi.waitFor(() => expect(submit().disabled).toBe(false));
    submit().click();
    await vi.waitFor(() => expect(form().getByRole("alert").textContent).toBe("Choose an absolute folder."));
    form().getByRole("button", { name: "Remove folder" }).click();
    submit().click();
    await vi.waitFor(() => expect(sent.map(([, body]) => body)).toEqual([
      { title: "Orchard", lead: "project-lead", folder: "~/code/orchard" }, { title: "Orchard", lead: "project-lead" },
    ]));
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
