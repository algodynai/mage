import { marked, type MarkedOptions, type Token, type Tokens } from "marked";
import DOMPurify from "dompurify";
import { isLoopbackName } from "@mage/shared/browser";
import { capabilities } from "./capabilities";

type RenderMarkdownOptions = {
  copyCode?: boolean;
  filesAsText?: boolean;
  preserveCodeWhitespace?: boolean;
  breaks?: boolean;
  stripFrontmatter?: boolean;
  stripFirstHeading?: boolean;
  rewriteHref?: (href: string) => string | null;
  /** `renderMarkdownBlocks` gives a top-level `openui-lang` fence as `visual`, not as markup. */
  visualFences?: boolean;
  /** `renderMarkdownBlocks` gives the source text of each block as `raw`. */
  keepRaw?: boolean;
};

function normalizeHref(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") return raw;
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    for (const key of ["href", "url", "src", "link", "raw"]) {
      const value = obj[key];
      if (typeof value === "string") return value;
    }
  }
  return String(raw);
}

function escapeHtml(text: string, preserveReferences = false): string {
  return text
    .replace(preserveReferences ? /&(?!(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi : /&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function titleAttribute(title: string | null | undefined): string {
  return title ? ` title="${escapeHtml(title, true)}"` : "";
}

function linkHtml(escapedHref: string, title: string | null | undefined, escapedLabel: string): string {
  return `<a href="${escapedHref}"${titleAttribute(title)} target="_blank" rel="noopener noreferrer">${escapedLabel}</a>`;
}

/**
 * An agent writes a dashboard link with the address of the computer, which a signed-in device cannot open.
 * There the same page is on the present address.
 */
function onThisDevice(href: string): string | null {
  if (capabilities.remoteAccess !== "device" || !URL.canParse(href)) return null;
  const url = new URL(href);
  if (!/^https?:$/.test(url.protocol) || !isLoopbackName(url.hostname) || !/^\/d\/[A-Za-z0-9_-]{32}$/.test(url.pathname)) return null;
  return url.pathname + url.search + url.hash;
}

function getFilenameFromHref(raw: string): string {
  const cleaned = raw.split(/[?#]/)[0] ?? "";
  const last = cleaned.split("/").filter(Boolean).pop() ?? cleaned;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function isSameOriginImage(src: string): boolean {
  if (!src.trim()) return false;
  try {
    const url = new URL(src, document.baseURI);
    return (url.protocol === "http:" || url.protocol === "https:") && url.origin === window.location.origin;
  } catch {
    return false;
  }
}

function isMediaDownload(href: string): boolean {
  try {
    return /\/api\/media\/download(?:\/|$)/.test(decodeURIComponent(new URL(href, "https://shared.invalid").pathname));
  } catch {
    return false;
  }
}

function markdownHref(href: string): string {
  if (!href.includes("&")) return href;
  const decoder = document.createElement("textarea");
  decoder.innerHTML = escapeHtml(href, true);
  return decoder.value;
}

function stripMarkdownMeta(
  content: string,
  options?: Pick<RenderMarkdownOptions, "stripFrontmatter" | "stripFirstHeading">
): string {
  let next = content;
  if (options?.stripFrontmatter) {
    next = next.replace(/^\s*---[\s\S]*?\n---\s*\n?/, "");
  }
  if (options?.stripFirstHeading) {
    next = next.replace(/^\s*#\s+.+\n+/, "");
  }
  return next;
}

function markedOptions(options?: RenderMarkdownOptions): MarkedOptions & { async: false } {
  const renderer = new marked.Renderer();

  renderer.html = ({ text }: Tokens.HTML | Tokens.Tag) => escapeHtml(text);

  if (options?.copyCode || options?.preserveCodeWhitespace) {
    renderer.code = ({ text, raw }: Tokens.Code) => {
      const opening = raw.match(/^ {0,3}(`{3,}|~{3,})[^\n]*\n/);
      if (opening) {
        const body = raw.slice(opening[0].length);
        const fence = opening[1];
        const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*(?:\\n)?$`, "m").exec(body);
        text = closing ? body.slice(0, closing.index) : body;
      }
      const code = `<pre><code>${escapeHtml(text)}</code></pre>`;
      return options.copyCode
        ? `<div class="chat-code-block"><button type="button" class="copy-button" aria-label="Copy code" title="Copy code" data-copy-code="${escapeHtml(JSON.stringify(text))}"><span aria-live="polite">⧉</span></button>${code}</div>`
        : code;
    };
  }

  renderer.link = ({ href, title, text }: Tokens.Link) => {
    const rawHref = normalizeHref(href) ?? "";
    const destination = markdownHref(rawHref);
    if (options?.filesAsText && isMediaDownload(destination)) return escapeHtml(text || getFilenameFromHref(destination));
    const local = onThisDevice(destination);
    const rewrittenHref = local ?? options?.rewriteHref?.(rawHref) ?? rawHref;
    const escapedLabel = text.trim()
      ? escapeHtml(text, true)
      : escapeHtml(getFilenameFromHref(destination || rewrittenHref || ""));
    return linkHtml(escapeHtml(rewrittenHref === rawHref ? destination : rewrittenHref), title, escapedLabel);
  };

  renderer.image = function ({ href, text, title, tokens }: Tokens.Image) {
    const rawHref = normalizeHref(href) ?? "";
    const destination = markdownHref(rawHref);
    const alt = escapeHtml(tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : text, true);
    const filename = escapeHtml(getFilenameFromHref(destination));
    const label = alt.trim() ? alt : filename;
    if (options?.filesAsText) return label;
    const rewrittenHref = options?.rewriteHref?.(rawHref) ?? rawHref;
    const resolvedHref = rewrittenHref === rawHref ? destination : rewrittenHref;
    if (options?.rewriteHref) return linkHtml(escapeHtml(resolvedHref), title, filename);

    let src: string;
    try {
      // Match Marked's URL encoding without double-encoding existing percent escapes.
      src = encodeURI(resolvedHref).replace(/%25/g, "%");
    } catch {
      return label;
    }
    if (!isSameOriginImage(resolvedHref) || !isSameOriginImage(src)) return label;
    return `<img src="${escapeHtml(src)}" alt="${alt}"${titleAttribute(title)}>`;
  };

  return { ...marked.defaults, breaks: options?.breaks ?? true, async: false, renderer };
}

function sanitizeHtml(html: string): HTMLTemplateElement {
  const template = document.createElement("template");
  template.content.append(DOMPurify.sanitize(html, {
    ADD_ATTR: ["target", "rel"],
    FORBID_ATTR: ["srcset"],
    FORBID_TAGS: ["picture", "source"],
    RETURN_DOM_FRAGMENT: true,
  }));
  for (const image of template.content.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    if (!isSameOriginImage(src)) image.replaceWith(image.alt.trim() || getFilenameFromHref(src));
  }
  for (const link of template.content.querySelectorAll("a")) {
    if (!link.getAttribute("href")?.trim()) link.replaceWith(...link.childNodes);
  }
  return template;
}

export function renderMarkdown(content: string, options?: RenderMarkdownOptions): string {
  return sanitizeHtml(marked.parse(stripMarkdownMeta(content, options), markedOptions(options))).innerHTML;
}

const RENDERED_LIMIT = 4_000_000;
const rendered = new Map<string, string>();
let renderedSize = 0;

/** Keeps the result, so that a message seen before costs nothing when its chat opens again. */
export function renderMarkdownCached(content: string, options?: Omit<RenderMarkdownOptions, "rewriteHref">): string {
  const key = JSON.stringify({ ...options, remoteAccess: capabilities.remoteAccess }) + content;
  const known = rendered.get(key);
  const html = known ?? renderMarkdown(content, options);
  rendered.delete(key);
  rendered.set(key, html);
  if (known === undefined) renderedSize += key.length + html.length;
  for (const [oldest, value] of rendered) {
    if (renderedSize <= RENDERED_LIMIT) break;
    rendered.delete(oldest);
    renderedSize -= oldest.length + value.length;
  }
  return html;
}

/** The source of one drawn block. `closed` says that the closing fence is there. */
export type VisualSource = { code: string; closed: boolean };

export type MarkdownBlock = { source: string; html: string; visual?: VisualSource; raw?: string };

function visualSource(token: Token): VisualSource | undefined {
  if (token.type !== "code" || token.lang?.trim().split(/\s+/)[0] !== "openui-lang") return;
  const opening = token.raw.match(/^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n|$)/);
  if (!opening) return;
  const body = token.raw.slice(opening[0].length);
  const fence = opening[1];
  const closing = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`, "m").exec(body);
  // A cut closing fence is not source of the block.
  return closing ? { code: body.slice(0, closing.index), closed: true }
    : { code: body.replace(/(^|\n) {0,3}[`~]+[ \t]*$/, "$1"), closed: false };
}

/**
 * One entry per top-level block. The full text is parsed every time, because a later line can change an earlier block
 * (a reference link, a loose list). Only the slow part, sanitizing, is skipped for a block with the same markup.
 * This is safe because the renderer escapes raw HTML: each block is complete markup.
 */
export function renderMarkdownBlocks(content: string, options?: RenderMarkdownOptions, previous: MarkdownBlock[] = []): MarkdownBlock[] {
  const settings = markedOptions(options);
  const blocks = marked.lexer(stripMarkdownMeta(content, options), settings).map((token, index): MarkdownBlock => {
    const visual = options?.visualFences ? visualSource(token) : undefined;
    if (visual) return { source: "", html: "", visual };
    const raw = options?.keepRaw ? token.raw : undefined;
    const source = marked.parser([token], settings);
    const held = previous[index];
    return held && !held.visual && held.source === source && held.raw === raw ? held : { source, html: "", raw };
  });
  const changed = blocks.filter((block, index) => block !== previous[index] && block.source);
  if (!changed.length) return blocks;
  // One call for all changed blocks: each call has a high fixed cost.
  const clean = sanitizeHtml(changed.map(({ source }) => `<div>${source}</div>`).join("")).content.children;
  changed.forEach((block, index) => { block.html = clean[index].innerHTML; });
  return blocks;
}
