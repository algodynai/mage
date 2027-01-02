import { platformName } from "./branding.js";

export type Theme = "light" | "dark";

export interface PageOptions {
  /** Surface name in the title, for example "Slack" or "Mattermost". */
  surface: string;
  branding?: { name?: string | null; logo?: string | null; icon?: string | null } | null;
  /** The request Cookie header. The mage-theme cookie selects the theme. */
  cookie?: string | null;
  content: string;
}

export function parseThemeCookie(
  header: string | undefined | null
): Theme | null {
  if (!header) return null;
  const match = header.match(/(?:^|;\s*)mage-theme=([^;]*)/);
  if (!match) return null;
  let value: string;
  try {
    value = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return value === "light" || value === "dark" ? value : null;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

const ALERT_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
const CHECK_ICON = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

export function notice(message: string): string {
  return `<div class="notice" role="alert">${ALERT_ICON}<span>${escapeHtml(message)}</span></div>`;
}

export function connected(message: string): string {
  return `<p class="lead lead--icon lead--ok" role="status">${CHECK_ICON}${escapeHtml(message)}</p>`;
}

const tokenStyle = (light = "", dark = "") => `
:root {
  --canvas: #f7f7f5;
  --surface: #ffffff;
  --ink: #0b0b0b;
  --ink-muted: #5c5c58;
  --ink-faint: #6e6e69;
  --accent: #f2681c;
  --accent-ink: #b8470a;
  --danger: #b42318;
  --danger-wash: #fbe7e5;
  --success: #1f6b45;
  --field: rgba(11,11,11,.045);
  --font: -apple-system,BlinkMacSystemFont,"SF Pro Text","Instrument Sans","Segoe UI",system-ui,sans-serif;
  --r-md: 7px;
  --r-lg: 10px;
  --on-ink: var(--surface);
  --primary: var(--ink);
  --focus-ring: var(--accent-ink);
${light}  color-scheme: light;
}
[data-theme="dark"] {
  --canvas: #0b0b0b;
  --surface: #121212;
  --ink: #f5f5f3;
  --ink-muted: #a8a8a3;
  --ink-faint: #8a8a85;
  --accent-ink: #ff8a4c;
  --danger: #f47c7c;
  --danger-wash: #2a1212;
  --success: #7fcf9f;
  --field: rgba(255,255,255,.06);
  --focus-ring: var(--accent);
${dark}  color-scheme: dark;
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme])) {
    --canvas: #0b0b0b;
    --surface: #121212;
    --ink: #f5f5f3;
    --ink-muted: #a8a8a3;
    --ink-faint: #8a8a85;
    --accent-ink: #ff8a4c;
    --danger: #f47c7c;
    --danger-wash: #2a1212;
    --success: #7fcf9f;
    --field: rgba(255,255,255,.06);
    --focus-ring: var(--accent);
${dark.replace(/^/gm, "  ").trimEnd() + (dark ? "\n" : "")}    color-scheme: dark;
  }
}
`;

/** Reset, page column and brand row. Every gateway page uses them. */
const BASE_STYLE = `* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { min-height: 100%; }
body { font-family: var(--font); background: var(--canvas); color: var(--ink); -webkit-font-smoothing: antialiased; }
main { min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; padding: min(16vh, 140px) 24px 48px; background: var(--canvas); color: var(--ink); }
.col { width: 100%; max-width: 380px; overflow-wrap: anywhere; }
.brand { display: flex; align-items: center; gap: 10px; margin: 0 0 28px; font: 600 16px/22px var(--font); }
.brand img { display: block; width: 28px; height: 28px; object-fit: contain; flex: none; }
.brand img.custom { width: 36px; height: 36px; border-radius: 9px; }
`;

const PHONE_MAIN_STYLE = "main { padding: 56px 20px 32px; }";

const PAGE_STYLE = `${tokenStyle()}${BASE_STYLE}h1 { margin: 0 0 24px; font: 600 24px/30px var(--font); letter-spacing: -0.01em; color: var(--ink); }
.lead { margin: -12px 0 0; font: 400 15px/23px var(--font); color: var(--ink); }
.lead--icon { display: flex; gap: 8px; align-items: flex-start; }
.lead--icon svg { width: 17px; height: 17px; margin-top: 3px; flex: none; color: var(--ink-faint); }
.lead--ok svg { color: var(--success); }
.lead strong, .body strong { font-weight: 600; }
.meta { margin: 4px 0 0; font: 400 13px/18px var(--font); color: var(--ink-faint); }
.body { margin: 16px 0 0; font: 400 14px/21px var(--font); color: var(--ink-muted); }
.notice { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border-radius: var(--r-lg); background: var(--danger-wash); color: var(--ink); font: 400 14px/20px var(--font); }
.notice svg { width: 16px; height: 16px; margin-top: 2px; flex: none; color: var(--danger); }
.notice span { min-width: 0; }
.btn { display: flex; align-items: center; justify-content: center; width: 100%; height: 44px; margin: 20px 0 0; padding: 0 18px; border: 0; border-radius: var(--r-md); background: var(--primary); color: var(--on-ink); font: 500 14px/20px var(--font); text-align: center; text-decoration: none; cursor: pointer; }
.btn:hover { background: color-mix(in srgb, var(--primary) 85%, var(--on-ink)); }
.btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.form { display: flex; flex-direction: column; gap: 14px; margin-top: 20px; }
.form .btn { margin-top: 0; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field .label { color: var(--ink); font: 500 13px/18px var(--font); }
.field .input { width: 100%; height: 40px; padding: 0 12px; border: 0; border-radius: var(--r-md); background: var(--field); color: var(--ink); font: 400 15px/20px var(--font); box-shadow: inset 0 0 0 1px transparent; }
.field .input:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--accent-ink); }
@media (max-width: 760px) {
  ${PHONE_MAIN_STYLE}
  .field .input { font-size: 16px; }
}
`;

/** The one inline style of a return page, exactly as it stands between the style tags. A CSP allows it by hash. */
export const RETURN_PAGE_STYLE = `${tokenStyle(
  "  --raised: #ffffff;\n  --line-control: rgba(11,11,11,.14);\n",
  "  --raised: #1a1a1a;\n  --line-control: rgba(255,255,255,.14);\n",
)}${BASE_STYLE}body { font-size: 15px; line-height: 23px; }
.brand svg { display: block; width: 28px; height: 28px; flex: none; fill: #e85f14; }
@media (prefers-color-scheme: dark) { .brand svg { fill: #f2681c; } }
h1 { margin: 0 0 12px; font: 600 24px/30px var(--font); letter-spacing: -0.01em; }
.msg { display: flex; gap: 8px; text-wrap: pretty; }
.msg svg { display: none; flex: none; width: 17px; height: 17px; margin-top: 3px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
[data-icon="ok"] .ok, [data-icon="bad"] .bad, [data-icon="off"] .off, [data-icon="wait"] .wait { display: block; }
.ok { color: var(--success); }
.bad { color: var(--danger); }
.off, .wait { color: var(--ink-faint); }
.wait { animation: spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .wait { animation-duration: 2.4s; } }
.note { margin-top: 16px; font-size: 14px; line-height: 21px; color: var(--ink-muted); }
.choices { display: grid; gap: 8px; margin-top: 24px; }
.choices a { display: flex; align-items: center; justify-content: center; height: 44px; border-radius: var(--r-md); background: var(--raised); box-shadow: inset 0 0 0 1px var(--line-control); color: var(--ink); font-weight: 500; text-decoration: none; }
.choices a:hover { box-shadow: inset 0 0 0 1px var(--ink-muted); }
.choices a:active { background: var(--canvas); }
.choices a:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
@media (max-width: 760px) {
  ${PHONE_MAIN_STYLE}
}
`;

type Branding = PageOptions["branding"];

/** The image of the brand row: the configured logo, then the configured icon. Undefined means Mage's own mark. */
const brandImage = (branding: Branding) =>
  branding?.logo ? "/api/branding/logo" : branding?.icon ? "/api/branding/apple-touch-icon" : undefined;

const customImage = (src: string, name: string) => `<img class="custom" src="${src}" alt="${name}" width="36" height="36">`;

const MAGE_MARK = `<svg viewBox="205 205 613 613" aria-hidden="true"><mask id="m" maskUnits="userSpaceOnUse" x="205" y="205" width="613" height="613"><path fill="#fff" d="M205 205h613v613H205z"/><circle fill="#000" cx="511.5" cy="646.5" r="135"/><path fill="#000" d="M437 646.5h149V763a55 55 0 0 0 55 55H382a55 55 0 0 0 55-55z"/></mask><path mask="url(#m)" d="M205 260A55 55 0 0 1 260 205L353.8 205A48 48 0 0 1 394.9 228.3L482.7 374.6A33.5 33.5 0 0 0 540.2 374.6L628.0 228.3A48 48 0 0 1 669.1 205L763 205A55 55 0 0 1 818 260L818 763A55 55 0 0 1 763 818L260 818A55 55 0 0 1 205 763Z"/><rect x="439" y="603.5" width="44" height="81" rx="22"/><rect x="540" y="603.5" width="44" height="81" rx="22"/></svg>`;

const outlineIcon = (name: string, paths: string) => `<svg class="${name}" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;

// All icons are on the page, and data-icon on main shows one, so a page script changes the icon with one attribute.
const STATE_ICONS = [
  outlineIcon("ok", `<path d="M20 6 9 17l-5-5"/>`),
  outlineIcon("bad", `<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>`),
  outlineIcon("off", `<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>`),
  outlineIcon("wait", `<path d="M21 12a9 9 0 1 1-6.2-8.6"/>`),
].join("");

export interface ReturnPageOptions {
  branding?: Branding;
  icon: "ok" | "bad" | "off" | "wait" | "none";
  heading: string;
  message: string;
  note?: string;
  choices?: Array<{ label: string; href: string }>;
  /** Fixed script text for the end of the page. It is not escaped, so it never holds a value from a request. */
  script?: string;
}

/**
 * The page the browser shows at the end of a sign-in or a connection. All text is escaped.
 * It follows the system theme only. `main#page` holds `data-icon` and `data-platform-name` for a page script.
 */
export function renderReturnPage(options: ReturnPageOptions): string {
  const name = escapeHtml(platformName(options.branding));
  const heading = escapeHtml(options.heading);
  const custom = brandImage(options.branding);
  const note = options.note ? `<p class="note">${escapeHtml(options.note)}</p>` : "";
  const choices = options.choices?.length
    ? `<div class="choices">${options.choices.map(({ label, href }) => `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`).join("")}</div>`
    : "";
  const script = options.script ? `<script>${options.script}</script>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><title>${heading} · ${name}</title><style>${RETURN_PAGE_STYLE}</style></head><body><main id="page" data-icon="${options.icon}" data-platform-name="${name}"><div class="col"><div class="brand">${custom ? customImage(custom, name) : MAGE_MARK}<span>${name}</span></div><h1 id="title">${heading}</h1><p class="msg" role="status">${STATE_ICONS}<span id="message">${escapeHtml(options.message)}</span></p>${note}${choices}</div></main>${script}</body></html>`;
}

export function renderPage(options: PageOptions): string {
  const name = escapeHtml(platformName(options.branding));
  const surface = escapeHtml(options.surface);
  const theme = parseThemeCookie(options.cookie);
  const themeAttribute = theme ? ` data-theme="${theme}"` : "";
  // A configured logo or icon keeps its rounded tile. Mage's own mark is transparent and cropped tight.
  const custom = brandImage(options.branding);
  const logo = custom
    ? customImage(custom, name)
    : `<img src="/api/branding/default/mark.png" alt="${name}" width="28" height="28">`;
  return `<!doctype html><html lang="en"${themeAttribute}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect ${surface} to ${name}</title><style>${PAGE_STYLE}</style><link rel="stylesheet" href="/api/theme.css"></head><body><main><div class="col"><div class="brand">${logo}<span>${name}</span></div><h1>Connect ${surface} to ${name}</h1>${options.content}</div></main></body></html>`;
}
