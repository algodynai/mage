import { expect, it } from "vitest";
import { defaultModel, type Model } from "./api";

const row = (name: string, source: Model["source"], isDefault: boolean): Model => ({
  provider: "anthropic", model: name, name, source, credentialType: "api_key", default: isDefault, ready: true, free: false,
});

it("picks the default row of the highest-ranked source: owned, then others, then environment", () => {
  const models = [row("env", "environment", true), row("pi", "pi", true), row("mine", "owned", true), row("plain", "owned", false)];
  expect(defaultModel(models)?.model).toBe("mine");
  expect(defaultModel(models.filter((m) => m.source !== "owned"))?.model).toBe("pi");
  expect(defaultModel(models.filter((m) => m.source === "environment"))?.model).toBe("env");
});

it("breaks a tie by list order", () => {
  expect(defaultModel([row("listed-first", "owned", true), row("listed-second", "owned", true)])?.model).toBe("listed-first");
});

it("returns nothing when no row is flagged default", () => {
  expect(defaultModel([row("a", "owned", false), row("b", "pi", false)])).toBeUndefined();
  expect(defaultModel([])).toBeUndefined();
});
