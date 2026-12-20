// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { EmptyState } from "./EmptyState";
import { Notice, WarningBox } from "./Notice";
import { Skeleton } from "./Skeleton";
import { StatusWord } from "./StatusWord";

let dispose: (() => void) | undefined;
afterEach(() => { dispose?.(); document.body.replaceChildren(); });
const mount = (view: () => unknown) => { dispose = render(view as () => never, document.body); return document.body; };

it("announces a notice as an alert and retries from its button", () => {
  const retry = vi.fn();
  const body = mount(() => <Notice onAction={retry}>Couldn’t load your account settings.</Notice>);
  const alert = getByRole(body, "alert");
  expect(alert.textContent).toContain("Couldn’t load your account settings.");
  fireEvent.click(getByRole(alert, "button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

it("names a notice's own action, and shows no button without one", () => {
  const body = mount(() => <>
    <Notice actionLabel="Reconnect" onAction={() => {}}>Signed out.</Notice>
    <Notice>Nothing to do.</Notice>
  </>);
  expect(getByRole(body, "button", { name: "Reconnect" })).toBeTruthy();
  expect(body.querySelectorAll("button")).toHaveLength(1);
});

it("shows a warning box as a note, apart from alerts", () => {
  const body = mount(() => <WarningBox>A system skill with the same name takes precedence.</WarningBox>);
  expect(getByRole(body, "note").textContent).toContain("takes precedence");
  expect(queryByRole(body, "alert")).toBeNull();
});

it("shows an empty state's title and line, and runs its action", () => {
  const open = vi.fn();
  const body = mount(() => <EmptyState icon="plug" title="No MCP servers yet" action={{ label: "Add server", icon: "plus", onClick: open }}>
    Add a server by its URL.
  </EmptyState>);
  expect(getByRole(body, "heading", { name: "No MCP servers yet" })).toBeTruthy();
  expect(body.textContent).toContain("Add a server by its URL.");
  fireEvent.click(getByRole(body, "button", { name: "Add server" }));
  expect(open).toHaveBeenCalledTimes(1);
});

it("shows an empty state with no button when it has no action", () => {
  const body = mount(() => <EmptyState title="No linked devices">Link this gateway from your computer.</EmptyState>);
  expect(queryByRole(body, "button")).toBeNull();
});

it("announces a skeleton as a loading status", () => {
  const body = mount(() => <Skeleton rows={4} />);
  expect(getByRole(body, "status", { name: "Loading" })).toBeTruthy();
});

it.each(["ok", "bad", "warn", "mute"] as const)("says the state in words for the %s tone, with the icon hidden from screen readers", (tone) => {
  const body = mount(() => <StatusWord tone={tone} icon="circle-check">Signed in</StatusWord>);
  expect(body.textContent).toBe("Signed in");
  expect(body.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
});
