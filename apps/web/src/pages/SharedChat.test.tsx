// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryByRole, queryByText } from "@testing-library/dom";
import { ToolbarOnlyShell } from "../components/ChatView.test-shell";
import { activityDisclosure } from "../components/chat/activity-test-utils";
import { delegateEvents, render } from "solid-js/web";
import { Suspense } from "solid-js";
import { SharedChat } from "./SharedChat";
import type { FullHistoryMessage } from "../api/types";
const navigate = vi.fn();
vi.mock("@solidjs/router", () => ({
  useParams: () => ({ token: "colleague-token" }),
  useNavigate: () => navigate,
  A: (props: { href: string; class?: string; "aria-label"?: string; children?: unknown }) =>
    <a href={props.href} class={props.class} aria-label={props["aria-label"]}>{props.children as never}</a>,
}));
const messages: FullHistoryMessage[] = [
  { role: "user", timestamp: 1, content: [
    { type: "text", text: "What happened?" },
    { type: "file", fileId: "input-file", filename: "notes.pdf", mimeType: "application/pdf", size: 12, direction: "inbound" },
  ] },
  { role: "assistant", timestamp: 2, content: [
    { type: "text", text: "The deployment succeeded." },
    { type: "file", fileId: "output-file", filename: "report.png", mimeType: "image/png", size: 12, direction: "outbound" },
    { type: "toolCall", id: "app-call", name: "fixture_draw", arguments: { title: "Diagram" } },
  ] },
  { role: "toolResult", timestamp: 3, toolCallId: "app-call", toolName: "fixture_draw", content: [{ type: "text", text: "Diagram output text" }], isError: false, view: { server: "fixture", tool: "draw", resourceUri: "ui://fixture/view.html", recordId: "diagram-record" } },
];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
let dispose: (() => void) | undefined;
function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  dispose = render(() => <Suspense fallback={<p>Route fallback</p>}><ToolbarOnlyShell><SharedChat /></ToolbarOnlyShell></Suspense>, container);
  return container;
}

beforeEach(() => {
  delegateEvents(["click"]);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ agentId: "agent-1", agentName: "Assistant", title: "Deployment handoff", messages }))));
});
afterEach(() => {
  dispose?.();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("SharedChat", () => {
  it("renders the shared transcript with name-only files and an inert app placeholder", async () => {
    const container = mount();
    await tick();
    await tick();
    expect(queryByText(container, "Older chat shared by link · read-only")).not.toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("Deployment handoff");
    expect(container.querySelector(".chat-toolbar .agent-name")?.textContent).toBe("Assistant");
    expect(container.querySelector(".chat-toolbar .agent-avatar")).toBeNull();
    expect(container.querySelector(".chat-toolbar .agent-description-inline")).toBeNull();
    expect(queryByText(container, "Shared with you by link. You can read it, not reply.")).not.toBeNull();
    expect(queryByText(container, "What happened?")).not.toBeNull();
    expect(queryByText(container, "The deployment succeeded.")).not.toBeNull();
    expect(queryByText(container, "notes.pdf")).not.toBeNull();
    expect(queryByText(container, "report.png")).not.toBeNull();
    expect(queryByText(container, "Interactive view not available in a shared chat")).not.toBeNull();
    expect(queryByText(container, "Diagram output text")).not.toBeNull();
    expect(container.querySelector("main a[href], img, iframe, textarea, input, form")).toBeNull();
    expect(queryByRole(container, "button", { name: /Send|Stop|Compact|Archive|New chat|Copy reply|Download|Open report|Continue/ })).toBeNull();
  });

  it("lets a colleague read persisted command output", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ agentId: "agent-1", agentName: "Assistant", title: "Command output", messages: [
      { role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "shell", name: "bash", arguments: { command: "printf status" } }] },
      { role: "toolResult", timestamp: 2, toolCallId: "shell", toolName: "bash", content: [{ type: "text", text: "All services healthy" }], isError: false },
    ] }))));
    const container = mount();
    await tick();
    await tick();
    activityDisclosure(container, /Worked.*1 tool call/).click();
    activityDisclosure(container, "bash").click();
    expect(queryByText(container, "All services healthy", { selector: "pre" })?.closest("details")?.open).toBe(true);
  });

  it("shows the unavailable-link message with a way out for a revoked or unknown link", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    const container = mount();
    await tick();
    await tick();
    expect(queryByText(container, "This link doesn’t work anymore")).not.toBeNull();
    expect(queryByText(container, "The owner may have revoked it, or the chat was deleted.")).not.toBeNull();
    expect(queryByText(container, "Older chat shared by link · read-only")).not.toBeNull();
    queryByText(container, "Back to chats")!.click();
    expect(navigate).toHaveBeenCalledWith("/");
    expect(container.querySelector("textarea, input, form, iframe")).toBeNull();
  });

  it("shows a spinner while the shared chat loads", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    const container = mount();
    const status = queryByRole(container, "status")!;
    expect(status.textContent).toBe("Loading shared chat…");
    expect(status.querySelector("svg")).not.toBeNull();
    expect(queryByText(container, "Route fallback")).toBeNull();
    expect(queryByText(container, "Older chat shared by link · read-only")).not.toBeNull();
  });

  it("shows a calm error with Try again instead of the raw failure, and loads the chat on retry", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ agentId: "agent-1", agentName: "Assistant", title: "Recovered", messages })));
    vi.stubGlobal("fetch", fetchMock);
    const container = mount();
    await tick();
    await tick();
    const alert = queryByRole(container, "alert")!;
    expect(alert.textContent).toContain("Couldn’t load this chat");
    expect(alert.textContent).toContain("Check your connection, then try again.");
    expect(container.textContent).not.toContain("Could not load sharing");
    (queryByText(container, "Try again") as HTMLButtonElement).click();
    await tick();
    await tick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.querySelector("h1")?.textContent).toBe("Recovered");
    expect(queryByRole(container, "alert")).toBeNull();
  });

  it("shows no heading for a shared chat without a title", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ agentId: "agent-1", agentName: "Assistant", title: "", messages }))));
    const container = mount();
    await tick();
    await tick();
    expect(queryByText(container, "The deployment succeeded.")).not.toBeNull();
    expect(container.querySelector("h1")).toBeNull();
  });

  it("renders markdown file references by name without image or download access", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ agentId: "agent-1", agentName: "Assistant", title: "Inline files", messages: [
      { role: "assistant", timestamp: 1, content: [{ type: "text", text: "![handoff.png](/api/media/download/8b81a31b-029f-4b74-8b29-e34880353e19)\n[handoff.pdf](/api/media/download/97bcb80a-8d99-441b-8895-5d4d0773c8b4)\n![remote.png](https://files.example.test/remote.png)" }] },
    ] }))));
    const container = mount();
    await tick();
    await tick();
    expect(container.textContent).toContain("handoff.png");
    expect(container.textContent).toContain("handoff.pdf");
    expect(container.textContent).toContain("remote.png");
    expect(container.querySelector("img, a[href*='/api/media/download/']")).toBeNull();
  });

});
