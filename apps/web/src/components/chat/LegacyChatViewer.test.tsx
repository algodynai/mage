// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Suspense } from "solid-js";
import { Route, Router } from "@solidjs/router";
import { ToolbarOnlyShell } from "../ChatView.test-shell";

window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;

const fetchDurableChat = vi.fn();
const fetchLegacyChat = vi.fn();
const continueLegacyChat = vi.fn();
vi.mock("../../api/legacy-sessions", () => ({ fetchDurableChat, fetchLegacyChat, continueLegacyChat }));

const { LegacyChatViewer } = await import("./LegacyChatViewer");

const pilot = { id: "pilot", name: "Pif", role: "Bookkeeper", description: "Keeps the books" };
const messages = [
  { role: "user", content: [{ type: "text", text: "Check the seedlings." }], timestamp: 1 },
  { role: "assistant", content: [{ type: "text", text: "The seedlings are ready." }], timestamp: 2 },
];
let container: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  history.replaceState({}, "", "/chat/pilot");
  container = document.createElement("div");
  document.body.appendChild(container);
});
afterEach(() => {
  dispose?.();
  container.remove();
  vi.resetAllMocks();
});

function mount(props: { durable?: boolean; agent?: typeof pilot } = {}) {
  dispose = render(() => (
    <Router root={(page) => <ToolbarOnlyShell>{page.children}</ToolbarOnlyShell>}>
      <Route path="*" component={() => <Suspense fallback={<p>Route fallback</p>}><LegacyChatViewer agent={props.agent ?? pilot} sessionId="old" durable={props.durable} /></Suspense>} />
    </Router>
  ), container);
}
const buttons = () => Array.from(container.querySelectorAll("button"));
const button = (name: string) => buttons().find((candidate) => candidate.textContent === name);
const label = () => container.querySelector(".ro-chat-label span")?.textContent;

it("shows an older chat read-only with its title, the explaining bar and Continue", async () => {
  fetchLegacyChat.mockResolvedValue({ agentId: "pilot", sessionId: "old", title: "Old plan", archived: false, messages });
  mount();
  await vi.waitFor(() => expect(container.textContent).toContain("The seedlings are ready."));
  expect(label()).toBe("Older chat · read-only");
  expect(container.querySelector("h1")?.textContent).toBe("Old plan");
  expect(container.textContent).toContain("Older chats are read-only. Continue copies it into a new thread so you can reply.");
  expect(button("Continue")).toBeDefined();
  expect(container.querySelector("textarea, [contenteditable]")).toBeNull();
  expect(container.textContent).not.toMatch(/Durable/);
});

it("shows the agent in the top bar with a back link", async () => {
  fetchLegacyChat.mockResolvedValue({ agentId: "pilot", sessionId: "old", title: "Old plan", archived: false, messages });
  mount();
  await vi.waitFor(() => expect(container.textContent).toContain("The seedlings are ready."));
  const toolbar = container.querySelector(".chat-toolbar")!;
  expect(toolbar.querySelector(".agent-name")?.textContent).toBe("Pif");
  expect(toolbar.querySelector(".agent-description-inline")?.textContent).toBe("Bookkeeper");
  const back = toolbar.querySelector("a")!;
  expect(back.getAttribute("aria-label")).toBe("Go back");
  expect(back.getAttribute("href")).toBe("/agents");
});

it("falls back to the description when the agent has no role, and shows no heading without a title", async () => {
  fetchLegacyChat.mockResolvedValue({ agentId: "pilot", sessionId: "old", title: "", archived: false, messages });
  mount({ agent: { ...pilot, role: "  " } });
  await vi.waitFor(() => expect(container.textContent).toContain("The seedlings are ready."));
  expect(container.querySelector(".agent-description-inline")?.textContent).toBe("Keeps the books");
  expect(container.querySelector("h1")).toBeNull();
});

it("shows a Natural conversation read-only after a rollback, with no title, no composer and no Continue", async () => {
  fetchDurableChat.mockResolvedValue({ agentId: "pilot", sessionId: "durable-main", title: "", archived: false, messages });
  mount({ durable: true });
  await vi.waitFor(() => expect(container.textContent).toContain("The seedlings are ready."));
  expect(label()).toBe("Natural conversation · read-only");
  expect(container.querySelector("h1")).toBeNull();
  expect(container.textContent).toContain("Natural conversations are off, so this conversation is read-only. Turn them on in Settings to continue it.");
  expect(container.textContent).toContain("Check the seedlings.");
  expect(button("Continue")).toBeUndefined();
  expect(fetchLegacyChat).not.toHaveBeenCalled();
});

it("shows a disabled Continuing… button while the new thread is made, then opens it", async () => {
  fetchLegacyChat.mockResolvedValue({ agentId: "pilot", sessionId: "old", title: "Old plan", archived: false, messages });
  let finish: (thread: { id: string }) => void = () => {};
  continueLegacyChat.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  mount();
  await vi.waitFor(() => expect(button("Continue")).toBeDefined());
  button("Continue")!.click();
  await vi.waitFor(() => expect(button("Continuing…")).toBeDefined());
  expect(button("Continuing…")!.disabled).toBe(true);
  expect(button("Continuing…")!.querySelector("svg")).not.toBeNull();
  finish({ id: "thread 1" });
  await vi.waitFor(() => expect(location.pathname + location.search).toBe("/chat/pilot?thread=thread%201"));
});

it("says Continue failed under the bar and lets the user try again", async () => {
  fetchLegacyChat.mockResolvedValue({ agentId: "pilot", sessionId: "old", title: "Old plan", archived: false, messages });
  continueLegacyChat.mockRejectedValue(new Error("nope"));
  mount();
  await vi.waitFor(() => expect(button("Continue")).toBeDefined());
  button("Continue")!.click();
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe("Couldn’t continue this chat. Try again."));
  expect(button("Continue")!.disabled).toBe(false);
});

it("shows a spinner and the label while the chat loads", () => {
  fetchLegacyChat.mockReturnValue(new Promise(() => {}));
  mount();
  const status = container.querySelector('[role="status"]')!;
  expect(status.textContent).toBe("Loading chat…");
  expect(status.querySelector("svg")).not.toBeNull();
  expect(container.textContent).not.toContain("Route fallback");
  expect(label()).toBe("Older chat · read-only");
  expect(button("Continue")).toBeUndefined();
});

it("offers a way out when the chat is missing", async () => {
  fetchLegacyChat.mockResolvedValue(null);
  history.replaceState({}, "", "/chat/pilot?session=old");
  mount();
  await vi.waitFor(() => expect(container.textContent).toContain("This chat isn’t available"));
  expect(container.textContent).toContain("It may have been deleted, or it belongs to someone else.");
  expect(label()).toBe("Older chat · read-only");
  const back = Array.from(container.querySelectorAll("a")).find((link) => link.textContent === "Back to chats");
  expect(back?.getAttribute("href")).toBe("/chat/pilot");
  back!.click();
  await vi.waitFor(() => expect(location.pathname + location.search).toBe("/chat/pilot"));
});

it("treats an empty Natural conversation as missing and a failed read as an error", async () => {
  fetchDurableChat.mockResolvedValue(null);
  mount({ durable: true });
  await vi.waitFor(() => expect(container.textContent).toContain("This chat isn’t available"));
  dispose?.();
  fetchDurableChat.mockRejectedValue(new Error("Could not load Natural conversation."));
  mount({ durable: true });
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t load this chat"));
});

it("reloads the chat when Try again is pressed after an error", async () => {
  fetchLegacyChat.mockRejectedValueOnce(new Error("offline"));
  fetchLegacyChat.mockResolvedValueOnce({ agentId: "pilot", sessionId: "old", title: "Old plan", archived: false, messages });
  mount();
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toContain("Check your connection, then try again."));
  expect(label()).toBe("Older chat · read-only");
  button("Try again")!.click();
  await vi.waitFor(() => expect(container.textContent).toContain("The seedlings are ready."));
  expect(fetchLegacyChat).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
