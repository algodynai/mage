/** Browser code shared by the file preview and the Markdown window page. */
import { marked } from "marked";
import DOMPurify from "dompurify";

/** The preview's link rules. Self-contained: the preview injects it as source text. */
export function followLinks(open: (url: string) => void) {
  const follow = (event: MouseEvent) => {
    if (event.type === "auxclick" && event.button !== 1) return;
    const link = event.target instanceof Element ? event.target.closest("a, area") : null;
    const href = link?.getAttribute("href") ?? link?.getAttribute("xlink:href");
    if (href === null || href === undefined) return;
    event.preventDefault();
    if (href.startsWith("#")) {
      try {
        const id = decodeURIComponent(href.slice(1));
        if (!id) window.scrollTo(0, 0);
        else (document.getElementById(id) || document.getElementsByName(id)[0])?.scrollIntoView();
      } catch { /* Invalid fragments do nothing. */ }
      return;
    }
    try {
      const url = new URL(href);
      if (url.protocol === "http:" || url.protocol === "https:") open(url.href);
    } catch { /* Relative and unsupported links do nothing. */ }
  };
  document.addEventListener("click", follow, true);
  // A middle click would let the browser open the link itself.
  document.addEventListener("auxclick", follow, true);
}
/** Draws Mermaid fences with Pele. Self-contained: the preview injects it as source text. */
export function mountMermaid() {
  const script = document.createElement("script");
  script.src = "https://cdn.jsdelivr.net/npm/pele@1.9.0/dist/pele.global.js";
  script.onload = () => {
    const pele = (globalThis as unknown as { pele: { mount: (element: HTMLElement, source: string, options: { zoom: boolean; onError: () => void }) => { result: unknown; destroy: () => void } } }).pele;
    for (const code of document.querySelectorAll("pre > code.language-mermaid")) {
      const pre = code.parentElement!;
      const mount = document.createElement("div");
      pre.before(mount);
      try {
        const diagram = pele.mount(mount, code.textContent || "", { zoom: false, onError: () => {} });
        const svg = mount.querySelector("svg");
        if (!diagram.result || !svg) { diagram.destroy(); mount.remove(); continue; }
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", "Mermaid diagram");
        pre.remove();
      } catch { mount.remove(); }
    }
  };
  document.head.append(script);
}
/** Sanitized HTML for untrusted Markdown. */
export function markdownBody(text: string): string {
  const template = document.createElement("template");
  template.content.append(DOMPurify.sanitize(marked.parse(text, { async: false }), {
    USE_PROFILES: { html: true, mathMl: true, svg: true, svgFilters: true },
    FORBID_ATTR: ["srcset", "style"],
    FORBID_TAGS: ["picture", "source", "style", "template"],
    RETURN_DOM_FRAGMENT: true,
  }));
  for (const image of template.content.querySelectorAll("img")) {
    const src = image.getAttribute("src") ?? "";
    // The sandboxed file preview has no local file URL; embedded images still work.
    if (/^data:image\//i.test(src)) continue;
    const filename = (src.split(/[?#]/, 1)[0] ?? "").split("/").filter(Boolean).at(-1) ?? "";
    let label = filename;
    try { label = decodeURIComponent(filename); } catch { /* Keep the original label. */ }
    image.replaceWith(image.alt.trim() || label);
  }
  // SVG resource references may point to the diagram itself or embedded images, not other files.
  for (const element of template.content.querySelectorAll("svg, svg *")) {
    if (element.localName === "a") continue;
    for (const attribute of ["href", "xlink:href"]) {
      const href = element.getAttribute(attribute)?.trim();
      if (href !== undefined && !href.startsWith("#") && !/^data:image\//i.test(href)) {
        element.removeAttribute(attribute);
      }
    }
  }
  return template.innerHTML;
}
