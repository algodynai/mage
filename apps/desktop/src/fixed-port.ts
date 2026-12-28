import fs from "node:fs";
import path from "node:path";
import { CONFIG_NAMES } from "@mage/shared/config-path";

/** The port of a gateway without `gateway.port`. */
const DEFAULT_GATEWAY_PORT = 4000;
/** The port of the UI without a saved port. */
const DEFAULT_UI_PORT = 3000;

/** The config file of the home, or nothing. The gateway reports a config that it cannot read. */
function readConfig(home: string) {
  try {
    const file = CONFIG_NAMES.map((name) => path.join(home, name)).find((candidate) => fs.existsSync(candidate));
    return file ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The port that the gateway must start on, or nothing when it can move. Google sign-in in the app returns to
 * `127.0.0.1:<port>`, and Google Cloud has that address. A web address of its own takes the callback elsewhere.
 */
export function readFixedGatewayPort(home: string): number | undefined {
  const config = readConfig(home);
  const multiUser = config?.extensions?.multiUser;
  if (!multiUser?.enabled || !multiUser.oauth?.google || config.server?.baseUrl || config.web?.baseUrl) return undefined;
  return config.gateway?.port ?? DEFAULT_GATEWAY_PORT;
}

/**
 * The port that the UI must start on, or nothing when it can move. With Remote access, the HTTPS proxy of the
 * user sends requests to this port.
 */
export function readFixedUiPort(home: string): number | undefined {
  const config = readConfig(home);
  if (!config?.remoteAccess?.hostName || config.extensions?.multiUser?.enabled) return undefined;
  return config.remoteAccess.uiPort ?? DEFAULT_UI_PORT;
}
