import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RETURN_PAGE_STYLE, renderPage, renderReturnPage } from "./page.js";

function readTokens(css: string, selector: string) {
  const block = css.split(selector + " {")[1]?.split("}")[0] ?? "";
  return Object.fromEntries(
    Array.from(block.matchAll(/(--[\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value.trim()]),
  );
}

describe("shared gateway page", () => {
  const canonical = readFileSync(new URL("../../../docs/design/tokens.css", import.meta.url), "utf8");
  const light = readTokens(canonical, ":root");
  const dark = readTokens(canonical, '[data-theme="dark"]');

  it("declares only design tokens with the canonical values in light and dark", () => {
    const html = renderPage({ surface: "Slack", branding: undefined, cookie: null, content: "<p class=\"lead\">Test</p>" });
    const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
    const declaredLight = readTokens(style, ":root");
    const declaredDark = readTokens(style, '[data-theme="dark"]');
    const declaredSystemDark = readTokens(style, ":root:where(:not([data-theme]))");

    expect(Object.keys(declaredLight)).not.toHaveLength(0);
    expect(Object.keys(declaredDark)).not.toHaveLength(0);
    for (const [name, value] of Object.entries(declaredLight)) {
      expect(light[name], `light token ${name}`).toBe(value);
    }
    for (const [name, value] of Object.entries(declaredDark)) {
      expect(dark[name], `dark token ${name}`).toBe(value);
    }
    for (const [name, value] of Object.entries(declaredSystemDark)) {
      expect(dark[name], `system dark token ${name}`).toBe(value);
    }
    expect(declaredSystemDark).toEqual(declaredDark);
  });

  it.each([
    ["Mage's mark without branding", undefined, '<img src="/api/branding/default/mark.png" alt="Mage" width="28" height="28">'],
    ["the configured icon", { icon: "icon.png" }, '<img class="custom" src="/api/branding/apple-touch-icon" alt="Mage" width="36" height="36">'],
    ["the configured logo before the icon", { logo: "logo.svg", icon: "icon.png" }, '<img class="custom" src="/api/branding/logo" alt="Mage" width="36" height="36">'],
  ])("shows %s", (_label, branding, image) => {
    expect(renderPage({ surface: "Slack", branding, cookie: null, content: "" })).toContain(image);
  });
});

describe("gateway return page", () => {
  it.each(["ok", "bad", "off", "wait", "none"] as const)("selects the %s icon and titles the page", (icon) => {
    const html = renderReturnPage({ icon, heading: "Connected", message: "Connected as sam@example.com." });
    expect(html).toContain(`data-icon="${icon}"`);
    expect(html).toContain("<title>Connected · Mage</title>");
    expect(html).toContain('<h1 id="title">Connected</h1>');
    expect(html).toContain('<span id="message">Connected as sam@example.com.</span>');
    expect(html).toContain('role="status"');
  });

  it("shows a note and choices only when given", () => {
    const plain = renderReturnPage({ icon: "none", heading: "H", message: "M" });
    expect(plain).not.toContain('class="note"');
    expect(plain).not.toContain('class="choices"');
    const full = renderReturnPage({ icon: "none", heading: "H", message: "M", note: "N", choices: [{ label: "Just me", href: "/a?x=1&scope=personal" }, { label: "Whole team", href: "/a?scope=team" }] });
    expect(full).toContain('<p class="note">N</p>');
    expect(full).toContain('<a href="/a?x=1&amp;scope=personal">Just me</a><a href="/a?scope=team">Whole team</a>');
  });

  it("escapes all text", () => {
    const evil = '"><img src=x>';
    const escaped = "&quot;&gt;&lt;img src=x&gt;";
    const html = renderReturnPage({ branding: { name: evil }, icon: "bad", heading: evil, message: evil, note: evil, choices: [{ label: evil, href: evil }] });
    expect(html).not.toContain("<img");
    expect(html).toContain(`<h1 id="title">${escaped}</h1>`);
    expect(html).toContain(`<span id="message">${escaped}</span>`);
    expect(html).toContain(`<p class="note">${escaped}</p>`);
    expect(html).toContain(`<a href="${escaped}">${escaped}</a>`);
    expect(html).toContain(`<span>${escaped}</span>`);
  });

  it.each([
    ["the configured logo before the icon", { logo: "logo.svg", icon: "icon.png" }, '<img class="custom" src="/api/branding/logo" alt="Mage" width="36" height="36">'],
    ["the configured icon", { icon: "icon.png" }, '<img class="custom" src="/api/branding/apple-touch-icon" alt="Mage" width="36" height="36">'],
  ])("shows %s", (_label, branding, image) => {
    const html = renderReturnPage({ branding, icon: "ok", heading: "H", message: "M" });
    expect(html).toContain(image);
    expect(html).not.toContain("<mask");
  });

  it("shows the inline Mage mark without branding and loads nothing", () => {
    const html = renderReturnPage({ icon: "ok", heading: "H", message: "M" });
    expect(html).toContain('<div class="brand"><svg viewBox="205 205 613 613"');
    expect(html).not.toMatch(/<img|<link|https?:\/\/| style=/);
  });

  it("follows the system theme with canonical design tokens", () => {
    const canonical = readFileSync(new URL("../../../docs/design/tokens.css", import.meta.url), "utf8");
    const light = readTokens(canonical, ":root");
    const dark = readTokens(canonical, '[data-theme="dark"]');
    const html = renderReturnPage({ icon: "ok", heading: "H", message: "M" });
    expect(html).toContain(`<style>${RETURN_PAGE_STYLE}</style>`);
    expect(html).not.toContain("theme.css");
    const merged = (css: string, selector: string) =>
      Object.fromEntries(css.split(selector + " {").slice(1).flatMap((part) => Array.from(part.split("}")[0].matchAll(/(--[\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value.trim()])));
    const declaredLight = merged(RETURN_PAGE_STYLE, ":root");
    const declaredDark = merged(RETURN_PAGE_STYLE, ":root:where(:not([data-theme]))");
    for (const name of ["--raised", "--line-control", "--success", "--danger"]) {
      expect(declaredLight, name).toHaveProperty(name);
      expect(declaredDark, name).toHaveProperty(name);
    }
    for (const [name, value] of Object.entries(declaredLight)) expect(light[name], `light ${name}`).toBe(value);
    for (const [name, value] of Object.entries(declaredDark)) expect(dark[name], `dark ${name}`).toBe(value);
    expect(RETURN_PAGE_STYLE).toContain("@media (prefers-color-scheme: dark)");
  });
});
