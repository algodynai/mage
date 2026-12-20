// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Suspense, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { fireEvent, within } from "@testing-library/dom";

import type { LinkRow } from "../api/relay-link";
import { GatewayLinkInline } from "../components/GatewayLinkFlow";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { RemoteGateways } from "./RemoteGateways";

/** The local gateway is a scripted fake at the fetch edge. Each request is recorded with its URL, headers and body. */
type Sent = { url: string; headers: Headers; body: Record<string, unknown> | undefined };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, error: string, message: string) => json(status, { error, message });

let sent: Sent[];
let rows: LinkRow[];
/** The answers of the status route, in order. The last one repeats. */
let statuses: Array<Response>;
let startAnswer: Response;
let cancelAnswer: Response;
let disconnectAnswers: Response[];
let metadataAnswer: (() => Response) | undefined;
/** While set, the metadata route answers only after this promise settles. */
let metadataHold: Promise<void> | undefined;
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  sent.push({ url, headers: new Headers(init?.headers), body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined });
  if (url === "/api/relay/link/metadata") {
    const signal = init?.signal;
    const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    await Promise.race([metadataHold, aborted]);
    return metadataAnswer ? metadataAnswer() : json(200, { gateways: rows });
  }
  if (url === "/api/relay/link/start") return startAnswer.clone();
  if (url.startsWith("/api/relay/link/status/")) return (statuses.length > 1 ? statuses.shift()! : statuses[0]).clone();
  if (url === "/api/relay/link/cancel") return cancelAnswer.clone();
  if (url === "/api/relay/link/disconnect") return (disconnectAnswers.length > 1 ? disconnectAnswers.shift()! : disconnectAnswers[0]).clone();
  throw new Error(`unexpected request ${url}`);
});
const requestsTo = (prefix: string) => sent.filter((request) => request.url.startsWith(prefix));
let openedPages: string[];

const YEAR = new Date().getFullYear();
const REMOTE = "https://remote.example.test";
const browserRow = (overrides: Partial<LinkRow> = {}): LinkRow => ({
  name: "work",
  remote: REMOTE,
  kind: "browser",
  account: "alice@example.test",
  deviceLabel: "Work laptop",
  linkId: "link-1",
  expiresAt: `${YEAR + 1}-02-20T12:00:00.000Z`,
  keyState: "active",
  connection: "connected",
  ...overrides,
});
const manualRow: LinkRow = { name: "manual", remote: "https://manual.example.test", kind: "token", account: null, deviceLabel: null, linkId: null, expiresAt: null, keyState: "unknown", connection: "offline" };
const pendingStart = { attemptId: "a".repeat(43), controlToken: "c".repeat(43), expiresAt: "2026-01-01T00:05:00.000Z", consentUrl: `${REMOTE}/gateway-link?request=req-1` };
const pending = { status: "pending", name: "work", remote: REMOTE };

let root: HTMLDivElement;
let dispose: (() => void) | undefined;

function mount() {
  const history = createMemoryHistory();
  history.set({ value: "/settings/linked-gateways", replace: true });
  dispose = render(
    () => (
      <MemoryRouter history={history} root={(props: { children?: JSX.Element }) => <Suspense>{props.children}</Suspense>}>
        <Route path="/settings/linked-gateways" component={RemoteGateways} />
      </MemoryRouter>
    ),
    root,
  );
  return within(root);
}

const row = (screen: ReturnType<typeof mount>, name: string) => within(screen.getByRole("listitem", { name }));
const dialog = (screen: ReturnType<typeof mount>) => within(screen.getByRole("dialog", { name: "Link a gateway" }));
const openDialog = (screen: ReturnType<typeof mount>) => {
  const buttons = screen.getAllByRole("button", { name: "Link gateway" });
  fireEvent.click(buttons[0]!);
  return dialog(screen);
};
const fillAndSubmit = (screen: ReturnType<typeof mount>, remote: string, name?: string) => {
  const d = dialog(screen);
  fireEvent.input(d.getByRole("textbox", { name: "Gateway address" }), { target: { value: remote } });
  if (name !== undefined) fireEvent.input(d.getByRole("textbox", { name: /Name/ }), { target: { value: name } });
  fireEvent.click(d.getByRole("button", { name: "Continue in browser" }));
};
const openRowMenu = (screen: ReturnType<typeof mount>, name: string) => {
  fireEvent.click(screen.getByRole("button", { name: `More actions for ${name}` }));
  return within(screen.getByRole("menu", { name: `More actions for ${name}` }));
};
const chooseMenuItem = (screen: ReturnType<typeof mount>, rowName: string, itemName: string) => {
  const menu = openRowMenu(screen, rowName);
  fireEvent.click(menu.getByRole("menuitem", { name: itemName }));
};
const disconnectRow = (screen: ReturnType<typeof mount>, name: string) => chooseMenuItem(screen, name, "Disconnect");

const flush = () => vi.advanceTimersByTimeAsync(1600);
const startLink = async (screen: ReturnType<typeof mount>, remote = REMOTE, name?: string) => {
  openDialog(screen);
  fillAndSubmit(screen, remote, name);
  await vi.advanceTimersByTimeAsync(1);
};

it("shows the link form without the account page heading in desktop setup", () => {
  dispose = render(() => <GatewayLinkInline onLinked={async () => {}} />, root);
  const screen = within(root);
  expect(screen.getByText("Mage opens the gateway’s sign-in page in your browser. Approve this computer there, and its agents show up here.")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Gateway address" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: /Name/ })).toBeTruthy();
  expect(screen.getByText("How it shows in the sidebar. Defaults to the address’s host name.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Continue in browser" })).toBeTruthy();
  expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
});

it("resumes a saved setup attempt without a host until the first status reply, and no reopen link", async () => {
  sessionStorage.setItem("mage:desktop-setup-link", JSON.stringify({ attemptId: pendingStart.attemptId, controlToken: pendingStart.controlToken, expiresAt: pendingStart.expiresAt }));
  statuses = [json(200, { status: "pending", name: "work", remote: "https://resumed.example.test" })];
  dispose = render(() => <GatewayLinkInline onLinked={async () => {}} />, root);
  const screen = within(root);
  expect(screen.getByText("Waiting for your approval")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Open the sign-in page again" })).toBeNull();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(1500);
  expect(screen.getByText("Waiting for your approval on resumed.example.test")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Open the sign-in page again" })).toBeNull();
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  sessionStorage.clear();
  sent = [];
  rows = [];
  statuses = [json(200, pending)];
  startAnswer = json(201, pendingStart);
  cancelAnswer = json(200, { status: "cancelled", name: "work", remote: REMOTE });
  disconnectAnswers = [json(200, { name: "work", revoked: "remote" })];
  metadataAnswer = undefined;
  metadataHold = undefined;
  openedPages = [];
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  vi.spyOn(window, "open").mockImplementation((url) => {
    openedPages.push(String(url));
    return null;
  });
  setCapabilitiesForTests({ relayLink: { available: true } });
  root = document.createElement("div");
  document.body.append(root);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
  sessionStorage.clear();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("RemoteGateways", () => {
  it("shows the page header, the empty state and no saved links heading", async () => {
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    const pageEl = screen.getByRole("main", { name: "Linked gateways" });
    const page = within(pageEl);
    expect(page.getByRole("heading", { level: 1, name: "Linked gateways" })).toBeTruthy();
    expect(pageEl.textContent).toContain("Use the agents of another Mage gateway here. You sign in on that gateway, and this computer keeps a key for it.");
    expect(page.getAllByRole("button", { name: "Link gateway" })).toHaveLength(2);
    expect(page.getByRole("heading", { name: "No linked gateway" })).toBeTruthy();
    expect(page.getByText(/Link your team’s gateway to chat with its agents from this computer/)).toBeTruthy();
    expect(pageEl.textContent).toContain("https://mage.example.com");
    expect(page.queryByRole("heading", { name: "Saved links" })).toBeNull();
  });

  it("opens the link dialog from the header button and from the empty state with an empty form", async () => {
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    const header = screen.getAllByRole("button", { name: "Link gateway" })[0]!;
    fireEvent.click(header);
    let d = dialog(screen);
    expect(d.getByText("Mage opens the gateway’s sign-in page in your browser. Approve this computer there, and its agents show up here.")).toBeTruthy();
    expect(d.getByRole("button", { name: "Close" })).toBeTruthy();
    expect((d.getByRole("textbox", { name: "Gateway address" }) as HTMLInputElement).placeholder).toBe("https://mage.example.com");
    expect(d.getByText("· optional")).toBeTruthy();
    expect(d.getByText("How it shows in the sidebar. Defaults to the address’s host name.")).toBeTruthy();
    expect(d.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(d.getByRole("button", { name: "Continue in browser" })).toBeTruthy();
    fireEvent.click(d.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    const empty = screen.getAllByRole("button", { name: "Link gateway" })[1]!;
    fireEvent.click(empty);
    d = dialog(screen);
    expect((d.getByRole("textbox", { name: "Gateway address" }) as HTMLInputElement).value).toBe("");
    expect((d.getByRole("textbox", { name: /Name/ }) as HTMLInputElement).value).toBe("");
  });

  it("closes the form dialog without a request on Cancel, Close and Escape", async () => {
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    let d = openDialog(screen);
    fireEvent.input(d.getByRole("textbox", { name: "Gateway address" }), { target: { value: REMOTE } });
    fireEvent.click(d.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    d = openDialog(screen);
    expect((d.getByRole("textbox", { name: "Gateway address" }) as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requestsTo("/api/relay/link/start")).toEqual([]);
    expect(requestsTo("/api/relay/link/cancel")).toEqual([]);
  });

  it("disables Continue in browser while the address is empty", async () => {
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    const d = openDialog(screen);
    expect((d.getByRole("button", { name: "Continue in browser" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(d.getByRole("textbox", { name: "Gateway address" }), { target: { value: "   " } });
    expect((d.getByRole("button", { name: "Continue in browser" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(d.getByRole("textbox", { name: "Gateway address" }), { target: { value: REMOTE } });
    expect((d.getByRole("button", { name: "Continue in browser" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("hides the link actions and says why when this gateway cannot receive the callback", async () => {
    setCapabilitiesForTests({ relayLink: { available: false } });
    rows = [browserRow()];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByRole("button", { name: "Link gateway" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("127.0.0.1");
    const work = row(screen, "work");
    expect(work.getByText("work")).toBeTruthy();
    expect(work.queryByRole("button", { name: "Link again" })).toBeNull();
    const menu = openRowMenu(screen, "work");
    expect(menu.getByRole("menuitem", { name: "Open work" })).toBeTruthy();
    expect(menu.getByRole("menuitem", { name: "Its linked devices page" })).toBeTruthy();
    expect(menu.getByRole("menuitem", { name: "Disconnect" })).toBeTruthy();
    expect(menu.queryByRole("menuitem", { name: "Link again" })).toBeNull();
  });

  it("lists each link with its connection, description, key meta and missing fields", async () => {
    rows = [browserRow(), manualRow, browserRow({ name: "old", keyState: "expired", connection: "unauthorized", expiresAt: `${YEAR}-12-12T12:00:00.000Z`, deviceLabel: "Old Mac" })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    const work = row(screen, "work");
    expect(work.getByText("work")).toBeTruthy();
    expect(work.getByText("Connected")).toBeTruthy();
    expect(screen.getByRole("listitem", { name: "work" }).textContent).toContain("remote.example.test · Signed in as alice@example.test");
    expect(screen.getByRole("listitem", { name: "work" }).textContent).toContain(`Key active · Expires Feb 20, ${YEAR + 1} · This computer is “Work laptop”`);
    expect(work.queryByRole("button", { name: "Link again" })).toBeNull();

    const manual = row(screen, "manual");
    expect(manual.getByText("Offline")).toBeTruthy();
    expect(screen.getByRole("listitem", { name: "manual" }).textContent).toContain("manual.example.test");
    expect(screen.getByRole("listitem", { name: "manual" }).textContent).not.toContain("Signed in as");
    expect(screen.getByRole("listitem", { name: "manual" }).textContent).toContain("Key state unknown (linked with a copied token)");
    expect(manual.queryByRole("button", { name: "Link again" })).toBeNull();

    const old = row(screen, "old");
    expect(old.getByText("Not authorized")).toBeTruthy();
    expect(screen.getByRole("listitem", { name: "old" }).textContent).toContain("Key expired Dec 12. Its agents are unavailable here until you link again.");
    expect(screen.getByRole("listitem", { name: "old" }).textContent).not.toContain("This computer is");
    expect(old.getByRole("button", { name: "Link again" })).toBeTruthy();
  });

  it.each([
    ["connected", "Connected"],
    ["connecting", "Connecting…"],
    ["unauthorized", "Not authorized"],
    ["replaced", "Replaced"],
    ["offline", "Offline"],
  ] as const)("shows the connection state %s as %s", async (connection, label) => {
    rows = [browserRow({ name: connection, connection })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(row(screen, connection).getByText(label)).toBeTruthy();
  });

  it("renders the key state on the meta line for every state", async () => {
    rows = [
      browserRow({ name: "active", expiresAt: `${YEAR + 1}-02-20T12:00:00.000Z`, deviceLabel: "Thinhs-MacBook-Pro" }),
      browserRow({ name: "expired", keyState: "expired", expiresAt: `${YEAR}-12-12T12:00:00.000Z`, deviceLabel: "Laptop" }),
      browserRow({ name: "expired-null", keyState: "expired", expiresAt: null }),
      browserRow({ name: "rejected", keyState: "rejected" }),
      browserRow({ name: "open", kind: "open", keyState: "none", deviceLabel: "Mac" }),
      browserRow({ name: "copied", kind: "token", keyState: "unknown", deviceLabel: "Old Mac" }),
      manualRow,
    ];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByRole("listitem", { name: "active" }).textContent).toContain(`Key active · Expires Feb 20, ${YEAR + 1} · This computer is “Thinhs-MacBook-Pro”`);
    expect(screen.getByRole("listitem", { name: "expired" }).textContent).toContain("Key expired Dec 12. Its agents are unavailable here until you link again.");
    expect(screen.getByRole("listitem", { name: "expired" }).textContent).not.toContain("This computer is");
    expect(screen.getByRole("listitem", { name: "expired-null" }).textContent).toContain("Key expired. Its agents are unavailable here until you link again.");
    expect(screen.getByRole("listitem", { name: "rejected" }).textContent).toContain("The gateway refused the key. Its agents are unavailable here until you link again.");
    expect(screen.getByRole("listitem", { name: "open" }).textContent).toContain("No key (open gateway) · This computer is “Mac”");
    expect(screen.getByRole("listitem", { name: "copied" }).textContent).toContain("Key state unknown (linked with a copied token) · This computer is “Old Mac”");
    expect(screen.getByRole("listitem", { name: "manual" }).textContent).toContain("Key state unknown (linked with a copied token)");
  });

  it("puts Link again on an expired or rejected browser row, and in the menu for the other browser rows only", async () => {
    rows = [
      browserRow({ name: "active", keyState: "active" }),
      browserRow({ name: "expired", keyState: "expired" }),
      browserRow({ name: "rejected", keyState: "rejected" }),
      browserRow({ name: "open", kind: "open", keyState: "none" }),
      manualRow,
    ];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);

    expect(row(screen, "active").queryByRole("button", { name: "Link again" })).toBeNull();
    const activeMenu = openRowMenu(screen, "active");
    expect(activeMenu.getByRole("menuitem", { name: "Link again" })).toBeTruthy();
    expect(activeMenu.getByRole("menuitem", { name: "Its linked devices page" })).toBeTruthy();

    for (const name of ["expired", "rejected"]) {
      expect(row(screen, name).getByRole("button", { name: "Link again" })).toBeTruthy();
      const menu = openRowMenu(screen, name);
      expect(menu.queryByRole("menuitem", { name: "Link again" })).toBeNull();
      expect(menu.getByRole("menuitem", { name: "Its linked devices page" })).toBeTruthy();
    }

    for (const name of ["open", "manual"]) {
      expect(row(screen, name).queryByRole("button", { name: "Link again" })).toBeNull();
      const menu = openRowMenu(screen, name);
      expect(menu.queryByRole("menuitem", { name: "Link again" })).toBeNull();
      expect(menu.queryByRole("menuitem", { name: "Its linked devices page" })).toBeNull();
      expect(menu.getByRole("menuitem", { name: "Disconnect" })).toBeTruthy();
    }
  });

  it("opens the gateway and its linked devices page from the row menu", async () => {
    rows = [browserRow({ remote: "https://remote.example.test:8443/some/path" }), manualRow];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    chooseMenuItem(screen, "work", "Open work");
    chooseMenuItem(screen, "work", "Its linked devices page");
    chooseMenuItem(screen, "manual", "Open manual");
    expect(openedPages).toEqual([
      "https://remote.example.test:8443/some/path",
      "https://remote.example.test:8443/account/gateway-links",
      "https://manual.example.test",
    ]);
  });

  it("starts a link, opens the sign-in page, and shows the result after approval", async () => {
    statuses = [json(200, pending), json(200, { status: "linked", name: "work", remote: REMOTE })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen, ` ${REMOTE} `, "work");
    expect(requestsTo("/api/relay/link/start").map((request) => request.body)).toEqual([{ remote: REMOTE, name: "work" }]);
    expect(openedPages).toEqual([pendingStart.consentUrl]);
    const d = dialog(screen);
    expect(d.getByText("Waiting for your approval on remote.example.test")).toBeTruthy();
    expect(d.getByText("Sign in on the page that opened in your browser and approve this computer.")).toBeTruthy();
    expect(d.getByRole("link", { name: "Open the sign-in page again" }).getAttribute("href")).toBe(pendingStart.consentUrl);
    expect(d.getByRole("button", { name: "Cancel" })).toBeTruthy();
    rows = [browserRow()];
    await flush();
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Linked work.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(row(screen, "work").getByText("Connected")).toBeTruthy();
    // The page sends the control token to the status route and nothing else secret.
    const polls = requestsTo("/api/relay/link/status/");
    expect(polls.length).toBeGreaterThan(1);
    for (const poll of polls) {
      expect(poll.url).toBe(`/api/relay/link/status/${pendingStart.attemptId}`);
      expect(poll.headers.get("x-link-control")).toBe(pendingStart.controlToken);
    }
  });

  it("cancels a pending link from the dialog", async () => {
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    fireEvent.click(dialog(screen).getByRole("button", { name: "Cancel" }));
    await vi.advanceTimersByTimeAsync(1);
    const [cancel] = requestsTo("/api/relay/link/cancel");
    expect(cancel!.body).toEqual({ attemptId: pendingStart.attemptId });
    expect(cancel!.headers.get("x-link-control")).toBe(pendingStart.controlToken);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("The link was cancelled.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("cancels a pending link on Escape in the waiting state", async () => {
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    fireEvent.keyDown(window, { key: "Escape" });
    await vi.advanceTimersByTimeAsync(1);
    expect(requestsTo("/api/relay/link/cancel")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("The link was cancelled.")).toBeTruthy();
  });

  it("closes the dialog and shows an unknown cancel failure on the page", async () => {
    cancelAnswer = apiError(404, "unknown_attempt", "This link request no longer exists.");
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    fireEvent.click(dialog(screen).getByRole("button", { name: "Cancel" }));
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("no longer exists");
  });

  it("keeps the waiting dialog with the error and Resume status checks when a cancel fails", async () => {
    cancelAnswer = apiError(503, "failed", "Try to cancel again.");
    statuses = [json(200, pending), json(200, { status: "linked", name: "work", remote: REMOTE })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    fireEvent.click(dialog(screen).getByRole("button", { name: "Cancel" }));
    await vi.advanceTimersByTimeAsync(1);
    const d = dialog(screen);
    expect(d.getByRole("alert").textContent).toContain("Try to cancel again.");
    expect(d.getByText("Waiting for your approval on remote.example.test")).toBeTruthy();
    rows = [browserRow()];
    fireEvent.click(d.getByRole("button", { name: "Resume status checks" }));
    await flush();
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Linked work.")).toBeTruthy();
  });

  it("shows a polling error in the waiting dialog and resumes status checks", async () => {
    statuses = [apiError(503, "failed", "Try to read the status again."), json(200, { status: "linked", name: "work", remote: REMOTE })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    await flush();
    const d = dialog(screen);
    expect(d.getByRole("alert").textContent).toContain("Try to read the status again.");
    expect(d.getByRole("button", { name: "Resume status checks" })).toBeTruthy();
    rows = [browserRow()];
    fireEvent.click(d.getByRole("button", { name: "Resume status checks" }));
    await flush();
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Linked work.")).toBeTruthy();
  });

  it("shows a refusal on the remote", async () => {
    statuses = [json(200, { status: "denied", name: "work", remote: REMOTE })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("The link was refused on the remote gateway.")).toBeTruthy();
  });

  it("tells the user to revoke at the owner page after an unconfirmed key", async () => {
    statuses = [json(200, {
      status: "uncertain", name: "work", remote: REMOTE,
      message: `The remote gateway may have made a key. Revoke it at ${REMOTE}/account/gateway-links, then link again.`,
      ownerPageUrl: `${REMOTE}/account/gateway-links`,
    })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Revoke it");
    expect(screen.getByRole("link", { name: /linked devices page/ }).getAttribute("href")).toBe(`${REMOTE}/account/gateway-links`);
  });

  it("shows the recovery step of a link that failed on a lock that a dead process left", async () => {
    const message = "Cannot lock remote-gateways.json. Process 4242 died and left the lock file /home/user/.mage/remote-gateways.json.lock. Delete that file, then try again. The key of this link was revoked. When the lock is clear, start a new link.";
    statuses = [json(200, { status: "failed", name: "work", remote: REMOTE, message })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("shows the recovery note inside the waiting dialog when a fresh start finds an unconfirmed key", async () => {
    startAnswer = json(201, { ...pendingStart, recoveryNote: "Revoke the old key first." });
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    const d = dialog(screen);
    expect(d.getByText("Revoke the old key first.")).toBeTruthy();
  });

  it("links a single-user remote at once with no sign-in page and closes the dialog", async () => {
    startAnswer = json(200, { status: "linked", name: "open" });
    rows = [browserRow({ name: "open", kind: "open", keyState: "none", connection: "offline" })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen);
    expect(openedPages).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/Linked open\. This gateway needs no sign-in\./)).toBeTruthy();
  });

  it("shows the gateway message inside the dialog when the start fails", async () => {
    startAnswer = apiError(400, "invalid_remote", "The remote gateway must use https://.");
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    await startLink(screen, "http://x.test");
    const d = dialog(screen);
    expect(d.getByRole("alert").textContent).toContain("must use https://");
    expect(d.getByRole("textbox", { name: "Gateway address" })).toBeTruthy();
  });

  it("links a saved gateway again from the menu and opens the waiting dialog without a form step", async () => {
    rows = [browserRow()];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    chooseMenuItem(screen, "work", "Link again");
    await vi.advanceTimersByTimeAsync(1);
    expect(requestsTo("/api/relay/link/start").map((request) => request.body)).toEqual([{ remote: REMOTE, name: "work" }]);
    const d = dialog(screen);
    expect(d.getByText("Waiting for your approval on remote.example.test")).toBeTruthy();
    expect(d.queryByRole("textbox", { name: "Gateway address" })).toBeNull();
    expect(d.getByRole("link", { name: "Open the sign-in page again" })).toBeTruthy();
  });

  it("links an expired row again from the row button in the waiting dialog", async () => {
    rows = [browserRow({ keyState: "expired" })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    fireEvent.click(row(screen, "work").getByRole("button", { name: "Link again" }));
    await vi.advanceTimersByTimeAsync(1);
    expect(requestsTo("/api/relay/link/start").map((request) => request.body)).toEqual([{ remote: REMOTE, name: "work" }]);
    expect(dialog(screen).getByText("Waiting for your approval on remote.example.test")).toBeTruthy();
    expect(dialog(screen).queryByRole("textbox")).toBeNull();
  });

  it("disables Link again on the row and in the menu while a link attempt is pending", async () => {
    rows = [browserRow({ name: "active", keyState: "active" }), browserRow({ name: "expired", keyState: "expired" })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    fireEvent.click(row(screen, "expired").getByRole("button", { name: "Link again" }));
    await vi.advanceTimersByTimeAsync(1);
    expect((row(screen, "expired").getByRole("button", { name: "Link again" }) as HTMLButtonElement).disabled).toBe(true);
    const menu = openRowMenu(screen, "active");
    expect(menu.getByRole("menuitem", { name: "Link again" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("disconnects a link from the row menu, and offers a local-only removal with a warning when the remote does not confirm", async () => {
    rows = [browserRow()];
    disconnectAnswers = [apiError(502, "revoke_failed", "The remote gateway did not confirm the revoke. The link stays."), json(200, { name: "work", revoked: "skipped" })];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByRole("button", { name: /from this computer only/ })).toBeNull();
    disconnectRow(screen, "work");
    await vi.advanceTimersByTimeAsync(1);
    expect(requestsTo("/api/relay/link/disconnect").map((request) => request.body)).toEqual([{ name: "work", localOnly: false }]);
    expect(screen.getByRole("alert").textContent).toContain("did not confirm the revoke");
    expect(screen.getByText("The remote key remains valid until revocation or expiry.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove work from this computer only" }));
    await vi.advanceTimersByTimeAsync(1);
    expect(requestsTo("/api/relay/link/disconnect").map((request) => request.body)).toEqual([
      { name: "work", localOnly: false },
      { name: "work", localOnly: true },
    ]);
    expect(screen.getByText(/Removed work from this computer/)).toBeTruthy();
  });

  it("reads again after a second disconnect completes during the first refresh", async () => {
    let completeManual = () => {};
    let releaseSnapshot = () => {};
    let reads = 0;
    rows = [browserRow(), manualRow];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/relay/link/disconnect") {
        const { name } = JSON.parse(String(init?.body)) as { name: string };
        if (name === "manual") await new Promise<void>((resolve) => { completeManual = resolve; });
        rows = rows.filter((row) => row.name !== name);
        return json(200, { name, revoked: "skipped" });
      }
      if (String(input) === "/api/relay/link/metadata") {
        const snapshot = json(200, { gateways: rows });
        if (++reads === 2) await new Promise<void>((resolve) => { releaseSnapshot = resolve; });
        return snapshot;
      }
      return fetchMock(input, init);
    }));

    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    disconnectRow(screen, "manual");
    disconnectRow(screen, "work");
    await vi.advanceTimersByTimeAsync(1);
    expect(reads).toBe(2);
    completeManual();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByText("Disconnected manual.")).toBeTruthy();
    expect(reads).toBe(2);
    releaseSnapshot();
    await vi.advanceTimersByTimeAsync(1);

    expect(screen.queryByRole("listitem", { name: "manual" })).toBeNull();
    expect(screen.getByRole("heading", { name: "No linked gateway" })).toBeTruthy();
    expect(reads).toBe(3);
  });

  it("reads the saved links again after a reload, with no attempt in memory", async () => {
    rows = [browserRow()];
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(row(screen, "work").getByText("work")).toBeTruthy();
    expect(requestsTo("/api/relay/link/status/")).toEqual([]);
  });

  it("explains a gateway with linked gateways turned off", async () => {
    metadataAnswer = () => apiError(403, "relay_unavailable", "Linked gateways are off for this gateway.");
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByText("Linked gateways are off for this gateway.")).toBeTruthy();
  });

  it("reads the saved links again from Retry when the load fails", async () => {
    metadataAnswer = () => apiError(500, "failed", "The read failed.");
    const screen = mount();
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.getByRole("alert").textContent).toContain("The read failed.");
    metadataAnswer = undefined;
    rows = [browserRow()];
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await vi.advanceTimersByTimeAsync(1);
    expect(row(screen, "work").getByText("work")).toBeTruthy();
  });

  describe("after a link", () => {
    const metadataReads = () => requestsTo("/api/relay/link/metadata").length;
    const linkAtOnce = async (screen: ReturnType<typeof mount>) => {
      await startLink(screen);
    };

    it("shows offline while watched as Connecting…, and offline after the cycle as Offline", async () => {
      startAnswer = json(200, { status: "linked", name: "work" });
      rows = [];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      rows = [browserRow({ connection: "offline" })];
      await linkAtOnce(screen);
      expect(row(screen, "work").getByText("Connecting…")).toBeTruthy();
      expect(screen.queryByText("Offline")).toBeNull();
      rows = [browserRow({ connection: "connecting" })];
      await vi.advanceTimersByTimeAsync(2000);
      expect(row(screen, "work").getByText("Connecting…")).toBeTruthy();
      rows = [browserRow({ connection: "connected" })];
      await vi.advanceTimersByTimeAsync(2000);
      expect(row(screen, "work").getByText("Connected")).toBeTruthy();
      expect(row(screen, "work").queryByText("Connecting…")).toBeNull();
      const reads = metadataReads();
      await vi.advanceTimersByTimeAsync(20000);
      expect(metadataReads()).toBe(reads);
    });

    it("stops on replaced and on unauthorized", async () => {
      for (const connection of ["replaced", "unauthorized"] as const) {
        startAnswer = json(200, { status: "linked", name: "work" });
        rows = [browserRow({ connection: "offline" })];
        const screen = mount();
        await vi.advanceTimersByTimeAsync(1);
        await linkAtOnce(screen);
        rows = [browserRow({ connection })];
        await vi.advanceTimersByTimeAsync(2000);
        const reads = metadataReads();
        await vi.advanceTimersByTimeAsync(20000);
        expect(metadataReads()).toBe(reads);
        dispose?.();
        dispose = undefined;
        sent = [];
      }
    });

    it("gives up after 30 reads while the row stays offline, and a new link starts a new cycle", async () => {
      startAnswer = json(200, { status: "linked", name: "work" });
      rows = [browserRow({ connection: "offline" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      await linkAtOnce(screen);
      const before = metadataReads();
      await vi.advanceTimersByTimeAsync(2000 * 40);
      expect(metadataReads() - before).toBe(30);
      await vi.advanceTimersByTimeAsync(20000);
      expect(metadataReads() - before).toBe(30);
      await linkAtOnce(screen);
      const restarted = metadataReads();
      await vi.advanceTimersByTimeAsync(2000 * 3);
      expect(metadataReads()).toBeGreaterThan(restarted + 1);
    });

    it("starts a cycle on page load when a row is connecting", async () => {
      rows = [browserRow({ connection: "connecting" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      expect(row(screen, "work").getByText("Connecting…")).toBeTruthy();
      rows = [browserRow({ connection: "connected" })];
      await vi.advanceTimersByTimeAsync(2000);
      expect(row(screen, "work").getByText("Connected")).toBeTruthy();
    });

    it("reads offline as Offline again when the cycle gives up", async () => {
      startAnswer = json(200, { status: "linked", name: "work" });
      rows = [browserRow({ connection: "offline" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      await linkAtOnce(screen);
      expect(row(screen, "work").getByText("Connecting…")).toBeTruthy();
      await vi.advanceTimersByTimeAsync(2000 * 40);
      expect(row(screen, "work").getByText("Offline")).toBeTruthy();
    });

    it("starts no cycle on page load when no row is connecting", async () => {
      rows = [browserRow({ connection: "offline" })];
      mount();
      await vi.advanceTimersByTimeAsync(1);
      const reads = metadataReads();
      await vi.advanceTimersByTimeAsync(10000);
      expect(metadataReads()).toBe(reads);
    });

    it("stops reading when the page closes", async () => {
      rows = [browserRow({ connection: "connecting" })];
      mount();
      await vi.advanceTimersByTimeAsync(1);
      dispose?.();
      dispose = undefined;
      const reads = metadataReads();
      await vi.advanceTimersByTimeAsync(10000);
      expect(metadataReads()).toBe(reads);
    });

    /** Holds the next metadata reads until the returned function runs. */
    const holdReads = () => {
      let release = () => {};
      metadataHold = new Promise<void>((resolve) => { release = resolve; });
      return () => { metadataHold = undefined; release(); };
    };
    /** Links through the sign-in path: the status route answers `linked` on the first poll. */
    const linkAfterApproval = async (screen: ReturnType<typeof mount>) => {
      startAnswer = json(201, pendingStart);
      statuses = [json(200, { status: "linked", name: "work", remote: REMOTE })];
      openDialog(screen);
      fillAndSubmit(screen, REMOTE);
      await vi.advanceTimersByTimeAsync(1600);
    };

    it("reads no more after the page closes during the read that follows an immediate link", async () => {
      startAnswer = json(200, { status: "linked", name: "work" });
      rows = [browserRow({ connection: "offline" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      const release = holdReads();
      await linkAtOnce(screen);
      dispose?.();
      dispose = undefined;
      release();
      await vi.advanceTimersByTimeAsync(1);
      const reads = metadataReads();
      await vi.advanceTimersByTimeAsync(10000);
      expect(metadataReads()).toBe(reads);
    });

    it("reads no more after the page closes during the read that follows an approved link", async () => {
      rows = [browserRow({ connection: "offline" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      const release = holdReads();
      await linkAfterApproval(screen);
      dispose?.();
      dispose = undefined;
      release();
      await vi.advanceTimersByTimeAsync(1);
      const reads = metadataReads();
      await vi.advanceTimersByTimeAsync(10000);
      expect(metadataReads()).toBe(reads);
    });

    it("still reads again when the first read after an immediate link fails", async () => {
      startAnswer = json(200, { status: "linked", name: "work" });
      rows = [browserRow({ connection: "offline" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      metadataAnswer = () => { metadataAnswer = undefined; return apiError(500, "failed", "The read failed."); };
      await linkAtOnce(screen);
      rows = [browserRow({ connection: "connected" })];
      await vi.advanceTimersByTimeAsync(2000);
      expect(row(screen, "work").getByText("Connected")).toBeTruthy();
    });

    it("still reads again when the first read after an approved link fails", async () => {
      rows = [browserRow({ connection: "offline" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      metadataAnswer = () => { metadataAnswer = undefined; return apiError(500, "failed", "The read failed."); };
      await linkAfterApproval(screen);
      rows = [browserRow({ connection: "connected" })];
      await vi.advanceTimersByTimeAsync(2000);
      expect(row(screen, "work").getByText("Connected")).toBeTruthy();
    });

    it("starts no second read when a link finishes while a timer read is pending", async () => {
      rows = [browserRow({ connection: "connecting" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      const release = holdReads();
      await vi.advanceTimersByTimeAsync(2000);
      const reads = metadataReads();
      startAnswer = json(200, { status: "linked", name: "work" });
      await linkAtOnce(screen);
      expect(metadataReads()).toBe(reads);
      rows = [browserRow({ connection: "connected" })];
      release();
      await vi.advanceTimersByTimeAsync(2000);
      expect(row(screen, "work").getByText("Connected")).toBeTruthy();
    });

    it("ends a metadata read that never answers, keeps one read in flight, and recovers on the next read", async () => {
      startAnswer = json(200, { status: "linked", name: "work" });
      rows = [browserRow({ connection: "offline" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      holdReads();
      const before = metadataReads();
      await linkAtOnce(screen);
      await vi.advanceTimersByTimeAsync(9000);
      expect(metadataReads() - before).toBe(1);
      await vi.advanceTimersByTimeAsync(2000);
      metadataHold = undefined;
      rows = [browserRow({ connection: "connected" })];
      await vi.advanceTimersByTimeAsync(2500);
      expect(row(screen, "work").getByText("Connected")).toBeTruthy();
      expect(screen.queryByRole("status", { name: "Loading linked gateways" })).toBeNull();
    });

    it("starts no second read when a link finishes while the first page read is pending", async () => {
      startAnswer = json(200, { status: "linked", name: "work" });
      rows = [browserRow({ connection: "offline" })];
      holdReads();
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      expect(metadataReads()).toBe(1);
      await linkAtOnce(screen);
      await vi.advanceTimersByTimeAsync(1000);
      expect(metadataReads()).toBe(1);
    });

    it("stops reading when the user disconnects", async () => {
      rows = [browserRow({ connection: "connecting" })];
      const screen = mount();
      await vi.advanceTimersByTimeAsync(1);
      disconnectRow(screen, "work");
      rows = [];
      await vi.advanceTimersByTimeAsync(1);
      const reads = metadataReads();
      await vi.advanceTimersByTimeAsync(10000);
      expect(metadataReads()).toBe(reads);
    });
  });
});
