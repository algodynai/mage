import { Hono, type Context, type MiddlewareHandler } from "hono";

export function createAdminSettingsRouter<BasePath extends string>(
  basePath: BasePath, isSuperadmin: (c: Context) => Promise<boolean>, originCheck: MiddlewareHandler,
) {
  return new Hono().basePath(basePath)
    .use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      if (!await isSuperadmin(c)) return c.json({ error: "forbidden" }, 403);
      await next();
    })
    .use("*", originCheck);
}

export function applyFailed(c: Context, error: unknown) {
  return c.json({ error: "apply_failed", message: error instanceof Error ? error.message : String(error) }, 500);
}
