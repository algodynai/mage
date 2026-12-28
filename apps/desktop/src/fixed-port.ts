import fs from "node:fs";
import path from "node:path";
import { CONFIG_NAMES } from "@mage/shared/config-path";

/** The port of a gateway without `gateway.port`. */
const DEFAULT_GATEWAY_PORT = 4000;

/**
 * The port that the gateway must start on, or nothing when it can move. Google sign-in in the app returns to
 * `127.0.0.1:<port>`, and Google Cloud has that address. A web address of its own takes the callback elsewhere.
 */
export function readFixedGatewayPort(home: string): number | undefined {
  try {
    const file = CONFIG_NAMES.map((name) => path.join(home, name)).find((candidate) => fs.existsSync(candidate));
    const config = file ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
    const multiUser = config?.extensions?.multiUser;
    if (!multiUser?.enabled || !multiUser.oauth?.google || config.server?.baseUrl || config.web?.baseUrl) return undefined;
    return config.gateway?.port ?? DEFAULT_GATEWAY_PORT;
  } catch {
    // The gateway reports a config that it cannot read.
    return undefined;
  }
}
