import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getActiveTurns } from "../agents/active-turns.js";
import { getWorkingAgents } from "../agents/working-agents.js";
import { CONFIG_DIR, loadConfig } from "../config/index.js";
import { logWarn } from "../logging.js";
import { getGatewayRestart, setGatewayUpdateStop } from "./restart.js";
import { startEnv } from "./start-env.js";
import { createUpdater, type GatewayUpdater, type ReleaseSource } from "./updater.js";

const PUBLIC_RELEASE = "https://api.github.com/repos/algodynai/mage/releases/latest";
const PUBLIC_REPOSITORY = "https://github.com/algodynai/mage.git";
const { version } = createRequire(import.meta.url)("../../package.json") as { version: string };

/** What the install and build commands get. A gateway secret must not reach them. */
const BUILD_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|LANG|LC_[A-Z_]+|TZ|PNPM_HOME|COREPACK_HOME|XDG_(CACHE|CONFIG|DATA)_HOME|npm_config_registry|(HTTPS?|NO)_PROXY|(https?|no)_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE)$/;

/**
 * `MAGE_UPDATE_SOURCE` names another release source for tests: a URL or a file with the release answer of
 * GitHub and a `repository`. Only the server environment sets it.
 */
function releaseSource(override: string | undefined): ReleaseSource {
  return {
    async latest() {
      let answer: { tag_name?: string; html_url?: string; repository?: string };
      if (override && !/^https?:/.test(override)) {
        answer = JSON.parse(fs.readFileSync(override, "utf8"));
      } else {
        const response = await fetch(override ?? PUBLIC_RELEASE, {
          headers: { Accept: "application/vnd.github+json", "User-Agent": "mage" }, signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        answer = await response.json() as typeof answer;
      }
      const tag = /^v(\d+\.\d+\.\d+)$/.exec(answer.tag_name ?? "");
      if (!tag || !answer.html_url) throw new Error("The release answer has no version");
      return { version: tag[1], notesUrl: answer.html_url, repository: (override && answer.repository) || PUBLIC_REPOSITORY };
    },
  };
}

/** The Git checkout of this code, when it runs compiled. The working directory of a service is elsewhere. */
function codeCheckout(): string | undefined {
  const file = fileURLToPath(import.meta.url);
  const root = path.resolve(path.dirname(file), "../../../..");
  const compiled = path.relative(root, file) === path.join("apps", "gateway", "dist", "update", "gateway.js");
  return compiled && fs.existsSync(path.join(root, ".git")) ? root : undefined;
}

let updater: GatewayUpdater | undefined;

export function getGatewayUpdater(): GatewayUpdater {
  if (updater) return updater;
  const restart = getGatewayRestart();
  updater = createUpdater({
    home: CONFIG_DIR,
    // Without a restart handler nothing can start the new version.
    checkout: restart && codeCheckout(),
    version,
    selfUpdate: () => loadConfig().selfUpdate === true,
    source: releaseSource(startEnv.MAGE_UPDATE_SOURCE),
    commands: {
      install: ["pnpm", "install", "--frozen-lockfile"],
      build: [["pnpm", "build"], ["pnpm", "build:web"]],
      store: ["pnpm", "store", "path"],
    },
    env: {
      ...Object.fromEntries(Object.entries(startEnv).filter(([name]) => BUILD_ENV.test(name))),
      // The gateway adds the folder of its Node to PATH.
      PATH: process.env.PATH,
      CI: "true",
    },
    work: () => ({ busy: getActiveTurns().length > 0, workingAgents: getWorkingAgents(loadConfig()) }),
    restart: (swap) => restart!(swap),
    log: (message) => logWarn(message),
  });
  setGatewayUpdateStop(updater.stop);
  return updater;
}
