import type { Context, MiddlewareHandler } from "hono";
import { getGatewayUpdater } from "../update/gateway.js";
import { UpdateRefusal } from "../update/updater.js";
import { createAdminSettingsRouter } from "./admin-routes.js";

/** The update of this gateway. The requests carry no input. */
export function createGatewayUpdateRoutes(deps: {
  isSuperadmin: (c: Context) => Promise<boolean>;
  checkWriteOrigin: MiddlewareHandler;
}) {
  const routes = createAdminSettingsRouter("/admin/gateway-update", deps.isSuperadmin, deps.checkWriteOrigin);
  const answer = async (c: Context, read: () => Promise<unknown>) => {
    try {
      return c.json(await read());
    } catch (error) {
      if (!(error instanceof UpdateRefusal)) throw error;
      return c.json({ error: error.code, message: error.message }, error.code === "managed_by_host" ? 403 : 409);
    }
  };
  routes.get("/", (c) => answer(c, () => getGatewayUpdater().status()));
  routes.post("/start", (c) => answer(c, () => getGatewayUpdater().start()));
  routes.post("/cancel", (c) => answer(c, () => getGatewayUpdater().cancel()));
  return routes;
}
