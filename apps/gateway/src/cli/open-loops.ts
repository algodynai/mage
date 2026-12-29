import { Command } from "commander";
import { readEnv } from "@mage/shared";
import { getApiBaseUrl, withAuthHeaders } from "./gateway-api.js";

type Options = {
  agent?: string;
  json?: boolean;
  key?: string;
  question?: string;
  context?: string;
  suggestedAnswer?: string;
  due?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  waiting?: boolean;
  person?: string;
  reason?: string;
  answered?: boolean;
};

function fail(message: string) {
  console.error(message);
  process.exitCode = 1;
}

/** Only what the caller gave. The gateway checks the fields. */
function toolArgs({ agent: _agent, json: _json, sourceUrl, sourceTitle, waiting, ...args }: Options) {
  return {
    ...args,
    ...((sourceUrl !== undefined || sourceTitle !== undefined) && { source: { url: sourceUrl, title: sourceTitle } }),
    ...(waiting === false && { waiting }),
  };
}

/**
 * A job script has the token of its run and calls the tool. Without a token, the
 * call uses the account of the request. A refused token never takes the second way.
 */
async function send(action: "post" | "withdraw", options: Options) {
  const token = readEnv("TOOL_TOKEN");
  let base: string;
  let path: string;
  let method = "POST";
  let body: object;
  if (token) {
    const url = readEnv("TOOL_URL");
    if (!url) return fail("MAGE_TOOL_TOKEN is set, but MAGE_TOOL_URL is not set.");
    const agentId = readEnv("AGENT_ID");
    if (options.agent !== undefined && options.agent !== agentId) {
      return fail(`--agent differs from the agent of this run (${agentId}). Remove --agent.`);
    }
    base = url;
    path = "/internal/tools";
    body = { tool: `open_loops_${action}`, args: toolArgs(options), agentId, agentToken: token, sessionId: readEnv("SESSION_ID"), runId: readEnv("RUN_ID") };
  } else {
    // readEnv hides a blank value. A set token, also a blank one, never uses the account.
    if ((process.env.MAGE_TOOL_TOKEN ?? process.env.YOPLAI_TOOL_TOKEN) !== undefined) {
      return fail("The run token is set, but it is empty.");
    }
    if (!options.agent) return fail("--agent is required outside a run.");
    base = await getApiBaseUrl();
    path = "/api/me/open-loops/posts";
    if (action === "withdraw") method = "DELETE";
    body = { agent: options.agent, ...toolArgs(options) };
  }

  const init: RequestInit = { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  let response: Response;
  try {
    response = await fetch(new URL(path, base).toString(), token ? init : await withAuthHeaders(init));
  } catch {
    return fail(`Cannot reach the gateway at ${base}.`);
  }
  const text = await response.text();
  let result: { error?: unknown; status?: string; person?: { name: string } } = {};
  try {
    result = JSON.parse(text);
  } catch {
    // A proxy can answer with plain text.
  }
  if (!response.ok) return fail(typeof result.error === "string" ? result.error : text || `The gateway answered ${response.status}.`);
  console.log(options.json ? text : [result.person?.name, result.status].filter(Boolean).join(": "));
}

export function registerOpenLoopCommands(program: Command): void {
  const root = program.command("open-loops").description("Post and withdraw Open loops items");
  const command = (name: "post" | "withdraw", description: string) =>
    root.command(name).description(description)
      .option("--key <key>", "Names the topic, for example the Linear issue")
      .option("--agent <id>", "Agent of the item (required outside a run)")
      .option("--person <person>", "Account ID or email address")
      .option("--json", "Print the JSON result")
      .action((options: Options) => send(name, options));

  command("post", "Post or update an item")
    .option("--question <text>", "One sentence, the text of the list row")
    .option("--context <text>", "What the person needs to decide")
    .option("--suggested-answer <text>", "Suggested answer")
    .option("--due <date>", "YYYY-MM-DD")
    .option("--source-url <url>", "http or https link")
    .option("--source-title <title>", "Title of the link")
    .option("--no-waiting", "A loop that does not wait for the person");
  command("withdraw", "Withdraw an item by its key")
    .option("--reason <text>", "Why it is settled, in one line. The person reads it")
    .option("--answered", "The person answered it, here or elsewhere");
}
