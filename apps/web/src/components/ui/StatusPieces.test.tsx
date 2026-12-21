// @vitest-environment jsdom
import { fireEvent, getByRole, queryByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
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
  expect(getByRole(alert, "button", { name: "Retry" }).querySelector("svg")?.getAttribute("class")).toContain("lucide-rotate-cw");
  fireEvent.click(getByRole(alert, "button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

it("allows an action with no icon and can disable it while a read runs", () => {
  const retry = vi.fn();
  const body = mount(() => <Notice actionLabel="Read again" actionIcon={false} actionDisabled onAction={retry}>Couldn’t read the flags.</Notice>);
  const button = getByRole<HTMLButtonElement>(body, "button", { name: "Read again" });
  expect(button.disabled).toBe(true);
  expect(button.querySelector("svg")).toBeNull();
  fireEvent.click(button);
  expect(retry).not.toHaveBeenCalled();
});

it("names a notice's own action, and shows no button without one", () => {
  const body = mount(() => <>
    <Notice actionLabel="Reconnect" onAction={() => {}}>Signed out.</Notice>
    <Notice>Nothing to do.</Notice>
  </>);
  expect(getByRole(body, "button", { name: "Reconnect" })).toBeTruthy();
  expect(body.querySelectorAll("button")).toHaveLength(1);
});

it("announces a warning or neutral notice as a status with its own icon, and leaves the default as a danger alert", () => {
  const body = mount(() => <>
    <Notice tone="warning" role="status" icon="info">The gateway restarted.</Notice>
    <Notice tone="neutral" role="status" icon="square">Stopped.</Notice>
    <Notice>Plain failure.</Notice>
  </>);
  const notices = Array.from(body.querySelectorAll<HTMLElement>(".ui-notice"));
  expect(notices.map((notice) => [notice.getAttribute("role"), notice.dataset.tone, notice.textContent])).toEqual([
    ["status", "warning", "The gateway restarted."],
    ["status", "neutral", "Stopped."],
    ["alert", undefined, "Plain failure."],
  ]);
  expect(notices[0]!.querySelector("svg")!.getAttribute("class")).toContain("lucide-info");
  expect(notices[2]!.querySelector("svg")!.getAttribute("class")).toContain("lucide-triangle-alert");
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

it("shows a page empty state with an h1 title and several actions, including a link", () => {
  history.replaceState({}, "", "/missing");
  const retry = vi.fn();
  dispose = render(() => <Router><Route path="*" component={() => (
    <EmptyState variant="page" icon="map-pin-off" title="Page not found" actions={[
      { label: "Try again", icon: "rotate-cw", onClick: retry },
      { label: "Go to Chats", href: "/" },
    ]}>Nothing lives here.</EmptyState>
  )} /></Router>, document.body);
  expect(getByRole(document.body, "heading", { name: "Page not found", level: 1 })).toBeTruthy();
  fireEvent.click(getByRole(document.body, "button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(getByRole(document.body, "link", { name: "Go to Chats" }).getAttribute("href")).toBe("/");
});

it("shows only the title when the body and action are omitted", () => {
  const body = mount(() => <EmptyState title="No linked devices" />);
  expect(body.textContent).toBe("No linked devices");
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


it("offers a named action without an icon setting, and defaults the fallback action to Retry", () => {
  const dismiss = vi.fn();
  const retry = vi.fn();
  const body = mount(() => <>
    <Notice actionLabel="Dismiss" actionIcon={false} onAction={dismiss}>Couldn’t change Marc B.’s role.</Notice>
    <Notice onAction={retry}>Couldn’t load the users.</Notice>
  </>);
  const dismissButton = getByRole(body, "button", { name: "Dismiss" });
  const retryButton = getByRole(body, "button", { name: "Retry" });
  expect(dismissButton.querySelector("svg")).toBeNull();
  expect(retryButton.querySelector("svg")?.getAttribute("class")).toContain("lucide-rotate-cw");
  fireEvent.click(dismissButton);
  fireEvent.click(retryButton);
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledTimes(1);
});
