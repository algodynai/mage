import { createHmac, randomBytes } from "node:crypto";

/**
 * The check that the computer reaches its own host name. It asks `/api/remote-access/ping` there, and only this
 * process can give the right answer.
 */

const RETRY_MS = 2_000;
const CHECK_MS = 10_000;
const RESULT_MS = 60_000;

type Check = { abort: AbortController };

/** The body of a short answer. Another server can send a large one, so the read stops early. */
async function shortText(reply: Response): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of reply.body ?? []) {
    text += decoder.decode(chunk, { stream: true });
    // Leaving the loop cancels the body.
    if (text.length > 1_000) throw new Error("The answer is too long");
  }
  return text;
}

export function createAddressCheck(deps: { fetch?: typeof fetch; now?: () => number } = {}) {
  const request: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? Date.now;
  const key = randomBytes(32);
  const answer = (challenge: string): string => createHmac("sha256", key).update(challenge).digest("base64url");

  let name: string | null = null;
  let result: { reachable: boolean; at: number } | undefined;
  let running: Check | undefined;
  let stopped = false;

  async function attempt(hostName: string, signal: AbortSignal): Promise<boolean> {
    const challenge = randomBytes(16).toString("base64url");
    try {
      const reply = await request(`https://${hostName}/api/remote-access/ping?challenge=${challenge}`, { redirect: "manual", signal });
      if (reply.status !== 200) {
        await reply.body?.cancel();
        return false;
      }
      const body = JSON.parse(await shortText(reply)) as { answer?: unknown };
      return body.answer === answer(challenge);
    } catch {
      return false;
    }
  }

  /** Resolves after `ms`, or at once on an abort. */
  const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

  async function run(hostName: string, check: Check): Promise<void> {
    const { signal } = check.abort;
    const deadline = now() + CHECK_MS;
    const timer = setTimeout(() => check.abort.abort(), CHECK_MS);
    let reachable = false;
    while (!reachable && !signal.aborted && now() < deadline) {
      const started = now();
      reachable = await attempt(hostName, signal);
      if (!reachable && !signal.aborted) await sleep(Math.min(started + RETRY_MS, deadline) - now(), signal);
    }
    clearTimeout(timer);
    // A check that was dropped changes nothing.
    if (running !== check) return;
    running = undefined;
    result = { reachable, at: now() };
  }

  function drop(): void {
    const check = running;
    running = undefined;
    result = undefined;
    check?.abort.abort();
  }

  return {
    answer,

    /** The last result for this host name, or null. It starts a check when one is due, and does not wait for it. */
    read(hostName: string | null): boolean | null {
      if (hostName !== name) {
        drop();
        name = hostName;
      }
      if (hostName === null || stopped) return null;
      // A running check after a failure keeps the failure.
      if (!running && result && now() - result.at >= RESULT_MS) result = undefined;
      if (!running && !result?.reachable) {
        running = { abort: new AbortController() };
        void run(hostName, running);
      }
      return result?.reachable ?? null;
    },

    stop(): void {
      stopped = true;
      drop();
    },
  };
}
