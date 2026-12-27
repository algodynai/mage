// @vitest-environment jsdom
import { MemoryRouter, Route } from "@solidjs/router";
import { fireEvent, getByLabelText, getByRole, getByText, queryByRole, waitFor, within } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadCapabilities, resetCapabilitiesForTests, setCapabilitiesForTests } from "../lib/capabilities";

const auth = vi.hoisted(() => ({
  social: vi.fn(),
  signInEmail: vi.fn(),
  signUpEmail: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("../auth/client", () => ({
  useSession: () => () => ({ data: null, refetch: auth.refetch }),
  signIn: { social: auth.social, email: auth.signInEmail },
  signUp: { email: auth.signUpEmail },
}));

import LoginPage from "./Login";

let root: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  Object.values(auth).forEach((mock) => mock.mockReset());
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-mage-desktop");
});

function mount() {
  dispose = render(
    () => (
      <MemoryRouter>
        <Route path="/" component={LoginPage} />
      </MemoryRouter>
    ),
    root,
  );
  return within(root);
}

function fill(label: string, value: string) {
  const input = getByLabelText(root, label);
  fireEvent.input(input, { target: { value } });
  return input;
}

it("uses the current platform name for sign-in text and the logo's accessible name", async () => {
  const snapshot = { version: 2, extensions: {}, agents: [], multiUser: true };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...snapshot, branding: { name: "  Acme  ", logo: "/api/branding/logo" } }))
    .mockResolvedValueOnce(Response.json(snapshot));
  vi.stubGlobal("fetch", fetch);
  await loadCapabilities();

  mount();
  expect(getByText(root, "Acme", { normalizer: (text) => text })).toBeTruthy();
  expect(getByRole(root, "img", { name: "Acme" }).getAttribute("alt")).toBe("Acme");

  await loadCapabilities();
  expect(getByText(root, "Mage")).toBeTruthy();
});

it.each([
  ["Mage's mark without branding", undefined, "/api/branding/default/mark.png", "28"],
  ["Mage's mark with only a custom name", { name: "Acme" }, "/api/branding/default/mark.png", "28"],
  ["the configured icon", { icon: "/api/branding/icon" }, "/api/branding/apple-touch-icon", "36"],
  ["the configured logo before the icon", { logo: "/api/branding/logo", icon: "/api/branding/icon" }, "/api/branding/logo", "36"],
])("shows %s", (_label, branding, src, size) => {
  setCapabilitiesForTests({ multiUser: true, branding });
  mount();
  const image = root.querySelector(".ui-access__brand img")!;
  expect(image.getAttribute("src")).toBe(src);
  expect(image.getAttribute("width")).toBe(size);
  expect(image.classList.contains("ui-access__mark--custom")).toBe(size === "36");
});

it("titles the page by mode, shows one Google button on a Google-only gateway, and labels password fields", () => {
  setCapabilitiesForTests({ multiUser: true, authMethods: { google: true, emailAndPassword: false } });
  mount();
  expect(getByRole(root, "heading", { name: "Sign in" })).toBeTruthy();
  expect(getByRole(root, "button", { name: "Continue with Google" })).toBeTruthy();
  expect(queryByRole(root, "textbox")).toBeNull();
  expect(root.textContent).not.toContain("Use your Google account to continue.");
  dispose?.();
  dispose = undefined;
  root.replaceChildren();

  setCapabilitiesForTests({ multiUser: true, authMethods: { google: false, emailAndPassword: true } });
  mount();
  expect(getByRole(root, "heading", { name: "Sign in" })).toBeTruthy();
  expect(getByLabelText(root, "Email")).toBeTruthy();
  expect(getByLabelText(root, "Password")).toBeTruthy();
  expect(queryByRole(root, "textbox", { name: "Name" })).toBeNull();
  fireEvent.click(getByRole(root, "button", { name: "Create one" }));
  expect(getByRole(root, "heading", { name: "Create your account" })).toBeTruthy();
  expect(getByLabelText(root, "Name")).toBeTruthy();
  expect(getByRole(root, "button", { name: "Create account" })).toBeTruthy();
  expect(getByRole(root, "button", { name: "Sign in" })).toBeTruthy();
});

it("marks both credential fields when the server rejects an email and password pair", async () => {
  setCapabilitiesForTests({ multiUser: true, authMethods: { google: false, emailAndPassword: true } });
  auth.signInEmail.mockResolvedValue({ error: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" } });
  mount();
  const email = fill("Email", "thinh@example.test");
  const password = fill("Password", "wrong-password");
  fireEvent.click(getByRole(root, "button", { name: "Sign in" }));
  const alert = await waitFor(() => getByRole(root, "alert"));
  expect(alert.textContent).toContain("That email and password don’t match.");
  expect(email.getAttribute("aria-invalid")).toBe("true");
  expect(password.getAttribute("aria-invalid")).toBe("true");
});

it("shows another sign-in error as it arrives, without marking the fields", async () => {
  setCapabilitiesForTests({ multiUser: true, authMethods: { google: false, emailAndPassword: true } });
  auth.signInEmail.mockResolvedValue({ error: { code: "SERVICE_UNAVAILABLE", message: "Sign-in is paused for maintenance." } });
  mount();
  fill("Email", "thinh@example.test");
  fill("Password", "correct-password");
  fireEvent.click(getByRole(root, "button", { name: "Sign in" }));
  const alert = await waitFor(() => getByRole(root, "alert"));
  expect(alert.textContent).toContain("Sign-in is paused for maintenance.");
  expect(getByLabelText(root, "Email").getAttribute("aria-invalid")).toBeNull();
  expect(getByLabelText(root, "Password").getAttribute("aria-invalid")).toBeNull();
});

it("renames the Google button only while Google sign-in runs, and disables both buttons for either submit", async () => {
  setCapabilitiesForTests({ multiUser: true, authMethods: { google: true, emailAndPassword: true } });
  let finishGoogle: () => void = () => {};
  auth.social.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishGoogle = resolve;
      }),
  );
  mount();
  const google = getByRole(root, "button", { name: "Continue with Google" }) as HTMLButtonElement;
  google.click();
  expect(await waitFor(() => getByRole(root, "button", { name: "Redirecting to Google…" }))).toBeTruthy();
  expect(google.disabled).toBe(true);
  expect((getByRole(root, "button", { name: "Sign in" }) as HTMLButtonElement).disabled).toBe(true);
  finishGoogle();
  await waitFor(() => expect(google.textContent).toContain("Continue with Google"));
  expect(google.disabled).toBe(false);

  let finishPassword: () => void = () => {};
  auth.signInEmail.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishPassword = resolve;
      }),
  );
  fill("Email", "thinh@example.test");
  fill("Password", "correct-password");
  fireEvent.click(getByRole(root, "button", { name: "Sign in" }));
  await waitFor(() => expect(google.disabled).toBe(true));
  expect(google.textContent).toContain("Continue with Google");
  expect(google.textContent).not.toContain("Redirecting");
  finishPassword();
  await waitFor(() => expect(google.disabled).toBe(false));
});

// ALG-1167: the sign-in page seam, from the Testing Decisions of ALG-1167 (approved by Pom on the issue).
const authUrl = "https://accounts.google.test/o/oauth2/auth?state=one";

it("opens Google in a window of the Mac app, stays usable and reads the session again on focus", async () => {
  document.documentElement.setAttribute("data-mage-desktop", "");
  setCapabilitiesForTests({ multiUser: true, authMethods: { google: true, emailAndPassword: true } });
  auth.social.mockResolvedValue({ data: { url: authUrl, redirect: false } });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  mount();
  const google = getByRole(root, "button", { name: "Continue with Google" }) as HTMLButtonElement;
  google.click();
  await waitFor(() => expect(open).toHaveBeenCalledWith(authUrl, "mage-oauth-sign-in", expect.any(String)));
  expect(auth.social).toHaveBeenCalledWith(expect.objectContaining({ provider: "google", disableRedirect: true }));
  await waitFor(() => expect(google.disabled).toBe(false));
  expect(auth.refetch).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("focus"));
  expect(auth.refetch).toHaveBeenCalledTimes(1);

  // A closed or failed window leaves the page ready for another try.
  google.click();
  await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
});

it("keeps the full-page redirect to Google in a browser", async () => {
  setCapabilitiesForTests({ multiUser: true, authMethods: { google: true, emailAndPassword: true } });
  auth.social.mockResolvedValue({ data: { url: authUrl, redirect: true } });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  mount();
  fireEvent.click(getByRole(root, "button", { name: "Continue with Google" }));
  await waitFor(() => expect(auth.social).toHaveBeenCalledWith({ provider: "google", callbackURL: `${window.location.origin}/` }));
  window.dispatchEvent(new Event("focus"));
  expect(open).not.toHaveBeenCalled();
  expect(auth.refetch).not.toHaveBeenCalled();
});
