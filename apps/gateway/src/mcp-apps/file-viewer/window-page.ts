import { randomBytes } from "node:crypto";
import { markdownWindowScript } from "./window-bundle.js";

// The page cannot load the app styles, so these copy the app's token values.
const styles = `
:root{color-scheme:light dark;--surface:#fff;--ink:#0b0b0b;--field:rgba(11,11,11,.045);--line-control:rgba(11,11,11,.14);--link:#b8470a}
@media(prefers-color-scheme:dark){:root{--surface:#121212;--ink:#f5f5f3;--field:rgba(255,255,255,.06);--line-control:rgba(255,255,255,.14);--link:#ff8a4c}}
*{box-sizing:border-box}html,body{margin:0;min-width:0}body{background:var(--surface);color:var(--ink);-webkit-font-smoothing:antialiased}
main{max-width:784px;margin:0 auto;padding:48px 32px 80px;font:400 16px/26px -apple-system,BlinkMacSystemFont,"SF Pro Text","Instrument Sans","Segoe UI",system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.25;margin:1.5em 0 .5em;text-wrap:balance}h1{font-size:30px}h2{font-size:22px}h3{font-size:18px}main>:first-child{margin-top:0}main>:last-child{margin-bottom:0}
p{max-width:75ch;margin:0 0 1em}ul,ol{margin:0 0 1em;padding-left:28px}li{margin:4px 0}a{color:var(--link);text-underline-offset:3px}a:focus-visible{outline:2px solid var(--link);outline-offset:4px}
pre,code{font-family:ui-monospace,"SF Mono",Menlo,monospace}code{font-size:.93em;background:var(--field);padding:2px 5px;border-radius:4px}pre{margin:0 0 1em;padding:12px 14px;border-radius:7px;background:var(--field);overflow:auto;tab-size:4}pre code{padding:0;background:none}
img,svg{display:block;max-width:100%;height:auto}blockquote{margin:0 0 1em;padding-left:14px;border-left:2px solid var(--line-control)}
table{display:block;overflow-x:auto;border-collapse:collapse;margin:0 0 1em;max-width:100%;font-variant-numeric:tabular-nums}th,td{padding:8px 16px 8px 0;border-bottom:1px solid var(--line-control);text-align:left}th{font-weight:600}
@media(max-width:760px){main{padding:24px 16px 64px}}
`;

/** The document that "Open in new window" shows for a Markdown file, with the policy that isolates it. */
export function markdownWindowPage(filename: string, source: string): { html: string; contentType: string; policy: string } {
  const nonce = randomBytes(16).toString("base64");
  const title = filename.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const data = JSON.stringify(source).replaceAll("<", "\\u003c");
  return {
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${styles}</style></head><body><main></main><script type="application/json" id="markdown-source">${data}</script><script nonce="${nonce}">${markdownWindowScript}</script></body></html>`,
    contentType: "text/html; charset=utf-8",
    policy: `default-src 'none'; script-src 'nonce-${nonce}' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox`,
  };
}
