import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { MiddlewareHandler } from "hono";
import { isLoopbackAddress } from "../relay/state.js";
import { loopbackForwarding, requestPeerAddress } from "./loopback-request.js";

const gzipAsync = promisify(gzip);
/** A smaller body fits in one network packet, so compression gains nothing. */
const MIN_BYTES = 1400;
/** The headers of a body that must stay as it is: already encoded, a range, a download, or named by its ETag. */
const KEEP_HEADERS = ["content-encoding", "content-range", "content-disposition", "etag"];

/**
 * Compresses JSON answers for clients on another computer: browsers, and gateways that link to this one.
 * Loopback skips it, because there the compression costs more time than the bytes that it saves.
 */
export function compressJson(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const peer = requestPeerAddress(c);
    if (!peer || (isLoopbackAddress(peer) && loopbackForwarding(c.req.raw.headers))) return;
    const { status, headers, body } = c.res;
    if (c.req.method === "HEAD" || status !== 200 || !body || !headers.get("content-type")?.startsWith("application/json")) return;
    if (KEEP_HEADERS.some((name) => headers.has(name))) return;
    c.header("Vary", "Accept-Encoding", { append: true });
    if (!/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/i.test(c.req.header("accept-encoding") ?? "")) return;
    const plain = Buffer.from(await c.res.arrayBuffer());
    const small = plain.length < MIN_BYTES;
    const bytes = small ? plain : await gzipAsync(plain, { level: 5 });
    const answer = new Response(new Uint8Array(bytes), { status, headers: c.res.headers });
    // The server writes the length of the new body.
    answer.headers.delete("content-length");
    if (!small) answer.headers.set("content-encoding", "gzip");
    // Hono copies the headers of the previous response over the new one, so remove it first.
    c.res = undefined;
    c.res = answer;
  };
}
