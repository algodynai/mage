import { describe, expect, it, vi } from "vitest";
import { buildTitle, documentTitle, sectionForPath } from "./document-title";

describe("document titles", () => {
  it("builds home titles with and without branding", () => {
    expect(documentTitle({ pathname: "/", brandingName: "Acme" })).toBe(
      "Acme"
    );
    expect(documentTitle({ pathname: "/" })).toBe("Mage");
    expect(buildTitle(["", undefined, "Acme"])).toBe("Acme — Mage");
    expect(documentTitle({ pathname: "/agents", brandingName: "  " })).toBe("Agents — Mage");
    expect(documentTitle({ pathname: "/agents", brandingName: "  Acme  " })).toBe("Agents — Acme");
  });

  it("uses the resolved chat agent name when available", () => {
    expect(
      documentTitle({
        pathname: "/chat/poms",
        agentName: "Poms",
        brandingName: "Acme",
      })
    ).toBe("Poms — Acme");
    expect(
      documentTitle({ pathname: "/chat/poms", brandingName: "Acme" })
    ).toBe("Acme");
  });

  it.each([
    ["/agents", "Agents"],
    ["/teams", "Teams"],
    ["/settings/admin/teams", "Teams"],
    ["/settings/admin/users", "Users"],
    ["/settings/skills", "Skills"],
    ["/settings/general", "Account settings"],
    ["/login", "Sign in"],
  ])("labels static route %s", (pathname, section) => {
    expect(sectionForPath(pathname)).toBe(section);
    expect(documentTitle({ pathname, brandingName: "Acme" })).toBe(
      `${section} — Acme`
    );
  });

  it("leaves extension routes without a section label", () => {
    expect(
      documentTitle({ pathname: "/extensions/mcp", brandingName: "Acme" })
    ).toBe("Acme");
  });

  it("prefixes the complete branded title in development", () => {
    expect(
      documentTitle({
        pathname: "/agents",
        brandingName: "Acme",
        devPrefix: "[DEV :3000] ",
      })
    ).toBe("[DEV :3000] Agents — Acme");
  });
});

it.each([["/chat/lead?thread=t-1", "Mage"], ["/chat/lead", "Lead — Mage"]])(
  "titles the tab of %s before the chat page is there: %s", async (address, title) => {
    vi.stubGlobal("location", new URL(address, "http://localhost"));
    vi.resetModules();
    const { chatItemTitle, documentTitle } = await import("./document-title");
    expect(documentTitle({ pathname: "/chat/lead", agentName: chatItemTitle() ?? "Lead", devPrefix: "" })).toBe(title);
    vi.unstubAllGlobals();
  });
