import { expect, it } from "vitest";
import type { QuotaLogin } from "../api/model-quota";
import { quotaTabs } from "./quota-tabs";

const now = 1800000000;
const login: QuotaLogin = {
  provider: "anthropic", accountRef: "host", plan: "max", source: "usage-endpoint",
  updatedAt: now - 60, stale: false, error: null, fiveHour: { usedPercent: 24, resetAt: now + 12540 },
  weekly: { usedPercent: 48, resetAt: now + 86400 }, monthly: null, weeklyPace: 0.8, fiveHourState: "ok",
};

it("describes a Claude login in Left mode, with an even-pace marker and reading age", () => {
  const [tab] = quotaTabs({ generatedAt: now, pollingEnabled: false, display: "left", logins: [login] }, now);
  expect(tab).toMatchObject({
    name: "Claude", flag: null, legend: true, updated: "Updated 1 min ago from the Claude usage endpoint",
    groups: [{ planLine: "Max plan · Account host", windows: [
      { label: "5-hour window", value: "76% left", percent: 76, under: "Resets in 3h 29m" },
      { label: "Weekly window", value: "52% left", marker: { percent: 40, tooltip: "Even pace: 40% left by now" },
        pace: { text: "Under even pace", warn: false } },
    ] }],
  });
});

it("orders and disambiguates logins while retaining Antigravity's model group order", () => {
  const tabs = quotaTabs({ generatedAt: now, pollingEnabled: true, logins: [
    { ...login, provider: "antigravity", accountRef: "gemini", plan: "Gemini", updatedAt: now - 86400, stale: true },
    { ...login, provider: "grok", accountRef: "cli", error: "token_error" },
    { ...login, provider: "antigravity", accountRef: "claude-gpt", plan: "Claude/GPT", source: "agy-usage", updatedAt: now - 7200 },
    { ...login, provider: "openai-codex", accountRef: "6ba70000000095b5", fiveHourState: "unknown" },
    { ...login, provider: "openai-codex", accountRef: "claude-code", stale: true },
    login,
  ] }, now);
  expect(tabs.map(({ name, flag }) => [name, flag])).toEqual([
    ["Claude", null], ["ChatGPT · 6ba7…95b5", null], ["ChatGPT · claude-code", "stale"], ["Grok", "error"], ["Antigravity", "stale"],
  ]);
  expect(tabs[4]).toMatchObject({
    groups: [{ title: "Gemini", stale: true }, { title: "Claude/GPT", stale: false }],
    legend: true,
    updated: "Updated 2 h ago from the Antigravity CLI",
  });
  expect(tabs[3]?.groups[0]).toMatchObject({
    alert: { tone: "warn", text: "Grok sign-in expired. Run `grok login` on this machine to see usage." },
    windows: [],
  });
});

it.each([
  [74, "calm", "74% used", "26% left"], [75, "warn", "75% used", "25% left"],
  [89, "warn", "89% used", "11% left"], [90, "crit", "90% used", "10% left"],
  [74.6, "calm", "75% used", "25% left"], [89.6, "warn", "90% used", "10% left"],
])("uses raw %s usage to set the tone in either display", (usedPercent, tone, used, left) => {
  for (const [display, value] of [["used", used], ["left", left]] as const) {
    const [tab] = quotaTabs({ generatedAt: now, pollingEnabled: true, display, logins: [
      { ...login, weekly: null, fiveHour: { usedPercent, resetAt: now + 40 } },
    ] }, now);
    expect(tab.groups[0].windows).toMatchObject([{ value, tone, under: "Resets in <1m" }]);
  }
});

it.each([
  ["ok", { usedPercent: 100 }],
  ["ok", { usedPercent: 42, status: "rejected" }],
  ["ok", { usedPercent: 42, status: "limited" }],
  ["exhausted", { usedPercent: 42 }],
] as const)("displays a limit on the %s window with reading %j", (fiveHourState, reading) => {
  const [tab] = quotaTabs({ generatedAt: now, pollingEnabled: true, logins: [
    { ...login, fiveHourState, fiveHour: { ...reading, resetAt: now + 5160 } },
  ] }, now);
  expect(tab.flag).toBe("limit");
  expect(tab.groups[0]).toMatchObject({
    alert: { tone: "crit", text: "5-hour limit reached. Claude refuses new requests on this login until it resets in 1h 26m." },
    windows: [{ value: "Limit reached", tone: "crit" }, { value: "48% used" }],
  });
});

it.each([
  [null, undefined], [0, undefined], [0.85, { text: "Under even pace", warn: false }],
  [0.9, { text: "On even pace", warn: false }], [1, { text: "On even pace", warn: false }],
  [1.1, { text: "On even pace", warn: false }], [1.33, { text: "Runs out 2 days early at this pace", warn: true }],
])("describes pace %s with a marker only when pace is positive", (weeklyPace, pace) => {
  const [tab] = quotaTabs({ generatedAt: now, pollingEnabled: true, logins: [{ ...login, weeklyPace }] }, now);
  expect(tab.legend).toBe(Boolean(pace));
  expect(tab.groups[0].windows[1]).toHaveProperty("value", "48% used");
  if (pace) expect(tab.groups[0].windows[1]).toMatchObject({ pace });
  else expect(tab.groups[0].windows[1]).not.toHaveProperty("marker");
});

it("reports unknown and absent 5-hour windows, preserves monthly data, and omits the Grok 5-hour row", () => {
  const monthly = { resetAt: 0, usedPercent: 18 };
  const [unknown, missing, absent, grok] = quotaTabs({ generatedAt: now, pollingEnabled: true, display: "left", logins: [
    { ...login, accountRef: "a", fiveHourState: "unknown", fiveHour: { resetAt: now, usedPercent: 12 }, weeklyPace: null },
    { ...login, accountRef: "b", fiveHourState: "unknown", fiveHour: null, weekly: null, updatedAt: null, error: "never_seen" },
    { ...login, provider: "opencode-go", fiveHourState: "absent", fiveHour: null, weekly: null, monthly },
    { ...login, provider: "grok", stale: true, fiveHourState: "unknown", fiveHour: null, weekly: null, monthly },
  ] }, now);
  expect(unknown.groups[0].windows).toMatchObject([
    { kind: "unknown", value: "—", percent: 0, under: "Last known 88% left · Reset time unknown" }, { label: "Weekly window" },
  ]);
  expect(missing).toMatchObject({ flag: null, updated: "No reading yet", groups: [{ windows: [{ under: "Reset time unknown" }] }] });
  expect(absent.groups[0].windows).toMatchObject([
    { kind: "absent", under: "No 5-hour limit on this plan" },
    { label: "Monthly window", value: "82% left", under: "No reset scheduled" },
  ]);
  expect(grok.groups[0].windows).toMatchObject([{ label: "Monthly window" }]);
});

it("uses elapsed share in Used mode and reports an overdue reset and unknown source", () => {
  const [tab] = quotaTabs({ generatedAt: now, pollingEnabled: true, logins: [
    { ...login, updatedAt: now - 172800, source: "custom-usage", fiveHour: { usedPercent: 24, resetAt: now - 1 } },
  ] }, now);
  expect(tab.updated).toBe("Updated 2 d ago from the custom-usage");
  expect(tab.groups[0].windows).toMatchObject([
    { under: "Reset due" }, { marker: { percent: 60, tooltip: "Even pace: 60% used by now" } },
  ]);
});
