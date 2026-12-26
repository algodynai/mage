import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderPage } from "./page.js";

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
