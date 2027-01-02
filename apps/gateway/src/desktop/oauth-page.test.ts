import { OAUTH_PAGE_STYLE, oauthErrorHtml, oauthSuccessHtml } from "@earendil-works/pi-ai/utils/oauth-page";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

const read = (html: string) => {
  const document = new JSDOM(html).window.document;
  return {
    title: document.title,
    icon: document.querySelector("main")?.getAttribute("data-icon"),
    brand: document.querySelector(".brand")?.textContent,
    heading: document.querySelector("h1")?.textContent,
    message: document.querySelector('[role="status"]')?.textContent,
    note: document.querySelector(".note")?.textContent,
    detail: document.querySelector(".detail")?.textContent,
  };
};

it("renders a signed-in page that says Mage", () => {
  expect(read(oauthSuccessHtml("Signed in to Anthropic. You may now close this page."))).toEqual({
    title: "You’re signed in · Mage",
    icon: "ok",
    brand: "Mage",
    heading: "You’re signed in",
    message: "Signed in to Anthropic. You may now close this page.",
    note: undefined,
    detail: undefined,
  });
});

it("renders a failed sign-in with the next step and the escaped detail", () => {
  const detail = '<img src=x onerror="alert(1)"> denied';
  const html = oauthErrorHtml("Anthropic authorization failed.", detail);
  expect(read(html)).toEqual({
    title: "Sign-in failed · Mage",
    icon: "bad",
    brand: "Mage",
    heading: "Sign-in failed",
    message: "Anthropic authorization failed.",
    note: "Go back to Mage to try again.",
    detail,
  });
  expect(html).not.toContain("<img");
  expect(read(oauthErrorHtml("Missing authorization code."))).toMatchObject({ note: "Go back to Mage to try again.", detail: undefined });
});

it("follows the system theme, shows no wordmark and keeps the exported style text", () => {
  for (const html of [oauthSuccessHtml("ok"), oauthErrorHtml("no")]) {
    expect(html).toContain(`<style>${OAUTH_PAGE_STYLE}</style>`);
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(OAUTH_PAGE_STYLE).toContain("--canvas: #f7f7f5;");
    expect(OAUTH_PAGE_STYLE).toMatch(/@media \(prefers-color-scheme: dark\)[\s\S]*--canvas: #0b0b0b;/);
    expect(html).not.toMatch(/viewBox="0 0 1078 238"|https?:\/\/| style=/);
  }
});
