import { describe, it, expect } from "vitest";
import { matchesUserAllowlist } from "./allowlist.js";

describe("matchesUserAllowlist", () => {
  const user = {
    id: "123456789",
    username: "testuser",
    discriminator: "1234",
  };

  it("returns false for empty allowlist", () => {
    expect(matchesUserAllowlist(user, [])).toBe(false);
    expect(matchesUserAllowlist(user, undefined)).toBe(false);
  });

  describe("ID matching", () => {
    it("matches string ID", () => {
      expect(matchesUserAllowlist(user, ["123456789"])).toBe(true);
    });

    it("matches number ID", () => {
      expect(matchesUserAllowlist(user, [123456789])).toBe(true);
    });

    it("is case insensitive", () => {
      const userWithUpperId = { id: "ABC123" };
      expect(matchesUserAllowlist(userWithUpperId, ["abc123"])).toBe(true);
    });
  });

  describe("username matching", () => {
    it("matches username", () => {
      expect(matchesUserAllowlist(user, ["testuser"])).toBe(true);
    });

    it("is case insensitive", () => {
      expect(matchesUserAllowlist(user, ["TESTUSER"])).toBe(true);
      expect(matchesUserAllowlist(user, ["TestUser"])).toBe(true);
    });
  });

  describe("tag matching (user#1234)", () => {
    it("matches user tag", () => {
      expect(matchesUserAllowlist(user, ["testuser#1234"])).toBe(true);
    });

    it("is case insensitive", () => {
      expect(matchesUserAllowlist(user, ["TESTUSER#1234"])).toBe(true);
    });

    it("does not match with wrong discriminator", () => {
      expect(matchesUserAllowlist(user, ["testuser#0000"])).toBe(false);
    });
  });

  describe("prefix stripping", () => {
    it("strips discord:/user: prefix", () => {
      expect(matchesUserAllowlist(user, ["discord:/user:123456789"])).toBe(true);
    });

    it("strips discord:/channel: prefix (even on user match)", () => {
      expect(matchesUserAllowlist(user, ["discord:/channel:123456789"])).toBe(true);
    });
  });

  it("returns false for non-matching entry", () => {
    expect(matchesUserAllowlist(user, ["999999999"])).toBe(false);
    expect(matchesUserAllowlist(user, ["otheruser"])).toBe(false);
  });
});
