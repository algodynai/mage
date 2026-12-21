// @vitest-environment jsdom
import { MemoryRouter, Route } from "@solidjs/router";
import { within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";

const session = vi.hoisted(() => ({ current: { data: null as unknown, isPending: false } }));
const signOut = vi.hoisted(() => vi.fn());

vi.mock("./client", () => ({
  useSession: () => () => session.current,
  signOut,
}));
vi.mock("./approval", () => ({ usePendingApprovalRefresh: () => () => false }));

import AuthGuard from "./AuthGuard";

let root: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  setCapabilitiesForTests({ multiUser: true });
  session.current = {
    data: { user: { id: "user-1", email: "audrey@example.test", approved: false } },
    isPending: false,
  };
  signOut.mockReset().mockResolvedValue(undefined);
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

function mount() {
  dispose = render(
    () => (
      <MemoryRouter>
        <Route path="/" component={() => <AuthGuard><div>Protected page</div></AuthGuard>} />
      </MemoryRouter>
    ),
    root,
  );
  return within(root);
}

it("shows which account is waiting for approval", async () => {
  const screen = mount();
  expect(await screen.findByRole("heading", { name: "Waiting for approval" })).toBeTruthy();
  expect(screen.getByText("audrey@example.test")).toBeTruthy();
  expect(screen.getByText(/needs to approve/)).toBeTruthy();
  expect(screen.queryByText("Protected page")).toBeNull();
});

it("signs out and goes to the login page", async () => {
  let finish: () => void = () => {};
  signOut.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const assign = vi.fn();
  vi.stubGlobal("location", {
    href: "http://localhost/",
    pathname: "/",
    search: "",
    hash: "",
    assign,
  });
  const screen = mount();
  (await screen.findByRole("button", { name: "Sign out" })).click();
  expect(await screen.findByRole("button", { name: "Signing out…" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "Signing out…" }) as HTMLButtonElement).disabled).toBe(true);
  expect(assign).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/login"));
  expect(signOut).toHaveBeenCalledTimes(1);
});
