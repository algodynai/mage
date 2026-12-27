import { isLiteralKey } from "../desktop/literal-key.js";

type ApiKeyListerDeps = {
  /** Key saved in Mage's own auth file. */
  readSaved: () => string | undefined;
  /** `OPENCODE_API_KEY` from the process environment. */
  readEnv: () => string | undefined | Promise<string | undefined>;
  /** True when CLI logins may be read and the `opencode` runtime is registered. */
  cliLoginAllowed: () => boolean;
  /** OpenCode CLI's saved login; called only as a fallback (waiver, ALG-934). */
  readCli: () => string | undefined;
};

/** `cli`: the key came from the CLI's login, so its readings follow the CLI quota gate. */
export type ApiKey = { key: string; cli: boolean };

/** Lists the distinct literal API keys for a provider, in priority order. */
export function createApiKeyLister(deps: ApiKeyListerDeps) {
  const attempt = async (read: () => unknown): Promise<string | undefined> => {
    try {
      const key = await read();
      return isLiteralKey(key) ? key : undefined;
    } catch {
      return undefined;
    }
  };
  return async (provider: string): Promise<ApiKey[]> => {
    if (provider !== "opencode-go") return [];
    const keys = new Set<string>();
    for (const read of [deps.readSaved, deps.readEnv]) {
      const key = await attempt(read);
      if (key) keys.add(key);
    }
    if (keys.size === 0 && deps.cliLoginAllowed()) {
      const key = await attempt(deps.readCli);
      if (key) return [{ key, cli: true }];
    }
    return [...keys].map((key) => ({ key, cli: false }));
  };
}
