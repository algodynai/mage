// @vitest-environment jsdom
import { getByRole, queryAllByRole } from "@testing-library/dom";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import type { JSX } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsFrame } from "../SettingsFrame";
import { SettingsPage } from "./SettingsPage";

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function open(path: string, phone: boolean, page: () => JSX.Element) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query === "(max-width: 768px)", addEventListener() {}, removeEventListener() {} }));
  const history = createMemoryHistory();
  history.set({ value: path });
  dispose = render(() => <MemoryRouter history={history}>
    <Route path="/settings" component={SettingsFrame}>
      <Route path="/general" component={page} />
      <Route path="/teams" component={() => <main aria-label="Legacy page"><h1>Your teams</h1></main>} />
    </Route>
  </MemoryRouter>, document.body);
}

const backLinks = () => queryAllByRole(document.body, "link", { name: "Settings" });

it("puts one back link to the Settings list above the title on a phone, even inside the frame", () => {
  open("/settings/general", true, () => <SettingsPage title="General" lead="Your account.">Body</SettingsPage>);
  expect(backLinks()).toHaveLength(1);
  expect(backLinks()[0]?.getAttribute("href")).toBe("/settings");
  const title = getByRole(document.body, "heading", { level: 1, name: "General" });
  expect(backLinks()[0]!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("keeps the frame's back link above a page that has not moved to SettingsPage yet", () => {
  open("/settings/teams", true, () => <SettingsPage title="Never shown">x</SettingsPage>);
  expect(backLinks()).toHaveLength(1);
  expect(getByRole(document.body, "main", { name: "Legacy page" })).toBeTruthy();
});

it("shows the title, lead and actions, and no back link on a desktop", () => {
  open("/settings/general", false, () => <SettingsPage title="General" lead="Your account." actions={<button type="button">Save</button>}>Body</SettingsPage>);
  const page = getByRole(document.body, "main", { name: "General" });
  expect(getByRole(page, "heading", { level: 1, name: "General" })).toBeTruthy();
  expect(page.textContent).toContain("Your account.");
  expect(getByRole(page, "button", { name: "Save" })).toBeTruthy();
  expect(page.textContent).toContain("Body");
  expect(backLinks()).toHaveLength(0);
});
