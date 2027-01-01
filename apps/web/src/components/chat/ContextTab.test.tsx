// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentContextDetails } from "@mage/shared/types";
import { ContextTab } from "./ContextTab";

const midday = new Date(2027, 0, 2, 16, 0).getTime();
const details: AgentContextDetails = {
  refreshedAt: new Date(2027, 0, 2, 14, 32).getTime(),
  counted: { unit: "request", count: 19 },
  model: { id: "claude-opus-5-6", contextWindow: 1_000_000 },
  context: { usedTokens: 133_924, limitTokens: 250_000, estimated: false,
    parts: { instructions: 30_600, tools: 19_700, summary: 1_500, user: 800, assistant: 23_600, toolResults: 57_724 } },
  cache: { lastRequest: { read: 109_068, write: 24_854, input: 2 }, all: { read: 820, write: 100, input: 80 } },
  cost: { total: 2.1302, cacheRead: 0.29, cacheWrite: 1.63, input: 0.0002, output: 0.21,
    lastReply: { requests: 6, total: 0.58 }, lastRequest: 0.15 },
};

type Chat = { thread?: string; title: string; draft?: boolean };
let dispose: (() => void) | undefined;
let requests: string[];
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const scope = () => within(document.body);
const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim();
const section = (name: string | RegExp) => scope().getByRole("heading", { level: 3, name }).closest("section")!;
const rows = (element: Element) => [...element.querySelectorAll("li")].map(text);
const paragraphs = (element: Element) => [...element.querySelectorAll("p")].map(text);

function mount(answer: (path: string) => Response | Promise<Response>, initial: Chat = { title: "Main chat" }, onForbidden = vi.fn(), agentId = "pif") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(midday);
  requests = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input, location.origin);
    requests.push(url.pathname + url.search);
    return answer(url.pathname + url.search);
  });
  const [chat, setChat] = createSignal(initial);
  const [revision, setRevision] = createSignal(0);
  dispose = render(() => <ContextTab agentId={agentId} agentName="Pif" thread={chat().thread} title={chat().title}
    draft={chat().draft} revision={revision()} onForbidden={onForbidden} />, document.body);
  return { setChat, finishReply: () => setRevision((value) => value + 1), onForbidden };
}
const show = async (patch: Partial<AgentContextDetails> = {}, chat?: Chat) => {
  mount(() => Response.json({ ...details, ...patch }), chat);
  await waitFor(() => section("Context"));
};

it("shows what fills the context of the Main chat", async () => {
  await show();
  expect(requests).toEqual(["/api/agents/pif/context"]);
  expect(text(document.querySelector("header"))).toBe("Main chatSince memory refreshed today at 2:32 PM · 19 requests");
  const context = section("Context");
  expect(text(context.querySelector(":scope > div"))).toBe("Context54% full");
  expect(within(context).getByRole("img", { name: "133.9K of 250K tokens used" })).toBeTruthy();
  expect(text(context)).toContain("133.9K of 250K tokens116.1K free");
  expect(paragraphs(context)).toEqual([
    "At 250K, Pif refreshes its memory and the chat goes on.",
    "~ Estimated from text length, scaled to the real total.",
  ]);
  expect(within(context).getAllByRole("heading", { level: 4 }).map(text)).toEqual(["Setup~51.8K", "Conversation~82.1K"]);
  expect(rows(context)).toEqual([
    "Instructions~30.6K", "Tools~19.7K", "Memory summary~1.5K",
    "Your messages~0.8K", "Pif's replies~23.6K", "Tool results~57.7K",
  ]);
  expect(text(context)).toContain("Model window claude-opus-5-61M · 13% used");
});

it("shows the cache hit rate of the last request and of all requests, and the cost", async () => {
  await show();
  const cache = section("Cache hit rate · last request");
  expect(text(cache.querySelector(":scope > div"))).toBe("Cache hit rate · last request81%");
  expect(rows(cache)).toEqual(["From the cache109,068", "Written to the cache24,854", "Not cached2", "All 19 requests82%"]);
  expect(paragraphs(cache)).toEqual(["One reply can take many requests, and each one sends the whole context again. The part read from the cache costs much less."]);
  const cost = section("Cost · all 19 requests");
  expect(text(cost.querySelector(":scope > div"))).toBe("Cost · all 19 requests$2.13");
  expect(rows(cost)).toEqual(["From the cache$0.29", "Written to the cache$1.63", "Not cached input$0.0002", "Output$0.21",
    "Last reply · 6 requests$0.58", "Last request only$0.15"]);
  expect(paragraphs(cost)).toEqual(["Calculated from API list prices. If Pif runs on a subscription login, this is not a bill."]);
});

const noon = (day: number) => new Date(2026, 11, day, 18, 5).getTime();
it.each([
  [null, 5, undefined, "Since the start of this chat · 5 requests"],
  [null, 1, "t1", "Since the start of this thread · 1 request"],
  [midday - 20_000, 2, undefined, "Since memory refreshed just now · 2 requests"],
  [new Date(2027, 0, 1, 18, 5).getTime(), 143, "t1", "This thread, since memory refreshed yesterday at 6:05 PM · 143 requests"],
  [noon(28), 3, undefined, "Since memory refreshed Dec 28 at 6:05 PM · 3 requests"],
] as const)("says where the count starts: %s, %i, %s", async (refreshedAt, count, thread, line) => {
  await show({ refreshedAt, counted: { unit: "request", count } }, { thread, title: thread ? "Lantern repair" : "Main chat" });
  expect(text(document.querySelector("header p"))).toBe(line);
  expect(requests).toEqual([thread ? "/api/agents/pif/context?thread=t1" : "/api/agents/pif/context"]);
});

const parts = details.context.parts!;
it("warns from 70% of the limit", async () => {
  await show({ context: { usedTokens: 175_000, limitTokens: 250_000, estimated: false, parts } });
  const context = section("Context");
  expect(context.classList.contains("context-full")).toBe(true);
  expect(paragraphs(context)[0]).toBe("Memory refreshes soon, at 250K. Pif keeps its notes and recent messages, and the chat goes on.");
});

it("shows 100% and 0 free above the limit", async () => {
  await show({ context: { usedTokens: 261_000, limitTokens: 250_000, estimated: false, parts } });
  expect(text(section("Context"))).toContain("100% full");
  expect(text(section("Context"))).toContain("261K of 250K tokens0 free");
});

it("marks estimated sizes", async () => {
  await show({ context: { usedTokens: 71_800, limitTokens: 250_000, estimated: true, parts } });
  const context = section("Context");
  expect(text(context)).toContain("~71.8K of 250K tokens");
  expect(paragraphs(context).at(-1)).toBe("~ All sizes are estimates until the next request.");
});

it("shows the token count alone without a limit, and no window line without a window", async () => {
  await show({ model: { id: "lantern-1", contextWindow: null },
    context: { usedTokens: 88_200, limitTokens: null, estimated: false, parts } });
  const context = section("Context");
  expect(text(context.querySelector(":scope > div"))).toBe("Context88.2K");
  expect(within(context).getByRole("img", { name: "88.2K tokens used" })).toBeTruthy();
  expect(context.querySelector(".context-free")).toBeNull();
  expect(text(context)).toContain("88.2K tokens");
  expect(text(context)).not.toMatch(/ of |free|refresh|Model window/);
});

const all = details.cache.all;
it("leaves out the All row with one request, and the last request row without its cost", async () => {
  await show({ counted: { unit: "request", count: 1 },
    cost: { total: 0.004321, cacheRead: 0, cacheWrite: 0.00004, input: 0.00023, output: 0.0040,
      lastReply: { requests: 1, total: 0.004321 }, lastRequest: null } });
  expect(rows(section("Cache hit rate · last request"))).toHaveLength(3);
  const cost = section("Cost · all 1 request");
  expect(rows(cost)).toEqual(["From the cache$0", "Written to the cache<$0.0001", "Not cached input$0.0002", "Output$0.004",
    "Last reply · 1 request$0.004"]);
});

it.each([[null], [{ read: 0, write: 0, input: 0 }]])("says that the last cache rate is unknown: %o", async (lastRequest) => {
  await show({ cache: { lastRequest, all } });
  const cache = section("Cache hit rate · last request");
  expect(text(cache.querySelector(":scope > div"))).toBe("Cache hit rate · last requestUnknown");
  expect(cache.querySelector(".context-bar")).toBeNull();
  expect(rows(cache)).toEqual(["All 19 requests82%"]);
});

it.each([
  ["not_reported", "Codex", "Pif runs on Codex, which did not report a cost for these requests."],
  ["partly_reported", "Pi CLI", "Pif runs on Pi CLI, which reports a cost only for the last request of each reply."],
  ["no_price", undefined, "Mage knows no list price for claude-opus-5-6."],
] as const)("says why the cost is unknown: %s", async (unknown, runtime, reason) => {
  await show({ cost: { unknown }, ...(runtime && { runtime: { name: runtime } }) });
  const cost = section("Cost");
  expect(text(cost.querySelector(":scope > div"))).toBe("CostUnknown");
  expect(paragraphs(cost)).toEqual([reason]);
  expect(text(cost)).not.toContain("$");
});

it.each([
  [details.refreshedAt, "These start again with Pif's next request."],
  [null, "These start with Pif's first request."],
])("has one cache and cost section before the first request (refreshed at %s)", async (refreshedAt, line) => {
  await show({ refreshedAt, counted: { unit: "request", count: 0 }, cost: null, cache: { lastRequest: null, all: null } });
  expect(text(document.querySelector("header p"))).toMatch(/· no requests yet$/);
  expect(paragraphs(section("Cache and cost"))).toEqual([line]);
  expect(scope().getAllByRole("heading", { level: 3 }).map(text)).toEqual(["Context", "Cache and cost"]);
});

const cli: Partial<AgentContextDetails> = {
  counted: { unit: "reply", count: 22 }, runtime: { name: "Codex" }, model: { id: "gpt-6-3", contextWindow: 400_000 },
  context: { usedTokens: 88_200, limitTokens: 250_000, estimated: false, parts: null },
  cache: { lastRequest: { read: 80_512, write: 0, input: 7_688 }, all: null }, cost: { unknown: "not_reported" },
};
it("shows only what a CLI runtime agent can report", async () => {
  await show(cli);
  expect(text(document.querySelector("header p"))).toBe("Since memory refreshed today at 2:32 PM · 22 replies");
  const context = section("Context");
  expect(context.querySelectorAll(".context-bar i:not(.context-free)")).toHaveLength(1);
  expect(context.querySelector("ul, h4")).toBeNull();
  expect(paragraphs(context)).toEqual(["At 250K, Pif refreshes its memory and the chat goes on."]);
  expect(rows(section("Cache hit rate · last request"))).toEqual(["From the cache80,512", "Written to the cache0", "Not cached7,688"]);
});

it("says that a CLI did not report its cache use, and marks its estimated size", async () => {
  await show({ ...cli, counted: { unit: "reply", count: 1 }, context: { ...cli.context!, estimated: true },
    cache: { lastRequest: null, all: null } });
  expect(text(document.querySelector("header p"))).toMatch(/· 1 reply$/);
  expect(paragraphs(section("Context")).at(-1)).toBe("~ This size is an estimate until the next reply.");
  expect(paragraphs(section("Cache hit rate · last request"))).toEqual(["Pif runs on Codex, which did not report its cache use."]);
});

it("shows a loading state, then the error with Try again, then the numbers", async () => {
  let fail = true;
  mount(() => fail ? Response.json({ error: "Agent not found" }, { status: 500 }) : Response.json(details));
  expect(scope().getByRole("status", { name: "Loading context" })).toBeTruthy();
  await waitFor(() => scope().getByText("Context could not be loaded.", { exact: false }));
  fail = false;
  fireEvent.click(scope().getByRole("button", { name: "Try again" }));
  await waitFor(() => section("Context"));
  expect(text(document.body)).not.toContain("could not be loaded");
  expect(requests).toHaveLength(2);
});

it("keeps the numbers during a new read after a reply, also when that read fails", async () => {
  let read = 0;
  let fail!: () => void;
  const { finishReply } = mount(() => ++read === 1 ? Response.json(details)
    : new Promise<Response>((resolve) => { fail = () => resolve(Response.json({}, { status: 500 })); }));
  await waitFor(() => section("Context"));
  finishReply();
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(text(document.body)).toContain("54% full");
  fail();
  await waitFor(() => scope().getByText("Context could not be loaded.", { exact: false }));
  expect(text(document.body)).toContain("54% full");
});

it("never shows the numbers of another chat, also when its answer comes late", async () => {
  const answers = new Map<string, () => void>();
  const { setChat } = mount((path) => new Promise<Response>((resolve) => {
    const used = path.endsWith("t1") ? 25_000 : 133_924;
    answers.set(path, () => resolve(Response.json({ ...details, context: { ...details.context, usedTokens: used } })));
  }));
  await waitFor(() => expect(requests).toHaveLength(1));
  setChat({ thread: "t1", title: "Lantern repair" });
  await waitFor(() => expect(requests).toHaveLength(2));
  answers.get("/api/agents/pif/context?thread=t1")!();
  await waitFor(() => expect(text(document.body)).toContain("10% full"));
  answers.get("/api/agents/pif/context")!();
  await new Promise((resolve) => setTimeout(resolve));
  expect(text(document.querySelector("header strong"))).toBe("Lantern repair");
  expect(text(document.body)).toContain("10% full");
  setChat({ title: "Main chat" });
  expect(scope().getByRole("status", { name: "Loading context" })).toBeTruthy();
  expect(text(document.body)).not.toContain("% full");
});

it("tells the panel when the gateway refuses the read", async () => {
  const { onForbidden } = mount(() => Response.json({ error: "forbidden" }, { status: 403 }));
  await waitFor(() => scope().getByText("Context could not be loaded.", { exact: false }));
  expect(onForbidden).toHaveBeenCalledTimes(1);
});

it("sends no request for a new thread without a message", () => {
  mount(() => Response.json(details), { title: "New thread", draft: true });
  expect(text(document.body)).toBe("New threadThe numbers show after your first message.");
  expect(requests).toEqual([]);
});

it("keeps the gateway of a linked agent in the read", async () => {
  mount(() => Response.json(details), { thread: "t1", title: "Lantern repair" }, vi.fn(), "pif@Harbor");
  await waitFor(() => section("Context"));
  expect(requests).toEqual(["/api/agents/pif%40Harbor/context?thread=t1"]);
});

const bar = () => [...scope().getByRole("img", { name: /tokens used$/ }).querySelectorAll<HTMLElement>("i:not(.context-free)")];
it("gives a part with no tokens no place in the bar", async () => {
  await show({ context: { usedTokens: 0, limitTokens: null, estimated: true,
    parts: { instructions: 0, tools: 0, summary: 0, user: 0, assistant: 0, toolResults: 0 } } });
  expect(bar()).toHaveLength(0);
});

it("dims the other parts of a bar while the pointer is on a row", async () => {
  await show();
  const dimmed = () => bar().map((part) => part.style.opacity);
  fireEvent.pointerOver(scope().getByText("Tools"));
  expect(dimmed()).toEqual(["0.25", "", "0.25", "0.25", "0.25", "0.25"]);
  // The cache bar is another section.
  expect([...section("Cache hit rate · last request").querySelectorAll<HTMLElement>(".context-bar i")].map((part) => part.style.opacity))
    .toEqual(["", "", ""]);
  fireEvent.pointerOver(document.querySelector("header")!);
  expect(dimmed()).toEqual(["", "", "", "", "", ""]);
});
