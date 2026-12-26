import { waitFor, getByRole } from "@testing-library/dom";
import { render } from "solid-js/web";
import { expect, it, vi } from "vitest";
import { fetchChatSubagents } from "../../api/subagents";
import { fetchAgentRuns } from "../../api/agent-runs";
import { createChatAgentRuns } from "./chat-agent-runs";
import { createChatSubagents } from "./chat-subagents";
import { AgentsWorkingLine } from "./AgentHandoff";
import { SubagentRunningStrip } from "./SubagentRunningStrip";

vi.mock("../../api/subagents", () => ({ fetchChatSubagents: vi.fn() }));
vi.mock("../../api/agent-runs", () => ({ fetchAgentRuns: vi.fn() }));

const agents = ["Connie", "Lode", "Gordon"].map((name) => ({ agentId: name.toLowerCase(), name }));

it.each([
  [1, "Connie is working for Iris", "Connie working for Iris"],
  [2, "Connie and Lode are working for Iris", "2 agents working for Iris"],
  [3, "Connie, Lode and Gordon are working for Iris", "3 agents working for Iris"],
])("names %s working agents, in a long and a short form", async (count, long, short) => {
  vi.mocked(fetchAgentRuns).mockResolvedValue({ items: [], working: agents.slice(0, count) });
  const root = document.createElement("div");
  const dispose = render(() => {
    const runs = createChatAgentRuns("iris", "main");
    return <AgentsWorkingLine working={runs.working()} agentName="Iris" />;
  }, root);
  try {
    await waitFor(() => expect(root.querySelector(".agents-working-long")?.textContent).toBe(long));
    expect(root.querySelector(".agents-working-short")?.textContent).toBe(short);
  } finally {
    dispose();
  }
});

it("sits below the subagents strip, and leaves when nobody works", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(fetchChatSubagents).mockResolvedValue({ items: [{
    id: "s1", toolCallId: "t1", label: "Survey", status: "running", mode: "async",
    startedAt: new Date().toISOString(), cwd: "/tmp", prompt: "Check.", updates: [],
  }] });
  vi.mocked(fetchAgentRuns).mockResolvedValue({ items: [], working: agents.slice(0, 1) });
  const root = document.createElement("div");
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const dispose = render(() => {
    const subagents = createChatSubagents("iris", "main", () => {});
    const runs = createChatAgentRuns("iris", "main");
    return <><SubagentRunningStrip chat={subagents} onShow={() => {}} /><AgentsWorkingLine working={runs.working()} agentName="Iris" /></>;
  }, root);
  try {
    const strip = await waitFor(() => getByRole(root, "button", { name: "Show" }));
    const line = await waitFor(() => { const found = root.querySelector(".agents-working"); expect(found).toBeTruthy(); return found!; });
    expect(strip.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The list keeps polling while an agent works, also with no live run of its own.
    vi.mocked(fetchAgentRuns).mockResolvedValue({ items: [], working: [] });
    await vi.advanceTimersByTimeAsync(5000);
    await waitFor(() => expect(root.querySelector(".agents-working")).toBeNull());
  } finally {
    dispose();
    canvas.mockRestore();
    vi.useRealTimers();
  }
});

// The API leaves out the agents of an offline gateway. The line follows each change.
it("drops the agents of a gateway that went offline, and leaves when no one else works", async () => {
  vi.mocked(fetchAgentRuns).mockResolvedValue({ items: [], working: agents });
  const root = document.createElement("div");
  let runs!: ReturnType<typeof createChatAgentRuns>;
  const dispose = render(() => {
    runs = createChatAgentRuns("iris", "main");
    return <AgentsWorkingLine working={runs.working()} agentName="Iris" />;
  }, root);
  const line = () => root.querySelector(".agents-working-long")?.textContent;
  const change = async (working: typeof agents) => {
    vi.mocked(fetchAgentRuns).mockResolvedValue({ items: [], working });
    runs.changed({ type: "agent_run_changed", agentId: "iris" } as Parameters<typeof runs.changed>[0]);
  };
  try {
    await waitFor(() => expect(line()).toBe("Connie, Lode and Gordon are working for Iris"));
    await change(agents.slice(0, 1));
    await waitFor(() => expect(line()).toBe("Connie is working for Iris"));
    await change([]);
    await waitFor(() => expect(root.querySelector(".agents-working")).toBeNull());
  } finally {
    dispose();
  }
});
