import { fireEvent, getByRole, getByText, queryByRole } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Route, Router } from "@solidjs/router";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentMemory } from "@mage/shared/types";
import { dropMemoryTopic } from "../../api/durable";
import { MemoryPanel } from "./MemoryPanel";

type Topic = AgentMemory["topics"][number];
const inspection: Topic = { id: "t_1", kind: "open", title: "Lantern inspection", note: "Check the glass.", refs: [], updatedAt: 1 };
const repair: Topic = { ...inspection, id: "t_2", title: "Roof repair" };
const button = (name: string) => getByRole(document.body, "button", { name });
const queryButton = (name: string) => queryByRole(document.body, "button", { name });
let dispose: (() => void) | undefined;

function mountPanel(dropTopic = vi.fn(async (_id: string, _title: string) => {})) {
  const [topics, setTopics] = createSignal<Topic[] | undefined>([inspection, repair]);
  const data = (): AgentMemory | undefined => {
    const loaded = topics();
    return loaded && { topics: loaded, plan: { goals: [], nextSteps: [], updatedAt: null }, gauge: { inputTokens: 0, ceilingTokens: null } };
  };
  dispose = render(() => <MemoryPanel agentName="Pilot" loading={false} retry={() => {}}
    jump={() => {}} openThread={() => {}} dropTopic={dropTopic} data={data()} />,
  document.body);
  return { setTopics, dropTopic };
}

afterEach(() => {
  dispose?.();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.replaceChildren();
});

it("focuses Mark done and restores circle focus on Escape, outside click, or re-click", async () => {
  const { dropTopic } = mountPanel();
  const circle = button("Mark done: Lantern inspection");
  for (const cancel of [
    () => fireEvent.keyDown(button("Mark done"), { key: "Escape" }),
    () => fireEvent.click(document.body),
    () => fireEvent.click(circle),
    () => fireEvent.click(button("Cancel")),
  ]) {
    fireEvent.click(circle);
    await Promise.resolve();
    expect(document.activeElement).toBe(button("Mark done"));
    cancel();
    await Promise.resolve();
    expect(queryButton("Mark done")).toBeNull();
    expect(document.activeElement).toBe(circle);
  }
  expect(dropTopic).not.toHaveBeenCalled();
});

it("keeps the completed row through the feedback, then updates the count and focuses the next loop", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const { setTopics, dropTopic } = mountPanel(vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })));
  fireEvent.click(button("Mark done: Lantern inspection"));
  fireEvent.click(button("Mark done"));
  expect(dropTopic).toHaveBeenCalledWith("t_1", "Lantern inspection");
  expect(button("Mark done").getAttribute("aria-busy")).toBe("true");
  setTopics([repair]);
  finish();
  await Promise.resolve();
  setTopics(undefined);
  expect(getByText(document.body, "Lantern inspection")).toBeTruthy();
  setTopics([repair]);
  await vi.advanceTimersByTimeAsync(400);
  expect(queryByRole(document.body, "button", { name: /^Lantern inspection/ })).toBeNull();
  expect(getByText(document.body, "Open loops").textContent).toBe("Open loops 1");
  expect(document.activeElement).toBe(button("Mark done: Roof repair"));
  setTopics([inspection, repair]);
  expect(queryButton("Mark done: Lantern inspection")).toBeNull();
});

it("restores the row and offers a retry when marking done fails", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Agent not found" }, { status: 404 })));
  mountPanel(vi.fn((id, title) => dropMemoryTopic("pilot", id, title)));
  fireEvent.click(button("Mark done: Lantern inspection"));
  fireEvent.click(button("Mark done"));
  const status = await vi.waitFor(() => getByRole(document.body, "status"));
  expect(status.textContent).toBe("Couldn't mark this done. Try again");
  expect(getByText(document.body, "Open loops").textContent).toBe("Open loops 2");
  expect(document.activeElement).toBe(button("Mark done: Lantern inspection"));
  fireEvent.click(button("Try again"));
  await Promise.resolve();
  expect(document.activeElement).toBe(button("Mark done"));
});

it("treats a 409 as a successful drop and leaves the replacement with the same ID visible", async () => {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
  let respond!: (response: Response) => void;
  const fetch = vi.fn(() => new Promise<Response>((resolve) => { respond = resolve; }));
  vi.stubGlobal("fetch", fetch);
  const { setTopics } = mountPanel(vi.fn((id, title) => dropMemoryTopic("pilot", id, title)));
  fireEvent.click(button("Mark done: Lantern inspection"));
  fireEvent.click(button("Mark done"));
  expect(fetch).toHaveBeenCalledWith("/api/agents/pilot/memory/topics/t_1/drop", expect.objectContaining({
    method: "POST", headers: { "Content-Type": "application/json" }, body: '{"title":"Lantern inspection"}',
  }));
  setTopics([{ ...inspection, title: "Order spare glass" }, repair]);
  expect(getByText(document.body, "Open loops").textContent).toBe("Open loops 2");
  respond(Response.json({ error: "Topic changed or gone" }, { status: 409 }));
  await vi.waitFor(() => expect(queryByRole(document.body, "button", { name: /^Lantern inspection/ })).toBeNull());
  expect(document.activeElement).toBe(button("Mark done: Order spare glass"));
  expect(getByText(document.body, "Open loops").textContent).toBe("Open loops 2");
});

it("cancels confirmation when the displayed title is replaced before submission", async () => {
  const { setTopics, dropTopic } = mountPanel();
  fireEvent.click(button("Mark done: Lantern inspection"));
  const stale = button("Mark done");
  setTopics([{ ...inspection, title: "Order spare glass" }, repair]);
  fireEvent.click(stale);
  await Promise.resolve();
  expect(queryButton("Mark done")).toBeNull();
  expect(document.activeElement).toBe(button("Mark done: Order spare glass"));
  expect(dropTopic).not.toHaveBeenCalled();
});

it("shows counts for every group and only offers to mark open loops done", () => {
  const { setTopics } = mountPanel();
  setTopics([inspection, { ...repair, kind: "decision" }, { ...repair, id: "th_1", kind: "digest", title: "Project recap" }]);
  expect(getByText(document.body, "Open loops").textContent).toBe("Open loops 1");
  for (const [group, title] of [["Decisions", "Roof repair"], ["Summaries", "Project recap"]]) {
    const heading = getByText(document.body, group!);
    expect(heading.textContent).toBe(`${group} 1`);
    heading.click();
    expect(getByRole(document.body, "button", { name: new RegExp(`^${title}`) })).toBeTruthy();
    expect(queryButton(`Mark done: ${title}`)).toBeNull();
  }
});

it("starts Decisions and Summaries collapsed and shows the numbered plan with its goals", () => {
  dispose = render(() => <MemoryPanel agentName="Pilot" loading={false} retry={() => {}}
    jump={() => {}} openThread={() => {}} dropTopic={async () => {}}
    data={{
      topics: [
        { ...inspection, id: "decision", kind: "decision", title: "Use brass" },
        { ...repair, id: "digest", kind: "digest", title: "Workshop notes" },
      ],
      plan: { goals: ["Repair the lantern"], nextSteps: ["Order parts", "Fit the glass"], updatedAt: null },
      gauge: { inputTokens: 7, ceilingTokens: 10 },
    }} />, document.body);
  expect(getByText(document.body, "Getting full")).toBeTruthy();
  for (const [name, topic] of [["Decisions 1", "Use brass"], ["Summaries 1", "Workshop notes"]]) {
    const group = button(name);
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(queryByRole(document.body, "button", { name: new RegExp(`^${topic}`) })).toBeNull();
    fireEvent.click(group);
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(getByRole(document.body, "button", { name: new RegExp(`^${topic}`) })).toBeTruthy();
  }
  expect(button("Plan").getAttribute("aria-expanded")).toBe("true");
  expect(getByText(document.body, "Repair the lantern")).toBeTruthy();
});

const pilot = { id: "pilot", name: "Pilot" };
const loop = (id: string, opens: string, text: string, more: object = {}) => ({ id, type: "loop", status: "quiet", agent: pilot,
  place: { kind: "memory", opens }, text, at: 1, href: opens === "room" ? "/rooms/harbor" : "/agents/pilot/runs", ...more });
const loops = [loop("m_room", "room", "Order rope"), loop("m_runs", "runs", "Count buoys", { status: "waiting" }),
  loop("m_chat", "chat", "Lantern inspection"), loop("m_other", "room", "Paint the hull", { agent: { id: "mate", name: "Mate" } }),
  { ...loop("q_1", "room", "A question"), type: "question", place: { kind: "main" } }];
let calls: { url: string; body?: unknown }[];
let setLoading: (loading: boolean) => void;

function mountShared(respond: (url: string) => Response | undefined = () => undefined, agent: { id: string; gateway?: string } = pilot,
  items: unknown[] = loops) {
  calls = [];
  const [loading, set] = createSignal(false);
  setLoading = set;
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return respond(url) ?? (url.endsWith("/open-loops") ? Response.json({ items, questionCheck: true })
      : url.includes("/exchange?") ? Response.json({ reply: { text: "The rope is frayed." } }) : Response.json({ ok: true }));
  }));
  dispose = render(() => <Router><Route path="*" component={() => <MemoryPanel agentName="Pilot" loading={loading()} retry={() => {}}
    jump={() => {}} openThread={() => {}} dropTopic={async () => {}} loopsOf={agent}
    data={{ topics: [inspection], plan: { goals: [], nextSteps: [], updatedAt: null }, gauge: { inputTokens: 0, ceilingTokens: null } }} />} /></Router>,
  document.body);
}
const titles = () => Array.from(document.querySelectorAll(".memory-topic-toggle > span:first-of-type"), (title) => title.textContent);

it("lists the room and team run loops of this agent after the private ones, with their word, and counts them", async () => {
  mountShared();
  await vi.waitFor(() => expect(titles()).toEqual(["Lantern inspection", "Order rope", "Count buoys"]));
  expect(getByText(document.body, "Open loops").textContent).toBe("Open loops 3");
  expect(getByText(document.body, "Order rope").closest("button")!.textContent).toMatch(/^Order roperoom/);
  expect(getByText(document.body, "Count buoys").closest("button")!.textContent).toMatch(/^Count buoysteam run/);
});

const open = async (title: string) => fireEvent.click((await vi.waitFor(() => getByText(document.body, title))).closest("button")!);

it("shows the note of an open room or team run loop, with the link to its place", async () => {
  mountShared();
  await open("Order rope");
  await vi.waitFor(() => getByText(document.body, "The rope is frayed."));
  expect(calls.map(({ url }) => url)).toContain("/api/me/open-loops/exchange?id=m_room");
  expect(getByRole(document.body, "link", { name: "Open room" }).getAttribute("href")).toBe("/rooms/harbor");
  await open("Count buoys");
  expect(getByRole(document.body, "link", { name: "Open runs" }).getAttribute("href")).toBe("/agents/pilot/runs");
});

it("closes a room loop from its circle with the same confirm step and the handled call", async () => {
  mountShared();
  await vi.waitFor(() => getByText(document.body, "Order rope"));
  fireEvent.click(button("Mark done: Order rope"));
  expect(calls.some(({ url }) => url.endsWith("/handled"))).toBe(false);
  fireEvent.click(button("Mark done"));
  await vi.waitFor(() => expect(titles()).toEqual(["Lantern inspection", "Count buoys"]));
  expect(calls.filter(({ url }) => url.endsWith("/handled"))).toEqual([
    { url: "/api/me/open-loops/handled", body: { id: "m_room", at: 1, handled: true } },
  ]);
  expect(getByText(document.body, "Open loops").textContent).toBe("Open loops 2");
});

it("shows the note of a team run loop and closes it after the confirm step", async () => {
  mountShared();
  await open("Count buoys");
  await vi.waitFor(() => getByText(document.body, "The rope is frayed."));
  expect(calls.map(({ url }) => url)).toContain("/api/me/open-loops/exchange?id=m_runs");
  fireEvent.click(button("Mark done: Count buoys"));
  expect(calls.some(({ url }) => url.endsWith("/handled"))).toBe(false);
  fireEvent.click(button("Mark done"));
  await vi.waitFor(() => expect(titles()).toEqual(["Lantern inspection", "Order rope"]));
  expect(calls.filter(({ url }) => url.endsWith("/handled"))).toEqual([
    { url: "/api/me/open-loops/handled", body: { id: "m_runs", at: 1, handled: true } },
  ]);
});

it("keeps the private memory when the room and team run loops did not load, and reads them again", async () => {
  let fails = true;
  mountShared((url) => url.endsWith("/open-loops") && fails ? Response.json({}, { status: 500 }) : undefined);
  const line = await vi.waitFor(() => getByText(document.body, /loops from rooms and team runs/));
  expect(line.textContent).toBe("The loops from rooms and team runs did not load. Try again");
  expect(titles()).toEqual(["Lantern inspection"]);
  fails = false;
  fireEvent.click(button("Try again"));
  await vi.waitFor(() => expect(titles()).toEqual(["Lantern inspection", "Order rope", "Count buoys"]));
  expect(queryButton("Try again")).toBeNull();
});

it("reads and closes the loops of a linked agent on its gateway", async () => {
  const far = { id: "pilot@lab", name: "Pilot" };
  mountShared(undefined, { id: "pilot@lab", gateway: "lab" },
    [loop("m_far@lab", "room", "Order rope", { agent: far, gateway: "lab" }), loop("m_near", "room", "Local twin")]);
  await open("Order rope");
  await vi.waitFor(() => getByText(document.body, "The rope is frayed."));
  fireEvent.click(button("Mark done: Order rope"));
  fireEvent.click(button("Mark done"));
  await vi.waitFor(() => expect(titles()).toEqual(["Lantern inspection"]));
  expect(calls.map(({ url, body }) => body ? [url, body] : url)).toEqual([
    "/api/relay/gateways/lab/api/me/open-loops",
    "/api/relay/gateways/lab/api/me/open-loops/exchange?id=m_far",
    ["/api/relay/gateways/lab/api/me/open-loops/handled", { id: "m_far", at: 1, handled: true }],
  ]);
});

it("reads the note of an open loop again when the loop changed", async () => {
  let at = 1;
  let note = "The rope is frayed.";
  mountShared((url) => url.endsWith("/open-loops") ? Response.json({ items: [loop("m_room", "room", "Order rope", { at })], questionCheck: true })
    : url.includes("/exchange?") ? Response.json({ reply: { text: note } }) : undefined);
  await open("Order rope");
  await vi.waitFor(() => getByText(document.body, "The rope is frayed."));
  at = 2;
  note = "The rope is ordered.";
  setLoading(true);
  setLoading(false);
  await vi.waitFor(() => getByText(document.body, "The rope is ordered."));
});
