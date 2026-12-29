// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByRole, findByText, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { apiFetch } from "./api/core";
import { resetCapabilitiesForTests, reloadCapabilities } from "./lib/capabilities";
import { resetDeviceSignInForTests } from "./lib/device-sign-in";

// A full page load, which jsdom cannot do.
const { loadApp } = vi.hoisted(() => ({ loadApp: vi.fn() }));
vi.mock("./lib/load-app", () => ({ loadApp }));

/** What `GET /api/capabilities` answers: a signed-in device, the computer, a multi-user gateway, or a refusal. */
type Gateway = "device" | "computer" | "plain" | "multiUser" | "signedOut" | "otherHost" | "down";

let gateway: Gateway;
/** No agent by default, so the home page of a test opens no chat. */
let agents: Array<typeof agent>;
/** The answer of one sign-in request. A 204 signs the device in. */
let signInAnswer: () => Response;
let signOutAnswer: () => Response;
let requests: Array<{ method: string; path: string; body?: unknown }>;
let root: HTMLDivElement;
let dispose: (() => void) | undefined;

const refusal = (status: number, error: string) => Response.json({ error }, { status });
const agent = { id: "demo", name: "Demo agent", description: "Device fixture" };

function capabilitiesAnswer(): Response {
  if (gateway === "signedOut") return refusal(401, "device_sign_in_required");
  if (gateway === "otherHost") return refusal(403, "forbidden_host");
  // A multi-user gateway answers a device with no session with no user.
  if (gateway === "multiUser") return Response.json({ version: 2, extensions: {}, agents: [], multiUser: true });
  if (gateway === "down") return new Response("Bad Gateway", { status: 502 });
  return Response.json({
    version: 2, extensions: {}, agents: agents.map(({ id }) => id), multiUser: false,
    ...(gateway === "plain" ? {} : { remoteAccess: gateway }),
  });
}

beforeEach(() => {
  gateway = "device";
  agents = [];
  signInAnswer = () => { gateway = "device"; return new Response(null, { status: 204 }); };
  signOutAnswer = () => new Response(null, { status: 204 });
  requests = [];
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readonly readyState = 0;
    close() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    requests.push({ method: init?.method ?? "GET", path, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (path === "/api/capabilities") return capabilitiesAnswer();
    if (path === "/api/remote-access/sign-in") return signInAnswer();
    if (path === "/api/remote-access/sign-out") return signOutAnswer();
    if (path === "/api/agents") return Response.json(agents);
    if (path === "/api/agents/sessions") return Response.json({ items: [] });
    if (path === "/api/chat-projects") return Response.json({ items: [] });
    if (path === "/api/schedules") return Response.json({});
    return Response.json({});
  }));
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
  resetCapabilitiesForTests();
  resetDeviceSignInForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(address: string) {
  history.replaceState({}, "", address);
  dispose = render(() => <App />, root);
}

const heading = (name: string) => findByRole(root, "heading", { name, level: 1 });
const signIns = () => requests.filter((request) => request.path === "/api/remote-access/sign-in");

describe("a device that is not signed in", () => {
  it.each(["signedOut", "otherHost"] as const)("shows how to get a new link, and no login form (%s)", async (answer) => {
    gateway = answer;
    open("/chat/demo");

    await heading("This device isn’t signed in");
    expect(root.textContent).toContain("Get a QR code or a link from your computer.");
    expect(root.textContent).toContain("Open Mage on your computer.");
    expect(root.textContent).toContain("Go to Settings › Remote access and click Show QR code.");
    expect(root.textContent).toContain("Scan it with this device, or open its link here.");
    expect(queryByRole(root, "button")).toBeNull();
    expect(location.pathname).toBe("/chat/demo");
    expect(document.title).toBe("Mage");
  });

  it("is found also when the caller reads the body of the refusal at once", async () => {
    agents = [agent];
    open("/agents");
    await findByText(root, "Demo agent");

    gateway = "signedOut";
    const response = await apiFetch("/api/capabilities");

    expect(await response.json()).toEqual({ error: "device_sign_in_required" });
    await heading("This device isn’t signed in");
  });

  it("replaces an open app when the session ends", async () => {
    agents = [agent];
    open("/agents");
    await findByText(root, "Demo agent");

    gateway = "signedOut";
    await reloadCapabilities().catch(() => undefined);

    await heading("This device isn’t signed in");
    expect(queryByRole(root, "complementary")).toBeNull();
    expect(root.textContent).not.toContain("Demo agent");
    expect(location.pathname).toBe("/agents");
  });
});

const atHome = () => waitFor(() => expect(location.pathname).toBe("/"));
const SECRET = "Zk3rTqv8mYd2LpWc5nHbXa";
const posted = (secret: string) => ({ method: "POST", path: "/api/remote-access/sign-in", body: { secret } });

describe("the sign-in page", () => {
  it("signs in from the link with no button, and leaves no trace of the secret", async () => {
    gateway = "signedOut";
    history.replaceState({}, "", `/sign-in#${SECRET}`);
    const entries = history.length;
    const logs = ["log", "info", "warn", "error", "debug"].map((name) => vi.spyOn(console, name as "log"));
    dispose = render(() => <App />, root);

    expect(root.textContent).toContain("Signing in…");
    expect(queryByRole(root, "button")).toBeNull();
    expect(location.hash).toBe("");

    await atHome();
    await findByRole(root, "complementary");
    expect(history.length).toBe(entries);
    expect(signIns()).toEqual([posted(SECRET)]);
    expect(JSON.stringify([localStorage, sessionStorage, document.title, ...logs.map((log) => log.mock.calls)])).not.toContain(SECRET);
  });

  it("reads the capabilities once before it uses the link", async () => {
    gateway = "signedOut";
    signInAnswer = () => refusal(410, "link_used");
    open(`/sign-in#${SECRET}`);

    await heading("This link was already used");
    expect(requests.map(({ path }) => path)).toEqual(["/api/capabilities", "/api/remote-access/sign-in"]);
  });

  /** The first capability read is refused late, after a newer link is already open. */
  async function openNewLinkDuringRefusedRead(next: Gateway) {
    gateway = "signedOut";
    const answer = globalThis.fetch;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let reads = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await answer(input, init);
      if (String(input).endsWith("/api/capabilities") && ++reads === 1) await held;
      return response;
    });
    open(`/sign-in#${SECRET}`);
    await waitFor(() => expect(reads).toBe(1));
    gateway = next;
    location.hash = "freshSecret";
    await waitFor(() => expect(location.hash).toBe(""));
    release();
  }

  it("does not use a new link on the refusal of an older read", async () => {
    await openNewLinkDuringRefusedRead("down");

    await findByRole(root, "button", { name: "Try again" });
    expect(signIns()).toEqual([]);
  });

  it("opens the app when the newer read says that the device is in", async () => {
    await openNewLinkDuringRefusedRead("device");

    await atHome();
    await findByRole(root, "complementary");
    expect(root.textContent).not.toContain("This device isn’t signed in");
  });

  it.each([
    ["link_used", "This link was already used", "Each link signs in one device, once."],
    ["link_expired", "This link expired", "Each link works for 10 minutes."],
  ])("says why a dead link (%s) does not sign in", async (error, title, lead) => {
    gateway = "signedOut";
    signInAnswer = () => refusal(410, error);
    open(`/sign-in#${SECRET}`);

    await heading(title);
    expect(root.textContent).toContain(lead);
    expect(root.textContent!.includes("Wasn’t you? Click Sign out all devices on the same page.")).toBe(error === "link_used");
    expect(queryByRole(root, "button")).toBeNull();
    expect(location.pathname).toBe("/sign-in");
    expect(signIns()).toHaveLength(1);
  });

  it.each([
    ["no link", "signedOut", "/sign-in"],
    ["a changed host name", "otherHost", `/sign-in#${SECRET}`],
  ] as const)("shows the steps for %s", async (_case, answer, address) => {
    gateway = answer;
    signInAnswer = () => refusal(403, "forbidden_host");
    open(address);

    await heading("This device isn’t signed in");
  });

  it("opens a new link in the same tab after a dead one", async () => {
    gateway = "signedOut";
    signInAnswer = () => refusal(410, "link_expired");
    open(`/sign-in#${SECRET}`);
    await heading("This link expired");

    signInAnswer = () => { gateway = "device"; return new Response(null, { status: 204 }); };
    location.hash = "freshSecret";

    await atHome();
    await findByRole(root, "complementary");
    expect(signIns()).toEqual([posted(SECRET), posted("freshSecret")]);
  });

  it.each(["computer", "plain"] as const)("goes home and keeps the link for a later device (%s)", async (answer) => {
    gateway = answer;
    open(`/sign-in#${SECRET}`);

    await waitFor(() => expect(location.pathname).not.toBe("/sign-in"));
    expect(location.hash).toBe("");
    expect(signIns()).toEqual([]);
  });

  it("opens the app for a signed-in device with no link", async () => {
    open("/sign-in");

    await atHome();
    expect(signIns()).toEqual([]);
  });

  it.each([
    ["a new link", () => new Response(null, { status: 204 })],
    ["a dead link", () => refusal(410, "link_used")],
  ])("posts %s once on a signed-in device, then opens the app", async (_case, answer) => {
    signInAnswer = answer;
    open(`/sign-in#${SECRET}`);

    await atHome();
    await findByRole(root, "complementary");
    expect(signIns()).toEqual([posted(SECRET)]);
  });

  it.each(["capabilities", "sign-in"])("keeps the link and tries again when the %s request gets no answer", async (step) => {
    gateway = step === "capabilities" ? "down" : "signedOut";
    if (step === "sign-in") signInAnswer = () => { throw new TypeError("Failed to fetch"); };
    open(`/sign-in#${SECRET}`);

    const retry = await findByRole(root, "button", { name: "Try again" });
    expect(root.textContent).toContain("Couldn’t reach Mage on your computer.");
    expect(location.pathname).toBe("/sign-in");

    gateway = "signedOut";
    signInAnswer = () => { gateway = "device"; return new Response(null, { status: 204 }); };
    requests = [];
    retry.click();

    await atHome();
    await findByRole(root, "complementary");
    expect(signIns()).toEqual([posted(SECRET)]);
  });
});

describe("the sign-in page of a multi-user gateway", () => {
  beforeEach(() => {
    gateway = "multiUser";
    loadApp.mockReset();
    signInAnswer = () => new Response(null, { status: 204 });
  });

  it("sends the secret, then loads the app again from its base path", async () => {
    open(`/sign-in#${SECRET}`);

    await waitFor(() => expect(loadApp).toHaveBeenCalledWith());
    expect(signIns()).toEqual([posted(SECRET)]);
    expect(location.hash).toBe("");
  });

  it.each([["link_used", "This link was already used"], ["link_expired", "This link expired"]])("shows a dead link (%s)", async (error, title) => {
    signInAnswer = () => refusal(410, error);
    open(`/sign-in#${SECRET}`);

    await heading(title);
    expect(loadApp).not.toHaveBeenCalled();
  });

  it("goes home with no secret", async () => {
    open("/sign-in");

    await waitFor(() => expect(location.pathname).not.toBe("/sign-in"));
    expect(signIns()).toEqual([]);
  });
});

describe("Remote access in Settings", () => {
  const menuItem = () => queryByRole(root, "link", { name: /^Remote access/ });

  it("is in the Account group of a signed-in device", async () => {
    open("/settings/general");

    const item = await findByRole(root, "link", { name: /^Remote access/ });
    expect(item.getAttribute("href")).toBe("/settings/remote-access");
  });

  it("is not there and its page goes to General without the capability", async () => {
    gateway = "plain";
    open("/settings/remote-access");

    await waitFor(() => expect(location.pathname).toBe("/settings/general"));
    await findByRole(root, "link", { name: /^General/ });
    expect(menuItem()).toBeNull();
  });

  it("signs out this device with no confirmation", async () => {
    let finish!: () => void;
    signOutAnswer = () => new Response(null, { status: 204 });
    const respond = globalThis.fetch;
    const held = new Promise<void>((resolve) => { finish = resolve; });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/remote-access/sign-out")) await held;
      return respond(input, init);
    });
    open("/settings/remote-access");

    await heading("Remote access");
    expect(root.textContent).toContain("This device is signed in");
    expect(root.textContent).toContain("After you sign out, you need a new QR code or link from your computer to come back.");
    expect(root.textContent).toContain("To change the host name, sign in or sign out other devices, or link a gateway, use your computer.");
    const button = getByRole(root, "button", { name: "Sign out this device" }) as HTMLButtonElement;
    button.click();
    await waitFor(() => expect(button.disabled).toBe(true));
    finish();

    await heading("This device isn’t signed in");
    expect(requests).toContainEqual({ method: "POST", path: "/api/remote-access/sign-out" });
  });

  it("keeps the page and says so when the sign out fails", async () => {
    signOutAnswer = () => new Response("Bad Gateway", { status: 502 });
    open("/settings/remote-access");

    (await findByRole(root, "button", { name: "Sign out this device" })).click();

    await waitFor(() => expect(root.textContent).toContain("Could not sign out. Try again."));
    expect(location.pathname).toBe("/settings/remote-access");
    expect((getByRole(root, "button", { name: "Sign out this device" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("the Linked gateways page", () => {
  const addresses = ["/settings/linked-gateways", "/remote-gateways"];

  it.each(addresses)("leads a device to the Remote access page (%s)", async (address) => {
    open(address);

    await waitFor(() => expect(location.pathname).toBe("/settings/remote-access"));
  });

  it.each(addresses)("stays on this computer (%s)", async (address) => {
    gateway = "computer";
    open(address);

    await waitFor(() => expect(location.pathname).toBe("/settings/linked-gateways"));
    await heading("Linked gateways");
  });
});
