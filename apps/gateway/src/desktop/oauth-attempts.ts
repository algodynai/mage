import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import { desktopEnabled } from "./guard.js";

export const OAUTH_HOSTS = { "openai-codex": "auth.openai.com", anthropic: "claude.ai" } as const;
export type OAuthProvider = keyof typeof OAUTH_HOSTS;
export function isOAuthProvider(provider: string): provider is OAuthProvider {
  return Object.hasOwn(OAUTH_HOSTS, provider);
}

const lifetime = 10 * 60_000;
const signInFailed = "Sign-in failed. Try again.";
const noDeviceCode = "ChatGPT gave no sign-in code. Try again, or use an API key.";
type State = "waiting-browser" | "waiting-code" | "done" | "failed" | "cancelled";
/** The superadmin of a multi-user gateway who signs in. Their browser may be on another computer. */
export type Superadmin = { actorUserId: string; actorEmail?: string };
type Attempt = {
  handle: string;
  provider: OAuthProvider;
  state: State;
  message?: string;
  /** Set for a sign-in of a multi-user gateway. Only that user reads, answers or cancels it. */
  owner?: Superadmin;
  authUrl?: string;
  userCode?: string;
  controller: AbortController;
  answer?: (value: string) => void;
};

export async function openDesktopBrowser(url: string) {
  if (process.platform !== "darwin" || !desktopEnabled()) throw new Error(signInFailed);
  await promisify(execFile)("/usr/bin/open", [url], { timeout: 10_000 });
}

export function createOAuthAttempts(
  login: (provider: OAuthProvider, interaction: AuthInteraction, owner?: Superadmin) => Promise<unknown>,
  open = openDesktopBrowser,
) {
  const attempts = new Map<string, Attempt>();
  const active = new Map<OAuthProvider, Attempt>();
  const view = ({ handle, provider, state, message, authUrl, userCode }: Attempt) => ({ handle, provider, state, message, authUrl, userCode });
  const forgetLink = (attempt: Attempt) => {
    attempt.authUrl = undefined;
    attempt.userCode = undefined;
  };

  const isOpen = (attempt: Attempt) => attempt.state === "waiting-browser" || attempt.state === "waiting-code";

  // Single-user attempts and callers have no user ID, so each caller owns them.
  const owns = (attempt: Attempt, user?: Superadmin) => attempt.owner?.actorUserId === user?.actorUserId;
  const find = (handle: string, user?: Superadmin) => {
    const attempt = attempts.get(handle);
    return attempt && owns(attempt, user) ? attempt : undefined;
  };

  function terminal(attempt: Attempt, state: "done" | "failed" | "cancelled", message?: string) {
    attempt.state = state;
    attempt.message = message;
    attempt.answer = undefined;
    forgetLink(attempt);
    if (state !== "done") attempt.controller.abort();
  }

  /**
   * Without an owner, the sign-in opens the browser of this computer. With one, it opens nothing:
   * the attempt carries a link, and for ChatGPT a code, for the browser of the owner.
   */
  function start(provider: OAuthProvider, owner?: Superadmin) {
    const attempt: Attempt = { handle: randomUUID(), provider, owner, state: "waiting-browser", controller: new AbortController() };
    const method = !owner ? "browser" : provider === "anthropic" ? "copy_code" : "device_code";
    const { signal } = attempt.controller;
    attempts.set(attempt.handle, attempt);
    active.set(provider, attempt);
    const expiry = setTimeout(() => {
      if (active.get(provider) === attempt && !signal.aborted) terminal(attempt, "failed", "The sign-in took too long. Try again.");
      setTimeout(() => attempts.delete(attempt.handle), lifetime).unref();
    }, lifetime);
    expiry.unref();
    let promptClosed = false;
    let gotDeviceCode = false;
    const prompt = (step: AuthPrompt): Promise<string> => {
      if (signal.aborted || step.signal?.aborted || promptClosed) return Promise.reject(new Error(signInFailed));
      if (step.type === "select" && step.options.some((option) => option.id === method)) return Promise.resolve(method);
      if (step.type !== "manual_code" || attempt.answer) return Promise.reject(new Error(signInFailed));
      attempt.state = "waiting-code";
      return new Promise((resolve, reject) => {
        const close = () => {
          signal.removeEventListener("abort", abort);
          step.signal?.removeEventListener("abort", abort);
          attempt.answer = undefined;
          promptClosed = true;
          if (attempt.state === "waiting-code") attempt.state = "waiting-browser";
        };
        const abort = () => {
          close();
          reject(new Error(signInFailed));
        };
        signal.addEventListener("abort", abort, { once: true });
        step.signal?.addEventListener("abort", abort, { once: true });
        attempt.answer = (value) => { close(); resolve(value); };
      });
    };
    void Promise.resolve().then(async () => {
      if (signal.aborted) return;
      if (!owner && !desktopEnabled()) throw new Error(signInFailed);
      await login(provider, {
        signal, prompt,
        notify(event) {
          if (signal.aborted || promptClosed) return;
          const device = owner && event.type === "device_code" ? event : undefined;
          const link = device?.verificationUri ?? (event.type === "auth_url" ? event.url : undefined);
          if (link === undefined) return;
          gotDeviceCode ||= !!device;
          const url = new URL(link);
          if (url.protocol !== "https:" || url.host !== OAUTH_HOSTS[provider] || url.username || url.password) {
            throw new Error(signInFailed);
          }
          if (owner) {
            attempt.authUrl = url.href;
            attempt.userCode = device?.userCode;
            return;
          }
          void open(url.href).catch(() => {
            if (active.get(provider) === attempt && !signal.aborted) terminal(attempt, "failed", signInFailed);
          });
        },
      }, owner);
      if (!signal.aborted) terminal(attempt, "done");
    }).catch(() => {
      // Pi reports a refused device sign-in only as an error text, which can hold a token. The missing code says enough.
      if (!signal.aborted) terminal(attempt, "failed", method === "device_code" && !gotDeviceCode ? noDeviceCode : signInFailed);
    }).finally(() => {
      active.delete(provider);
      clearTimeout(expiry);
      setTimeout(() => attempts.delete(attempt.handle), lifetime).unref();
    });
    return view(attempt);
  }

  return {
    start,
    openAttempts: (user?: Superadmin) => [...active.values()].filter((attempt) => isOpen(attempt) && owns(attempt, user)).map(view),
    resume(provider: OAuthProvider, user?: Superadmin) {
      const attempt = active.get(provider);
      return attempt && isOpen(attempt) && owns(attempt, user) ? view(attempt) : undefined;
    },
    busy: (provider: string) => isOAuthProvider(provider) && active.has(provider),
    heldByOther(provider: string, user?: Superadmin) {
      const attempt = isOAuthProvider(provider) ? active.get(provider) : undefined;
      return !!attempt && !owns(attempt, user);
    },
    status(handle: string, user?: Superadmin) {
      const attempt = find(handle, user);
      return attempt && view(attempt);
    },
    answer(handle: string, code: string, user?: Superadmin) {
      const attempt = find(handle, user);
      if (!attempt?.answer) return undefined;
      forgetLink(attempt);
      attempt.answer(code);
      return view(attempt);
    },
    cancel(handle: string, user?: Superadmin) {
      const attempt = find(handle, user);
      if (!attempt) return undefined;
      if (active.get(attempt.provider) === attempt && !attempt.controller.signal.aborted && attempt.state !== "done") terminal(attempt, "cancelled");
      return view(attempt);
    },
  };
}
