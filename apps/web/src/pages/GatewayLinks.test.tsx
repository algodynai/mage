// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Suspense, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import type { GatewayLinkSummary } from "@mage/shared";

import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";
import { GatewayLinks } from "./GatewayLinks";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
let sent: { url: string; method: string; body: unknown }[];
let linksAnswer: (() => Response | Promise<Response>) | undefined;
let revokeAnswer: (() => Promise<Response>) | undefined;

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  const method = init?.method ?? "GET";
  sent.push({ url, method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
  if (url === "/api/auth/gateway-link/links") return linksAnswer ? linksAnswer() : json(200, { links: [] });
  if (url === "/api/auth/gateway-link/revoke") return revokeAnswer ? revokeAnswer() : json(200, {});
  throw new Error(`unexpected request ${method} ${url}`);
});

const link = (overrides: Partial<GatewayLinkSummary>): GatewayLinkSummary => ({
  id: "link-1",
  deviceLabel: "Work laptop",
  status: "active",
  createdAt: `${new Date().getFullYear()}-11-02T12:00:00.000Z`,
  expiresAt: `${new Date().getFullYear() + 1}-02-20T12:00:00.000Z`,
  revokedAt: null,
  ...overrides,
});

let root: HTMLDivElement;
let dispose: (() => void) | undefined;

function mount() {
  const history = createMemoryHistory();
  history.set({ value: "/settings/linked-devices", replace: true });
  dispose = render(
    () => (
      <MemoryRouter history={history} root={(props: { children?: JSX.Element }) => <Suspense>{props.children}</Suspense>}>
        <Route path="/settings/linked-devices" component={GatewayLinks} />
      </MemoryRouter>
    ),
    root,
  );
  return within(root);
}

beforeEach(() => {
  sent = [];
  linksAnswer = undefined;
  revokeAnswer = undefined;
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  setCapabilitiesForTests({ multiUser: true });
  root = document.createElement("div");
  document.body.append(root);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

describe("GatewayLinks owner list", () => {
  it("lists each device with its state, revoked date and a revoke control only when it can still work", async () => {
    const year = new Date().getFullYear();
    linksAnswer = () => json(200, { links: [
      link({}),
      link({ id: "link-2", deviceLabel: "Old desktop", status: "revoked", revokedAt: `${year}-08-30T12:00:00.000Z` }),
      link({ id: "link-3", deviceLabel: "Spare", status: "expired", expiresAt: `${year}-09-03T12:00:00.000Z` }),
      link({ id: "link-4", deviceLabel: "Stuck", status: "blocked" }),
      link({ id: "link-5", deviceLabel: "New one", status: "issuing" }),
    ] });
    const screen = mount();
    const page = await screen.findByRole("main", { name: "Linked devices" });
    expect(within(page).getByRole("heading", { name: "Linked devices" })).toBeTruthy();
    expect(page.textContent).toContain("Revoke one to stop its key at once.");
    expect(await within(page).findByText("Work laptop")).toBeTruthy();
    expect(page.textContent).toContain(`Active · Linked Nov 2 · Expires Feb 20, ${year + 1}`);
    expect(page.textContent).toContain("Blocked: link again to use it · Linked Nov 2");
    expect(page.textContent).toContain("Expired · Linked Nov 2");
    expect(page.textContent).toContain(`Revoked Aug 30 · Linked Nov 2`);
    expect(page.textContent).toContain("Being issued · Linked Nov 2");
    expect(within(page).getByRole("button", { name: "Revoke Work laptop" })).toBeTruthy();
    expect(within(page).getByRole("button", { name: "Revoke Stuck" })).toBeTruthy();
    expect(within(page).getByRole("button", { name: "Revoke New one" })).toBeTruthy();
    expect(within(page).queryByRole("button", { name: "Revoke Old desktop" })).toBeNull();
    expect(within(page).queryByRole("button", { name: "Revoke Spare" })).toBeNull();
  });

  it("asks before revoking: Cancel makes no request, and Confirm revokes and reads the list again", async () => {
    const year = new Date().getFullYear();
    linksAnswer = () => json(200, { links: [link({})] });
    const pending = Promise.withResolvers<Response>();
    revokeAnswer = () => pending.promise;
    const screen = mount();
    (await screen.findByRole("button", { name: "Revoke Work laptop" })).click();
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke Work laptop?" });
    expect(dialog.textContent).toContain("Its key stops working now. Agents of this gateway become unavailable on that computer until you link it again from there.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent.filter((request) => request.url.endsWith("/revoke"))).toEqual([]);

    (await screen.findByRole("button", { name: "Revoke Work laptop" })).click();
    const again = await screen.findByRole("alertdialog", { name: "Revoke Work laptop?" });
    fireEvent.click(within(again).getByRole("button", { name: "Revoke" }));
    expect(await within(again).findByRole("button", { name: "Revoking…" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Revoke Work laptop" }) as HTMLButtonElement).disabled).toBe(true);
    expect(sent.filter((request) => request.url.endsWith("/revoke")).map((request) => request.body)).toEqual([{ linkId: "link-1" }]);

    linksAnswer = () => json(200, { links: [link({ status: "revoked", revokedAt: `${year}-08-30T12:00:00.000Z` })] });
    pending.resolve(json(200, link({ status: "revoked" })));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(screen.getByText(/Revoked Aug 30/)).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Revoke Work laptop" })).toBeNull();
    expect(sent.filter((request) => request.url === "/api/auth/gateway-link/links")).toHaveLength(2);
  });

  it("shows the reason in the dialog when a revoke fails and keeps the list", async () => {
    linksAnswer = () => json(200, { links: [link({})] });
    revokeAnswer = async () => json(403, { error: "origin_not_allowed" });
    const screen = mount();
    (await screen.findByRole("button", { name: "Revoke Work laptop" })).click();
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke Work laptop?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("cannot approve link requests");
    expect(screen.getByRole("alertdialog", { name: "Revoke Work laptop?" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Revoke Work laptop" })).toBeTruthy();
  });

  it("says when no device is linked", async () => {
    linksAnswer = () => json(200, { links: [] });
    const screen = mount();
    expect(await screen.findByRole("heading", { name: "No linked devices" })).toBeTruthy();
    expect(screen.getByText("In the Mage app on your computer, open Settings › Linked gateways and link this gateway. It shows up here.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a failed read and reads again from Retry", async () => {
    linksAnswer = () => json(503, { error: "unavailable" });
    const screen = mount();
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn’t load your linked devices.");
    linksAnswer = () => json(200, { links: [link({})] });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Work laptop")).toBeTruthy();
    expect(sent.filter((request) => request.url === "/api/auth/gateway-link/links")).toHaveLength(2);
  });

  it("makes no request on a gateway with no multi-user sign-in", async () => {
    setCapabilitiesForTests({ multiUser: false });
    const screen = mount();
    expect((await screen.findByRole("alert")).textContent).toContain("multi-user");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
