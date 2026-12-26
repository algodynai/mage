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

const PAGE_STYLE = `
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
  color-scheme: light;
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
  color-scheme: dark;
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
    color-scheme: dark;
  }
}
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { min-height: 100%; }
body { font-family: var(--font); background: var(--canvas); color: var(--ink); -webkit-font-smoothing: antialiased; }
main { min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; padding: min(16vh, 140px) 24px 48px; background: var(--canvas); color: var(--ink); }
.col { width: 100%; max-width: 380px; overflow-wrap: anywhere; }
.brand { display: flex; align-items: center; gap: 10px; margin: 0 0 28px; font: 600 16px/22px var(--font); }
.brand img { display: block; width: 28px; height: 28px; object-fit: contain; flex: none; }
.brand img.custom { width: 36px; height: 36px; border-radius: 9px; }
h1 { margin: 0 0 24px; font: 600 24px/30px var(--font); letter-spacing: -0.01em; color: var(--ink); }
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
  main { padding: 56px 20px 32px; }
  .field .input { font-size: 16px; }
}
`;

export function renderPage(options: PageOptions): string {
  const name = escapeHtml(platformName(options.branding));
  const surface = escapeHtml(options.surface);
  const theme = parseThemeCookie(options.cookie);
  const themeAttribute = theme ? ` data-theme="${theme}"` : "";
  // A configured logo or icon keeps its rounded tile. Mage's own mark is transparent and cropped tight.
  const custom = options.branding?.logo ? "/api/branding/logo" : options.branding?.icon ? "/api/branding/apple-touch-icon" : undefined;
  const logo = custom
    ? `<img class="custom" src="${custom}" alt="${name}" width="36" height="36">`
    : `<img src="/api/branding/default/mark.png" alt="${name}" width="28" height="28">`;
  return `<!doctype html><html lang="en"${themeAttribute}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect ${surface} to ${name}</title><style>${PAGE_STYLE}</style><link rel="stylesheet" href="/api/theme.css"></head><body><main><div class="col"><div class="brand">${logo}<span>${name}</span></div><h1>Connect ${surface} to ${name}</h1>${options.content}</div></main></body></html>`;
}
