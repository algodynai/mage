import http from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, it } from "vitest";
import { compressJson } from "./compress-json.js";

const items = Array.from({ length: 500 }, (_, id) => ({ id, text: "message text" }));
const REMOTE = { "x-forwarded-for": "100.64.0.7" };
const app = new Hono();
app.use("/api/*", compressJson());
app.get("/api/feed", (c) => c.json({ items }));
app.get("/api/sized", () => {
  const body = JSON.stringify({ items });
  return new Response(body, { headers: { "content-type": "application/json", "content-length": String(body.length), "set-cookie": "a=1" } });
});
app.get("/api/small", (c) => c.json({ ok: true }));
app.get("/api/file", (c) => c.json({ items }, 200, { "content-disposition": "attachment" }));
app.get("/api/tagged", (c) => c.json({ items }, 200, { etag: '"1"' }));
app.get("/api/range", (c) => c.json({ items }, 206, { "content-range": "bytes 0-9/10" }));
app.get("/api/text", (c) => c.text("x".repeat(5000)));
let server: ReturnType<typeof serve>;

beforeAll(async () => {
  await new Promise<void>((resolve) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve()); });
});
afterAll(() => { server.close(); });

/** A raw request: fetch adds its own Accept-Encoding and hides the encoding of the answer. */
function get(path: string, headers: Record<string, string>, method = "GET"): Promise<{ headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http.request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", path, method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => resolve({ headers: response.headers, body: Buffer.concat(chunks) }));
    }).on("error", reject).end();
  });
}

it.each(["/api/feed", "/api/sized"])("compresses %s for a client on another computer", async (path) => {
  const { headers, body } = await get(path, { ...REMOTE, "accept-encoding": "gzip, deflate, br" });
  expect(headers["content-encoding"]).toBe("gzip");
  expect(headers.vary).toContain("Accept-Encoding");
  expect(headers["content-length"]).toBe(String(body.length));
  expect(JSON.parse(gunzipSync(body).toString())).toEqual({ items });
  expect(body.length).toBeLessThan(JSON.stringify({ items }).length / 4);
  if (path === "/api/sized") expect(headers["set-cookie"]).toEqual(["a=1"]);
});

it("leaves loopback clients alone", async () => {
  for (const extra of [{}, { "x-forwarded-for": "127.0.0.1" }] as Record<string, string>[]) {
    const { headers, body } = await get("/api/feed", { ...extra, "accept-encoding": "gzip" });
    expect(headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(body.toString())).toEqual({ items });
  }
});

it.each(["identity", "gzip;q=0", "br"])("sends plain JSON for Accept-Encoding %s, and still varies", async (accept) => {
  const { headers, body } = await get("/api/feed", { ...REMOTE, "accept-encoding": accept });
  expect(headers["content-encoding"]).toBeUndefined();
  expect(headers.vary).toContain("Accept-Encoding");
  expect(JSON.parse(body.toString())).toEqual({ items });
});

it("does not touch small answers, downloads, tagged answers, ranges, other types, or HEAD", async () => {
  const accept = { ...REMOTE, "accept-encoding": "gzip" };
  expect((await get("/api/small", accept)).body.toString()).toBe('{"ok":true}');
  for (const path of ["/api/small", "/api/file", "/api/tagged", "/api/range", "/api/text"]) {
    expect((await get(path, accept)).headers["content-encoding"], path).toBeUndefined();
  }
  expect((await get("/api/feed", accept, "HEAD")).headers["content-encoding"]).toBeUndefined();
});
