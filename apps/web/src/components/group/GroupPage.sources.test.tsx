// @vitest-environment jsdom
// ALG-1229: the group page with the agents and the rooms, against a fake gateway.
import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/dom";
import { Route, Router } from "@solidjs/router";
import type { JSX } from "solid-js";
import { render } from "solid-js/web";
import { startAgentActivity } from "../../lib/agent-activity";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "../../lib/capabilities";
import { resetSidebarArrangementForTests } from "../../lib/sidebar-arrangement";
import { PageToolbarSlot } from "../PageToolbar";
import { SidebarList } from "../sidebar/SidebarList";
import { sidebarSources } from "../sidebar/sources";
import { GroupPage } from "./GroupPage";

let dispose: (() => void) | undefined;
let activity: ReturnType<typeof startAgentActivity> | undefined;
afterEach(() => {
  dispose?.();
  activity?.stop();
  document.body.innerHTML = "";
  resetSidebarArrangementForTests();
  resetCapabilitiesForTests();
  vi.unstubAllGlobals();
});

it("says what each agent and room is and said last, and offers no New agent without the right", async () => {
  setCapabilitiesForTests({ multiUser: false });
  const room = (id: string, name: string, extra: object) => ({ id, name, role: "owner", ownerUserId: "local", pinned: false, unread: false, working: false, ...extra });
  const items = ["agent/iris", "agent/moss", "agent/fern", "room//own", "room//theirs", "room//quiet", "room/den/old"];
  const spoke = { lastResponseAt: 1, unread: false, running: false };
  vi.stubGlobal("fetch", async (input: string) => {
    const path = String(input);
    if (path === "/api/me/sidebar-arrangement") return Response.json({ items: ["group/g"], pinned: [], groups: [{ id: "g", name: "Garden", items }] });
    if (path === "/api/agents") return Response.json([{ id: "iris", name: "Iris", role: "Research" }, { id: "moss", name: "Moss" }, { id: "fern", name: "Fern" }]);
    if (path === "/api/me/agent-activity") {
      return Response.json({ agents: {
        iris: { ...spoke, excerpt: "the beds are ready", ownExcerpt: true },
        moss: { ...spoke, excerpt: "old", threadReply: { thread: "Seeds", text: "ordered", at: 2 } },
        fern: { ...spoke },
      } });
    }
    if (path === "/api/relay/gateways") return Response.json({ gateways: [{ name: "den" }] });
    if (path === "/api/rooms") {
      return Response.json({ items: [
        room("own", "Plot", { lastMessage: { author: "Ann", text: "watered", own: true } }),
        room("theirs", "Shed", { lastMessage: { author: "Bo", text: "locked" } }),
        room("quiet", "Pond", { lastMessage: null }),
      ] });
    }
    if (path === "/api/relay/gateways/den/api/rooms") return Response.json({ items: [room("old", "Attic", { lastMessageAt: 5 })] });
    return Response.json({}, { status: 404 });
  });
  activity = startAgentActivity(() => {});
  window.dispatchEvent(new Event("focus"));
  const Page = () => <GroupPage groupId="g" sources={sidebarSources({ selectedPath: "/groups/g", visible: true, screen: {}, now: 10, relativeTime: () => "now" })} />;
  dispose = render(() => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><Router><Route path="*" component={Page} /></Router></>}</PageToolbarSlot>, document.body);
  const rows = () => [...document.querySelectorAll("a.group-row")].map((row) => [".group-row-name", "small", ".group-row-preview"]
    .map((part) => row.querySelector(part)?.textContent));
  await vi.waitFor(() => expect(rows()).toEqual([
    ["Iris", "Research", "You: the beds are ready"],
    ["Moss", "Agent", "Seeds: ordered"],
    ["Fern", "Agent", "No messages yet"],
    ["Plot", "Room", "You: watered"],
    ["Shed", "Room", "Bo: locked"],
    ["Pond", "Room", "No messages yet"],
    ["Attic", "Room", undefined],
  ]));
  const view = within(document.body);
  fireEvent.click(view.getByRole("button", { name: "Add" }));
  const menu = within(view.getByRole("group", { name: "Add to group" }));
  expect(menu.getByRole("button", { name: "New room" })).toBeTruthy();
  expect(menu.queryByRole("link", { name: "New agent" })).toBeNull();
});

it.each([false, true])("does not offer an agent that the sidebar deleted (a read is under way: %s)", async (underWay) => {
  setCapabilitiesForTests({ multiUser: false });
  let agents = [{ id: "iris", name: "Iris", canDelete: true }];
  let held: Promise<void> | undefined;
  let release = () => {};
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const path = String(input);
    if (path === "/api/me/sidebar-arrangement") return Response.json({ items: ["group/g", "agent/iris"], pinned: [], groups: [{ id: "g", name: "Garden", items: [] }] });
    if (path === "/api/agents") {
      const answer = Response.json(agents);
      await held;
      return answer;
    }
    if (init?.method === "DELETE") {
      agents = [];
      return Response.json({ ok: true });
    }
    if (path === "/api/rooms") return Response.json({ items: [] });
    if (path === "/api/relay/gateways") return Response.json({ gateways: [] });
    return Response.json({}, { status: 404 });
  });
  const props = { selectedPath: "/groups/g", visible: true, screen: {}, now: 10, relativeTime: () => "now" };
  const Menu = (menu: { label: string; children: JSX.Element }) => <div role="group" aria-label={menu.label}>{menu.children}</div>;
  const Page = () => (<>
    <SidebarList label="Your agents" sources={sidebarSources(props)} Menu={Menu} dismissMenu={() => {}} />
    <GroupPage groupId="g" sources={sidebarSources(props)} />
  </>);
  dispose = render(() => <PageToolbarSlot>{(toolbar) => <><header>{toolbar()}</header><Router><Route path="*" component={Page} /></Router></>}</PageToolbarSlot>, document.body);
  const view = within(document.body);
  const remove = await vi.waitFor(() => view.getByRole("button", { name: "Delete agent…" }));
  if (underWay) {
    held = new Promise<void>((resolve) => { release = resolve; });
    window.dispatchEvent(new Event("focus"));
  }
  fireEvent.click(remove);
  fireEvent.click(await vi.waitFor(() => view.getByRole("button", { name: "Delete" })));
  await vi.waitFor(() => expect(view.queryByRole("link", { name: /Iris/ })).toBeNull());
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  fireEvent.click(view.getByRole("button", { name: "Add" }));
  await vi.waitFor(() => expect(document.querySelectorAll(".group-add-item")).toHaveLength(0));
});
