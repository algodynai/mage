// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findByRole, fireEvent, getByRole, queryByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import App from "./App";
import { resetCapabilitiesForTests } from "./lib/capabilities";

// A full page load, which jsdom cannot do.
const { loadApp } = vi.hoisted(() => ({ loadApp: vi.fn() }));
vi.mock("./lib/load-app", () => ({ loadApp }));

const HOST = "macbook-pro.example.ts.net";
const START = new Date("2026-12-28T15:33:00");
type Status = {
  hostName: string | null; uiPort: number; devices: number; reachable: boolean | null;
  link: { state: "open" | "used" | "expired"; expiresAt: string } | null;
};

let remoteAccess: "computer" | "device" | undefined;
let status: Status;
/** A test can replace the answer of one route. The key is "METHOD /path". */
let answers: Record<string, () => Response | Promise<Response>>;
let requests: string[];
/** Set for a multi-user gateway. */
let multiUser: "user" | "superadmin" | undefined;
/** False: the session of this browser ended. */
let signedIn: boolean;
let sockets: Array<{ onclose?: (event: { code: number }) => void }>;
let links: number;
let root: HTMLDivElement;
let dispose: (() => void) | undefined;

const json = () => Response.json(structuredClone(status));

function defaultAnswer(route: string, body: { hostName?: string } | undefined): Response {
  if (route === "GET /api/remote-access") return json();
  if (route === "PUT /api/remote-access/host") {
    status.hostName = body!.hostName!.replace(/^https:\/\//, "").replace(/\/$/, "");
    return json();
  }
  if (route === "DELETE /api/remote-access/host") {
    Object.assign(status, { hostName: null, devices: 0, link: null });
    return json();
  }
  if (route === "POST /api/remote-access/link") {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    status.link = { state: "open", expiresAt };
    return Response.json({ url: `https://${status.hostName}/sign-in#secret${++links}`, expiresAt });
  }
  if (route === "POST /api/remote-access/sign-out-all") {
    status.devices = 0;
    if (status.link?.state === "open") status.link.state = "expired";
    return Response.json({ devices: 0 });
  }
  return Response.json({});
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(START);
  remoteAccess = "computer";
  status = { hostName: null, uiPort: 3123, devices: 0, reachable: null, link: null };
  answers = {};
  requests = [];
  multiUser = undefined;
  signedIn = true;
  sockets = [];
  loadApp.mockReset();
  links = 0;
  localStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("WebSocket", class {
    static readonly OPEN = 1;
    readonly readyState = 0;
    onclose?: (event: { code: number }) => void;
    constructor() { sockets.push(this); }
    close() {}
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    requests.push(route);
    if (path === "/api/capabilities") {
      if (!signedIn) return Response.json({ version: 2, extensions: {}, agents: [], multiUser: true });
      return Response.json({
        version: 2, extensions: {}, agents: [], multiUser: !!multiUser, ...(remoteAccess ? { remoteAccess } : {}),
        ...(multiUser ? { user: { id: "u1", name: "Bob", role: multiUser }, authMethods: { google: false, emailAndPassword: true } } : {}),
      });
    }
    if (answers[route]) return answers[route]();
    if (path === "/api/auth/get-session") {
      return Response.json({ user: { id: "u1", name: "Bob", approved: true }, session: { id: "s1", userId: "u1" } });
    }
    if (path.startsWith("/api/remote-access")) return defaultAnswer(route, init?.body ? JSON.parse(String(init.body)) : undefined);
    if (path === "/api/agents") return Response.json([]);
    if (path === "/api/agents/sessions" || path === "/api/chat-projects") return Response.json({ items: [] });
    return Response.json({});
  }));
  root = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
  resetCapabilitiesForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open() {
  history.replaceState({}, "", "/settings/remote-access");
  dispose = render(() => <App />, root);
  // The page loads lazily, on real time.
  await vi.waitFor(() => expect(root.querySelector("main h1")).toBeTruthy(), { timeout: 5000 });
  await vi.advanceTimersByTimeAsync(0);
}

const tick = (ms = 3000) => vi.advanceTimersByTimeAsync(ms);
const button = (name: string | RegExp) => getByRole<HTMLButtonElement>(root, "button", { name });
const noButton = (name: string) => expect(queryByRole(root, "button", { name })).toBeNull();
const qr = () => queryByRole(root, "img", { name: "QR code with the sign-in link" });
const text = () => root.textContent!.replace(/\s+/g, " ");
const click = async (name: string) => { fireEvent.click(button(name)); await tick(0); };
const showQr = async () => { await click("Show QR code"); };

describe("the page on the computer", () => {
  it("shows the command with the UI port, and Show QR code is off with no host name", async () => {
    await open();
    expect(await findByRole(root, "heading", { level: 1, name: "Remote access" })).toBeTruthy();
    expect(text()).toContain("tailscale serve --bg http://127.0.0.1:3123");
    expect(text()).toContain("Point it to http://127.0.0.1:3123.");
    expect(button("Show QR code").disabled).toBe(true);
    expect(button("Save").disabled).toBe(true);
    expect(text()).not.toContain("signed in.");
    expect(getByRole(root, "link", { name: /Remote access/ })).toBeTruthy();
  });

  it("has no page and no menu item without the capability", async () => {
    remoteAccess = undefined;
    await open();
    expect(location.pathname).toBe("/settings/general");
    expect(queryByRole(root, "link", { name: /Remote access/ })).toBeNull();
  });

  it("saves a pasted host name and removes it", async () => {
    await open();
    const field = getByRole<HTMLInputElement>(root, "textbox", { name: "Host name" });
    fireEvent.input(field, { target: { value: `https://${HOST}/` } });
    fireEvent.submit(field.closest("form")!);
    await tick(0);
    expect(text()).toContain(HOST);
    expect(text()).toContain("No device signed in");
    noButton("Sign out all devices");
    expect(button("Show QR code").classList.contains("ui-button--primary")).toBe(true);
    await click("Remove the host name");
    expect(getByRole(root, "textbox", { name: "Host name" })).toBeTruthy();
  });

  it("shows the error of a bad host name", async () => {
    answers["PUT /api/remote-access/host"] = () => Response.json({ error: "invalid_host_name" }, { status: 400 });
    await open();
    fireEvent.input(getByRole(root, "textbox", { name: "Host name" }), { target: { value: "a b" } });
    await click("Save");
    expect(text()).toContain("Enter a host name, such as macbook-pro.example.ts.net. No port and no path.");
  });

  it("shows No answer yet only after a failed check, and clears it", async () => {
    status.hostName = HOST;
    await open();
    expect(text()).not.toContain("No answer yet");
    status.reachable = false;
    await tick();
    expect(text()).toContain("No answer yet");
    expect(text()).toContain("Run the command in step 1, and check that Tailscale is on.");
    expect(button("Show QR code").disabled).toBe(false);
    status.reachable = true;
    await tick();
    expect(text()).not.toContain("No answer yet");
  });
});

describe("the link of the page", () => {
  beforeEach(() => { status.hostName = HOST; });

  it("closes when a device signs in, and counts the devices", async () => {
    await open();
    await showQr();
    expect(qr()).toBeTruthy();
    expect(text()).toContain(`https://${HOST}/sign-in#secret1`);
    expect(text()).toMatch(/Works once, until 3:43 PM\./);
    status.devices = 1;
    status.link!.state = "used";
    await tick();
    expect(qr()).toBeNull();
    expect(text()).not.toContain("secret1");
    expect(text()).toContain("A device just signed in.");
    expect(text()).toContain("1 device signed in");
    expect(button("Show QR code").classList.contains("ui-button--secondary")).toBe(true);
    status.devices = 2;
    await tick();
    expect(text()).toContain("2 devices signed in");
  });

  it("shows the expired tile after the end time, and a new link on request", async () => {
    await open();
    await showQr();
    answers["GET /api/remote-access"] = () => new Response(null, { status: 502 });
    await tick(10 * 60_000);
    expect(qr()).toBeNull();
    expect(text()).not.toContain("secret1");
    expect(text()).toMatch(/This QR code expired at 3:43 PM ?No device used it\./);
    await click("New QR code");
    expect(text()).toContain("secret2");
  });

  it("closes with no message when another window replaces the link", async () => {
    await open();
    await showQr();
    status.link = { state: "open", expiresAt: new Date(Date.now() + 11 * 60_000).toISOString() };
    await tick();
    expect(qr()).toBeNull();
    expect(text()).not.toMatch(/expired|just signed in/);
    expect(button("Show QR code").disabled).toBe(false);
  });

  it("stays open when a read that started before it answers late", async () => {
    await open();
    let answer!: (response: Response) => void;
    const before = json();
    answers["GET /api/remote-access"] = () => new Promise<Response>((resolve) => { answer = resolve; });
    await tick();
    delete answers["GET /api/remote-access"];
    await showQr();
    answer(before);
    await tick(0);
    expect(qr()).toBeTruthy();
  });

  it("closes on Sign out all devices", async () => {
    status.devices = 1;
    await open();
    await showQr();
    await click("Sign out all devices");
    expect(qr()).toBeNull();
    expect(text()).toContain("No device signed in");
    noButton("Sign out all devices");
  });
});

describe("a late answer", () => {
  beforeEach(() => { status.hostName = HOST; });

  it("says that a device signed in, when that read comes after the end time", async () => {
    await open();
    await showQr();
    answers["GET /api/remote-access"] = () => new Response(null, { status: 502 });
    await tick(10 * 60_000);
    delete answers["GET /api/remote-access"];
    status.devices = 1;
    status.link!.state = "used";
    await tick();
    expect(text()).toContain("A device just signed in.");
    expect(text()).not.toContain("No device used it.");
  });

  it("keeps the host name and Sign out all devices off while a link is made", async () => {
    status.devices = 1;
    answers["POST /api/remote-access/link"] = () => new Promise<Response>(() => {});
    await open();
    await showQr();
    expect(button("Remove the host name").disabled).toBe(true);
    expect(button("Sign out all devices").disabled).toBe(true);
  });

  it("keeps Retry off while its read runs", async () => {
    answers["GET /api/remote-access"] = () => new Response(null, { status: 502 });
    await open();
    answers["GET /api/remote-access"] = () => new Promise<Response>(() => {});
    await click("Retry");
    expect(button(/Retrying/).disabled).toBe(true);
    // A later read on the timer fails first. The read of the click still runs.
    answers["GET /api/remote-access"] = () => new Response(null, { status: 502 });
    await tick();
    expect(button(/Retrying/).disabled).toBe(true);
  });
});

describe("a failed request", () => {
  beforeEach(() => { status.hostName = HOST; status.devices = 1; });

  it.each([
    ["POST /api/remote-access/link", "Show QR code", "Could not make a QR code. Try again."],
    ["DELETE /api/remote-access/host", "Remove the host name", "Could not remove the host name. Try again."],
    ["POST /api/remote-access/sign-out-all", "Sign out all devices", "Could not sign out the devices. Try again."],
  ])("shows an error and keeps the state (%s)", async (route, name, message) => {
    answers[route] = () => new Response(null, { status: 500 });
    await open();
    await click(name);
    expect(text()).toContain(message);
    expect(text()).toContain("1 device signed in");
    expect(button(name).disabled).toBe(false);
  });

  it("offers a retry when the first read fails, and keeps the state when a later one fails", async () => {
    answers["GET /api/remote-access"] = () => new Response(null, { status: 502 });
    await open();
    expect(text()).toContain("Couldn’t load Remote access.");
    delete answers["GET /api/remote-access"];
    await click("Retry");
    expect(text()).toContain(HOST);
    answers["GET /api/remote-access"] = () => new Response(null, { status: 502 });
    await tick();
    expect(text()).toContain(HOST);
  });
});

describe("the page on a multi-user gateway", () => {
  /** The answer for a normal user names no host. */
  const userStatus = () => Response.json({ devices: status.devices, link: status.link });
  const primary = () => button("Show QR code").classList.contains("ui-button--primary");
  const adminStatus = (hostNameFrom: "saved" | "config" | null) => () => Response.json({ ...status, hostNameFrom });

  describe("for a normal user", () => {
    beforeEach(() => {
      multiUser = "user";
      status.devices = 1;
      status.hostName = HOST;
      answers["GET /api/remote-access"] = userStatus;
    });

    it("shows one button and the count of devices, and no command or host name", async () => {
      await open();
      expect(text()).toContain("Use Mage on another device, signed in as you.");
      expect(getByRole(root, "heading", { name: "Sign in another device" })).toBeTruthy();
      expect(text()).toContain("Scan a QR code, or open a link, on the device. It signs in as you, and can then do everything you can do here.");
      expect(primary()).toBe(true);
      expect(button("Show QR code").disabled).toBe(false);
      expect(text()).toContain("1 device signed in");
      expect(text()).toContain("Lost a device? Sign out all devices. This browser stays signed in.");
      expect(text()).not.toMatch(/tailscale|host name/i);
      expect(text()).not.toContain(HOST);
    });

    it("keeps the QR code open over later reads, and says when a device signs in", async () => {
      await open();
      await showQr();
      await tick();
      expect(qr()).toBeTruthy();
      status.devices = 2;
      status.link!.state = "used";
      await tick();
      expect(qr()).toBeNull();
      expect(text()).toContain("A device just signed in.");
      expect(text()).toContain("2 devices signed in");
      expect(primary()).toBe(true);
    });

    it("signs out all devices", async () => {
      await open();
      await click("Sign out all devices");
      expect(text()).toContain("No device signed in");
      noButton("Sign out all devices");
    });

    it("has the menu item below Linked devices", async () => {
      await open();
      const items = [...root.querySelectorAll(".settings-sidebar a")].map((item) => item.textContent);
      expect(items.indexOf("Remote access")).toBe(items.indexOf("Linked devices") + 1);
    });
  });

  describe("for the superadmin", () => {
    beforeEach(() => { multiUser = "superadmin"; });

    it("shows the three steps with the texts of this mode", async () => {
      answers["GET /api/remote-access"] = adminStatus(null);
      await open();
      expect(text()).toContain("Use Mage on another device, signed in as you.");
      expect(getByRole(root, "heading", { name: "Make this server reachable" })).toBeTruthy();
      expect(text()).toContain("You need Tailscale on this server and on the other device. Run this in Terminal. It prints the host name for step 2.");
      expect(text()).toContain("Other devices open Mage at this name.");
      expect(text()).not.toContain("localhost");
      expect(text()).toContain("It signs in as you, and can then do everything you can do here.");
      expect(text()).not.toContain("linked gateways");
      expect(button("Show QR code").disabled).toBe(true);
    });

    it("changes a host name of the config, and Remove goes back to it", async () => {
      let saved = false;
      const answer = () => Response.json({ ...status, hostName: saved ? HOST : "mage.example.ts.net", hostNameFrom: saved ? "saved" : "config" });
      answers["GET /api/remote-access"] = answer;
      answers["PUT /api/remote-access/host"] = () => { saved = true; return answer(); };
      answers["DELETE /api/remote-access/host"] = () => { saved = false; return answer(); };
      await open();
      expect(text()).toContain("mage.example.ts.net");
      noButton("Remove the host name");
      await click("Change the host name");
      const field = getByRole<HTMLInputElement>(root, "textbox", { name: "Host name" });
      expect(field.value).toBe("mage.example.ts.net");
      await tick();
      expect(getByRole(root, "textbox", { name: "Host name" })).toBeTruthy();
      fireEvent.input(field, { target: { value: HOST } });
      await click("Save");
      expect(text()).toContain(HOST);
      noButton("Change the host name");
      await click("Remove the host name");
      expect(text()).toContain("mage.example.ts.net");
      expect(button("Change the host name")).toBeTruthy();
    });
  });
});

describe("a device of a multi-user gateway", () => {
  beforeEach(() => {
    multiUser = "user";
    remoteAccess = "device";
  });

  it("signs out with the account sign-out and goes to the login page", async () => {
    await open();
    expect(text()).toContain("This device is signed in");
    await click("Sign out this device");
    await vi.waitFor(() => expect(loadApp).toHaveBeenCalledWith("login"));
    expect(requests).toContain("POST /api/auth/sign-out");
    expect(requests).not.toContain("POST /api/remote-access/sign-out");
  });

  it("goes to the login page when its session ends elsewhere", async () => {
    await open();
    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(0));
    signedIn = false;
    sockets.at(-1)!.onclose!({ code: 1008 });
    await vi.waitFor(() => expect(loadApp).toHaveBeenCalledWith("login"));
  });
});
