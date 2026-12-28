// @vitest-environment jsdom

import DOMPurify from "dompurify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetCapabilitiesForTests, setCapabilitiesForTests } from "./capabilities";
import { renderMarkdown, renderMarkdownBlocks, renderMarkdownCached } from "./markdown";

describe("renderMarkdown", () => {
  it("renders links with stripped or empty destinations as plain text", () => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown([
      "[doc.md](file:///Users/example/doc.md)",
      "[bad](javascript:alert(1))",
      "[editor](vscode://file/x)",
      "[empty]()",
    ].join(" "));

    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent?.trim()).toBe("doc.md bad editor empty");
  });

  it("preserves allowed destinations and their new-tab targets", () => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown([
      "[Secure](https://example.test/secure)",
      "[Web](http://example.test/web)",
      "[Email](mailto:contact@example.test)",
      "[Attachment](/api/media/download/chart.png)",
    ].join(" "));

    expect(Array.from(container.querySelectorAll("a"), (link) => [
      link.getAttribute("href"),
      link.getAttribute("target"),
    ])).toEqual([
      ["https://example.test/secure", "_blank"],
      ["http://example.test/web", "_blank"],
      ["mailto:contact@example.test", "_blank"],
      ["/api/media/download/chart.png", "_blank"],
    ]);
  });

  it("keeps literal link labels, titles and destinations in their DOM fields", () => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown(
      '[<b>Orchard</b>](https://example.invalid/path?fruit=pear&size=small "A \\"small\\" orchard")',
    );
    const link = container.querySelector("a");

    expect(link?.textContent).toBe("<b>Orchard</b>");
    expect(link?.querySelector("b")).toBeNull();
    expect(link?.getAttribute("title")).toBe('A "small" orchard');
    expect(link?.getAttribute("href")).toBe("https://example.invalid/path?fruit=pear&size=small");
  });

  it("preserves image attributes and treats filename fallbacks as text", () => {
    const container = document.createElement("div");
    const source = '![**Small** "pear"](/small%20pear.png "A \\"small\\" pear")';
    container.innerHTML = renderMarkdown(source);
    const image = container.querySelector("img");
    expect(image?.getAttribute("alt")).toBe('Small "pear"');
    expect(image?.getAttribute("title")).toBe('A "small" pear');
    expect(image?.getAttribute("src")).toBe("/small%20pear.png");

    const filename = "%3Cb%3Epear%3C%2Fb%3E.png";
    const emptyAlt = `![](/${filename} "A \\"small\\" pear")`;
    container.innerHTML = renderMarkdown(emptyAlt, {
      rewriteHref: () => '/assets/pear.png?size="small"&color=green',
    });
    const link = container.querySelector("a");
    expect(link?.textContent).toBe("<b>pear</b>.png");
    expect(link?.getAttribute("href")).toBe('/assets/pear.png?size="small"&color=green');
    expect(link?.getAttribute("title")).toBe('A "small" pear');

    container.innerHTML = renderMarkdown(`${emptyAlt} [](/api/media/download/${filename})`, { filesAsText: true });
    expect(container.querySelector("a, img, b")).toBeNull();
    expect(container.textContent?.trim()).toBe("<b>pear</b>.png <b>pear</b>.png");
  });

  it("preserves Markdown character references in links and images", () => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown([
      '[R&amp;D](https://example.invalid/?p=1&amp;q=2 "R&amp;D")',
      '![R&amp;D](/plot.png?p=1&amp;q=2 "R&amp;D")',
    ].join(" "));
    const link = container.querySelector("a");
    expect(link?.textContent).toBe("R&D");
    expect(link?.getAttribute("title")).toBe("R&D");
    expect(link?.getAttribute("href")).toBe("https://example.invalid/?p=1&q=2");
    const image = container.querySelector("img");
    expect(image?.getAttribute("alt")).toBe("R&D");
    expect(image?.getAttribute("title")).toBe("R&D");
    expect(image?.getAttribute("src")).toBe("/plot.png?p=1&q=2");

    container.innerHTML = renderMarkdown([
      "[Plot](https://example.invalid/?p=1&amp;q=2)",
      "![](/plot.png?p=1&amp;q=2)",
    ].join(" "), { rewriteHref: (href) => href });
    expect([...container.querySelectorAll("a")].map((anchor) => anchor.getAttribute("href"))).toEqual([
      "https://example.invalid/?p=1&q=2",
      "/plot.png?p=1&q=2",
    ]);
  });

  it.each([undefined, { filesAsText: true }])(
    "renders external images as text with options %o",
    (options) => {
      const container = document.createElement("div");
      container.innerHTML = renderMarkdown([
        "![**R&amp;D**](https://example.test/figures/small.png)",
        "![](//example.test/figures/small%20pear.png?size=2)",
        "![Reference image][figure]",
        "",
        "[figure]: https://example.test/figure.png",
      ].join("\n"), options);
      expect(container.querySelector("img, a, strong")).toBeNull();
      expect(container.textContent).toContain("R&D");
      expect(container.textContent).toContain("small pear.png");
      expect(container.textContent).toContain("Reference image");
    },
  );

  it("uses clickable filenames for attachments in rewrite mode", () => {
    const container = document.createElement("div");
    const markdown = "![Attachment](/api/media/download/chart.png) ![](https://example.test/photo.png)";
    container.innerHTML = renderMarkdown(markdown, { filesAsText: true });
    expect(container.querySelector("img, a")).toBeNull();
    expect(container.textContent?.trim()).toBe("Attachment photo.png");

    container.innerHTML = renderMarkdown(markdown, { rewriteHref: (href) => href });
    expect(container.querySelector("img")).toBeNull();
    expect(Array.from(container.querySelectorAll("a"), (link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["chart.png", "/api/media/download/chart.png"],
      ["photo.png", "https://example.test/photo.png"],
    ]);
  });

  it("keeps relative and absolute same-origin images inline", () => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown(`![Relative](plot.png) ![Absolute](${location.origin}/plot.png)`);
    expect([...container.querySelectorAll("img")].map((image) => image.src)).toEqual([
      `${location.origin}/plot.png`, `${location.origin}/plot.png`,
    ]);
  });

  it("displays raw image markup literally", () => {
    const container = document.createElement("div");
    const text = '<picture><source srcset="https://example.test/large.png"><img src="/small.png"></picture>';
    container.innerHTML = renderMarkdown(text);
    expect(container.querySelector("picture, source, img")).toBeNull();
    expect(container.textContent?.trim()).toBe(text);
  });

  it("renders a media-download destination expressed with Markdown references as text", () => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown("[Orchard map](/api/media&#47;download/map.pdf)", { filesAsText: true });

    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent?.trim()).toBe("Orchard map");
  });

  it("renders raw HTML from agent text literally without truncating later content", () => {
    const html = renderMarkdown(
      "Format: **<title>** · <source> · one line why it matters.\nEverything after this line remains visible."
    );
    const container = document.createElement("div");
    container.innerHTML = html;

    expect(container.querySelector("title")).toBeNull();
    expect(container.textContent).toContain("<title>");
    expect(container.textContent).toContain("Everything after this line remains visible.");
  });

  it("does not render executable raw HTML", () => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdown('<script>alert("xss")</script>');

    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain('<script>alert("xss")</script>');
  });
});

describe("rendered markdown cache", () => {
  it("parses the same text and options once", () => {
    const sanitize = vi.spyOn(DOMPurify, "sanitize");
    const text = "Cached **once** " + Date.now();
    const first = renderMarkdownCached(text, { copyCode: true });
    expect(renderMarkdownCached(text, { copyCode: true })).toBe(first);
    expect(sanitize).toHaveBeenCalledTimes(1);
    expect(first).toBe(renderMarkdown(text, { copyCode: true }));
    renderMarkdownCached(text, { filesAsText: true });
    expect(sanitize).toHaveBeenCalledTimes(3);
    sanitize.mockRestore();
  });

  it("does not sanitize when no block changed", () => {
    const blocks = renderMarkdownBlocks("One\n\nTwo");
    const sanitize = vi.spyOn(DOMPurify, "sanitize");
    expect(renderMarkdownBlocks("One\n\nTwo\n", undefined, blocks).map(({ html }) => html)).toEqual(blocks.map(({ html }) => html));
    expect(sanitize).not.toHaveBeenCalled();
    sanitize.mockRestore();
  });
});

describe("dashboard links in chat text", () => {
  const id = "AbCdEfGhIjKlMnOpQrStUvWxYz01-_45";
  const links = (markdown: string) => {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdownCached(markdown);
    return Array.from(container.querySelectorAll("a"), (link) => [link.getAttribute("href"), link.textContent]);
  };

  afterEach(() => resetCapabilitiesForTests());

  it("open on the present address on a device, with the same label", () => {
    setCapabilitiesForTests({ remoteAccess: "device" });

    expect(links(`[Report](http://localhost:3000/d/${id}?region=eu&year=2026#totals)`))
      .toEqual([[`/d/${id}?region=eu&year=2026#totals`, "Report"]]);
    for (const host of ["127.0.0.1:4000", "[::1]:5173", "localhost"]) {
      expect(links(`<http://${host}/d/${id}>`)).toEqual([[`/d/${id}`, `http://${host}/d/${id}`]]);
    }
  });

  it.each([
    `http://localhost:3000/d/${id}/embed`,
    `http://localhost:3000/d/${id.slice(1)}`,
    `http://localhost:5173/app`,
    `https://example.test/d/${id}`,
    `http://localhost.example.test/d/${id}`,
  ])("leave another link as it is on a device: %s", (href) => {
    setCapabilitiesForTests({ remoteAccess: "device" });

    expect(links(`[x](${href})`)).toEqual([[href, "x"]]);
  });

  it.each(["computer", undefined] as const)("stay as written away from a device (%s)", (remoteAccess) => {
    setCapabilitiesForTests({ remoteAccess });

    expect(links(`[x](http://localhost:3000/d/${id})`)).toEqual([[`http://localhost:3000/d/${id}`, "x"]]);
  });
});
