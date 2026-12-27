import DOMPurify from "dompurify";

// What Mammoth produces. No style, class, id or href: the result is shown in the app page itself.
const TAGS = ["h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "th", "td",
  "strong", "b", "em", "i", "u", "s", "sup", "sub", "pre", "code", "blockquote", "img", "a"];

/** Makes untrusted Word HTML safe to put in the page: inert links, and images only from embedded `data:` addresses. */
export function sanitizeWordHtml(html: string): string {
  const template = document.createElement("template");
  template.content.append(DOMPurify.sanitize(html, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ["src", "alt", "colspan", "rowspan"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  }));
  for (const element of template.content.querySelectorAll("[src]")) {
    const src = element.getAttribute("src") ?? "";
    if (element.tagName !== "IMG" || !/^data:image\//i.test(src)) element.removeAttribute("src");
  }
  return template.innerHTML;
}
