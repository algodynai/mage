import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { registerOpenLoopCommands } from "./open-loops.js";

vi.mock("./user-token.js", () => ({
  loadCachedToken: vi.fn(() => null),
}));

const gate = ["--key", "ORC-1", "--question", "Which gate should open?", "--context", "Two gates are built."];
const fields = { key: "ORC-1", question: "Which gate should open?", context: "Two gates are built." };
const posted = { person: { id: "u_1", name: "Robin" }, status: "new" };

async function run(reply: () => Response, ...argv: string[]) {
  const output: string[] = [];
  const errors: string[] = [];
  vi.spyOn(console, "log").mockImplementation((line?: unknown) => void output.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line?: unknown) => void errors.push(String(line)));
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => reply());
  vi.stubGlobal("fetch", fetch);
  const program = new Command().exitOverride();
  registerOpenLoopCommands(program);
  process.exitCode = undefined;
  await program.parseAsync(["open-loops", ...argv], { from: "user" });
  const exitCode = process.exitCode ?? 0;
  process.exitCode = undefined;
  const requests = fetch.mock.calls.map(([url, init]) => ({
    url, method: init?.method, body: JSON.parse(String(init?.body)),
    authorization: new Headers(init?.headers).get("Authorization"),
  }));
  return { output, errors, exitCode, requests };
}

beforeEach(() => {
  for (const name of ["MAGE_TOOL_URL", "MAGE_TOOL_TOKEN", "MAGE_AGENT_ID", "MAGE_SESSION_ID", "MAGE_RUN_ID", "MAGE_TOKEN"]) {
    vi.stubEnv(name, undefined);
    vi.stubEnv(name.replace("MAGE_", "YOPLAI_"), undefined);
  }
  vi.stubEnv("MAGE_API_URL", "http://localhost:4000");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("mage open-loops in a job script", () => {
  beforeEach(() => {
    vi.stubEnv("MAGE_TOOL_URL", "http://localhost:4100");
    vi.stubEnv("MAGE_TOOL_TOKEN", "run-token");
    vi.stubEnv("MAGE_AGENT_ID", "pilot");
    vi.stubEnv("MAGE_SESSION_ID", "scheduler:beds:1");
    vi.stubEnv("MAGE_RUN_ID", "1");
  });
  const identity = { agentId: "pilot", agentToken: "run-token", sessionId: "scheduler:beds:1", runId: "1" };

  it("calls the tool with the identity of the run and prints one line", async () => {
    const result = await run(() => Response.json(posted), "post", ...gate, "--suggested-answer", "The north one.",
      "--due", "2027-03-01", "--source-url", "https://linear.example/ORC-1", "--source-title", "ORC-1",
      "--no-waiting", "--person", "robin@example.test", "--agent", "pilot");
    expect(result.requests).toEqual([{ url: "http://localhost:4100/internal/tools", method: "POST", authorization: null,
      body: { tool: "open_loops_post", ...identity, args: { ...fields, suggestedAnswer: "The north one.", due: "2027-03-01",
        source: { url: "https://linear.example/ORC-1", title: "ORC-1" }, waiting: false, person: "robin@example.test" } } }]);
    expect(result).toMatchObject({ output: ["Robin: new"], errors: [], exitCode: 0 });
  });

  it("withdraws by key and prints the JSON result with --json", async () => {
    const result = await run(() => Response.json({ status: "withdrawn" }), "withdraw", "--key", "ORC-1", "--json");
    expect(result.requests[0]!.body).toEqual({ tool: "open_loops_withdraw", ...identity, args: { key: "ORC-1" } });
    expect(result.output).toEqual(['{"status":"withdrawn"}']);
  });

  it("sends the reason of a withdraw, and that the person answered", async () => {
    const result = await run(() => Response.json({ status: "withdrawn" }),
      "withdraw", "--key", "ORC-1", "--reason", "The east gate.", "--answered");
    expect(result.requests[0]!.body).toEqual({ tool: "open_loops_withdraw", ...identity,
      args: { key: "ORC-1", reason: "The east gate.", answered: true } });
  });

  it("refuses another agent without a request", async () => {
    const result = await run(() => Response.json(posted), "post", ...gate, "--agent", "scout");
    expect(result).toMatchObject({ requests: [], output: [], exitCode: 1,
      errors: ["--agent differs from the agent of this run (pilot). Remove --agent."] });
  });

  it("fails on a refused run token and sends no second request", async () => {
    const result = await run(() => Response.json({ error: "Invalid agent token" }, { status: 403 }), "post", ...gate, "--agent", "pilot");
    expect(result).toMatchObject({ output: [], errors: ["Invalid agent token"], exitCode: 1 });
    expect(result.requests).toHaveLength(1);
  });
});

describe("mage open-loops with a blank run token", () => {
  it.each([["MAGE_TOOL_TOKEN", ""], ["MAGE_TOOL_TOKEN", "  "], ["YOPLAI_TOOL_TOKEN", ""]])("fails and never uses the account (%s=%j)", async (name, token) => {
    vi.stubEnv(name, token);
    const result = await run(() => Response.json({ status: "withdrawn" }), "withdraw", "--agent", "pilot", "--key", "ORC-1");
    expect(result).toMatchObject({ requests: [], output: [], exitCode: 1, errors: ["The run token is set, but it is empty."] });
  });
});

describe("mage open-loops outside a run", () => {
  it("posts and withdraws through the route with the bearer token", async () => {
    vi.stubEnv("MAGE_TOKEN", "user-token");
    const post = await run(() => Response.json(posted), "post", ...gate, "--agent", "pilot");
    expect(post.requests).toEqual([{ url: "http://localhost:4000/api/me/open-loops/posts", method: "POST",
      authorization: "Bearer user-token", body: { agent: "pilot", ...fields } }]);
    expect(post.output).toEqual(["Robin: new"]);

    const withdraw = await run(() => Response.json({ status: "withdrawn" }), "withdraw", "--key", "ORC-1", "--agent", "pilot");
    expect(withdraw.requests[0]).toMatchObject({ method: "DELETE", body: { agent: "pilot", key: "ORC-1" } });
    expect(withdraw.output).toEqual(["withdrawn"]);
  });

  it("requires --agent", async () => {
    const result = await run(() => Response.json(posted), "post", ...gate);
    expect(result).toMatchObject({ requests: [], exitCode: 1, errors: ["--agent is required outside a run."] });
  });

  it("prints the message of a refusal and exits with 1", async () => {
    const result = await run(() => Response.json({ error: "Outside a run, an item goes to you only." }, { status: 403 }),
      "post", ...gate, "--agent", "pilot", "--person", "bob@example.test");
    expect(result).toMatchObject({ output: [], errors: ["Outside a run, an item goes to you only."], exitCode: 1 });
  });

  it("says that it cannot reach the gateway", async () => {
    const result = await run(() => { throw new TypeError("fetch failed"); }, "post", ...gate, "--agent", "pilot");
    expect(result).toMatchObject({ output: [], errors: ["Cannot reach the gateway at http://localhost:4000."], exitCode: 1 });
  });
});

describe("mage open-loops withdraw outside a run", () => {
  it("sends the reason and the answer to the route", async () => {
    const result = await run(() => Response.json({ status: "withdrawn" }),
      "withdraw", "--agent", "pilot", "--key", "ORC-1", "--reason", "The east gate.", "--answered");
    expect(result.requests[0]).toMatchObject({ method: "DELETE",
      body: { agent: "pilot", key: "ORC-1", reason: "The east gate.", answered: true } });
  });
});
