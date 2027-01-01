/** The page of a `Mockup`: the start part that Mage writes, then the HTML of the agent. */

/** The Mage variables that the page gets with their present values. */
const VARIABLES = [
  "--canvas", "--surface", "--sunken", "--selected", "--line", "--line-control", "--ink", "--ink-muted", "--ink-faint",
  "--on-ink", "--accent", "--on-accent", "--accent-ink", "--accent-wash", "--danger", "--danger-wash", "--warning",
  "--warning-wash", "--success", "--success-wash", "--font", "--mono", "--r-xs", "--r-sm", "--r-md", "--r-lg", "--r-full",
];

/**
 * In Chrome and in the desktop app a blocked navigation replaces the page with an error page, so no link and no form
 * navigates. A link to a place in the page scrolls to it: in a `srcdoc` page, "#name" is an address of the embedder.
 * The guard listens first, so a handler of the agent cannot keep an event from it.
 */
const GUARD = `addEventListener("click", function (event) {
  var link = event.composedPath().find(function (node) { return /^(a|area)$/i.test(node.nodeName); });
  var href = link && (link.getAttribute("href") ?? link.getAttribute("xlink:href"));
  if (href == null) return;
  event.preventDefault();
  if (!/^#./.test(href)) return;
  var name = href.slice(1);
  try { name = decodeURIComponent(name); } catch (error) {}
  (document.getElementById(name) || document.getElementsByName(name)[0])?.scrollIntoView();
}, true);
addEventListener("submit", function (event) { event.preventDefault(); }, true);`;

/**
 * The height goes out at `load` and after each change of size: Chrome runs no `ResizeObserver` in a frame that is not
 * on the screen. A page that is higher than its frame gives its scroll height.
 */
const REPORT = `addEventListener("load", function () {
  var root = document.documentElement;
  function tell() {
    parent.postMessage(Math.ceil(root.scrollHeight > innerHeight ? root.scrollHeight : root.getBoundingClientRect().height), "*");
  }
  tell();
  var observer = new ResizeObserver(tell);
  observer.observe(root);
  if (document.body) observer.observe(document.body);
});`;

/** The start part, with the theme that Mage shows now. */
export function mockupStart(): string {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const scheme = style.colorScheme || "light";
  const values = VARIABLES.map((name) => `${name}:${style.getPropertyValue(name).trim()}`).filter((value) => !value.endsWith(":"));
  return `<!doctype html><html lang="${root.lang || "en"}"><meta charset="utf-8">`
    + `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="${scheme}">`
    + `<title>Mockup</title><style>:root{${[`color-scheme:${scheme}`, ...values].join(";")}}`
    + "*{box-sizing:border-box}html{background:var(--surface)}"
    + "body{margin:0;background:none!important;color:var(--ink);font:13px/18px var(--font);overflow-wrap:break-word}</style>"
    + `<script>${GUARD}\n${REPORT}</script>`;
}
