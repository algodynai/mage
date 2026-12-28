// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, waitFor } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import { render } from "solid-js/web";
import { Suspense } from "solid-js";
import { ToolbarOnlyShell } from "../components/ChatView.test-shell";
import { clearCached } from "../api/cache";
import { resetCapabilitiesForTests } from "../lib/capabilities";
import { RoomRoute } from "./Room";

vi.mock("../auth/client", () => ({
  useSession: () => () => ({ isPending: false, data: null }),
}));

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() {
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send() {}
  close() { this.readyState = 3; }
}

const room = {
  id: "orchard",
  name: "Orchard",
  role: "owner",
  ownerUserId: "local",
  owner: { id: "local", name: "You" },
  people: [],
  shares: [],
  agents: [{ id: "pilot", name: "Pilot" }],
};

const feed = {
  items: [
    {
      id: "r_1",
      role: "user",
      sender: "You",
      timestamp: 1,
      text: "@pilot check",
      mentions: [{ agentId: "pilot", state: "replied", replyId: "r_2" }],
    },
    {
      id: "r_2",
      role: "assistant",
      sender: "Pilot",
      timestamp: 2,
      text: "Done.",
    },
  ],
  hasBefore: false,
  hasAfter: false,
  live: null,
  roomRuns: [],
  roomQueued: [],
};

let container: HTMLElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearCached();
  resetCapabilitiesForTests();
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("scrollTo", vi.fn());
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/capabilities") return Response.json({ multiUser: false, extensions: {}, agents: [], version: 2 });
    if (url === "/api/me/durable-mode") return Response.json({ enabled: true });
    if (url === "/api/rooms/orchard") return Response.json(room);
    if (url === "/api/rooms/orchard/threads") return Response.json({ items: [] });
    if (url.startsWith("/api/rooms/orchard/feed/messages/r_2")) {
      return Response.json({
        id: "r_2",
        role: "assistant",
        sender: "Pilot",
        timestamp: 2,
        text: "Run:\n\n```sh\necho ok\n```\n",
        parts: [],
      });
    }
    if (url.startsWith("/api/rooms/orchard/feed?")) return Response.json(feed);
    return Response.json([]);
  }));
  container = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  container.remove();
  clearCached();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

describe("Room", () => {
  it("copies code blocks inside RoomRunPanel", async () => {
    const writeText = vi.fn(async () => {});
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      history.replaceState({}, "", "/rooms/orchard");
      dispose = render(() => <Suspense><ToolbarOnlyShell><Router><Route path="/rooms/:roomId" component={RoomRoute} /></Router></ToolbarOnlyShell></Suspense>, container);
      const viewRun = await waitFor(() => {
        const button = container.querySelector<HTMLButtonElement>('button[aria-label="View run"]');
        expect(button).toBeTruthy();
        return button!;
      });
      fireEvent.click(viewRun);
      const copyButton = await waitFor(() => {
        const button = container.querySelector<HTMLButtonElement>(".room-run button[data-copy-code]");
        expect(button).toBeTruthy();
        return button!;
      });
      fireEvent.click(copyButton);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith("echo ok\n"));
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});
