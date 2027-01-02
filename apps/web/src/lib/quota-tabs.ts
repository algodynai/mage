import type { ModelQuota, QuotaDisplay, QuotaLogin, QuotaWindow } from "../api/model-quota";
import { resetText } from "./quota-format";
import { atLimit, GROUPED_PROVIDERS, PROVIDER_NAMES, quotaRing, shownPercent, sortQuotaLogins, toneFor, type QuotaTone } from "./quota-ring";

const SOURCES: Record<string, string> = {
  headers: "Claude response headers",
  "usage-endpoint": "Claude usage endpoint",
  "wham-usage": "ChatGPT usage endpoint",
  "opencode-go-usage": "OpenCode Go usage endpoint",
  "grok-billing": "Grok billing endpoint",
  "grok-usage": "Grok CLI",
  "agy-usage": "Antigravity CLI",
};

const FLAGS = ["limit", "error", "stale"] as const;
const shortAccount = (ref: string) => ref.length > 12 ? ref.slice(0, 4) + "…" + ref.slice(-4) : ref;

type BarReading = {
  value: string;
  percent: number;
  tone: QuotaTone;
  resetAt?: number;
  pace?: { text: string; warn: boolean };
  marker?: { percent: number; tooltip: string };
};

export type QuotaTabWindow = { label: string; under: string } & (
  { kind: "absent" } | ({ kind: "reading" | "unknown" } & BarReading)
);

function reading(label: string, window: QuotaWindow, now: number, display: QuotaDisplay, limited = atLimit(window)): QuotaTabWindow {
  const percent = shownPercent(window.usedPercent, display);
  return {
    kind: "reading",
    label,
    value: limited ? "Limit reached" : `${percent}% ${display}`,
    percent,
    tone: limited ? "crit" : toneFor(window.usedPercent),
    resetAt: window.resetAt || undefined,
    under: window.resetAt ? resetText(window.resetAt - now) : "No reset scheduled",
  };
}

function windowsFor(login: QuotaLogin, now: number, display: QuotaDisplay): QuotaTabWindow[] {
  const { fiveHour, weekly, monthly, weeklyPace } = login;
  const windows: QuotaTabWindow[] = [];
  if (login.provider !== "grok") {
    const label = "5-hour window";
    if (login.fiveHourState === "absent") {
      windows.push({ kind: "absent", label, under: "No 5-hour limit on this plan" });
    } else if (login.fiveHourState === "unknown") {
      const known = fiveHour ? `Last known ${shownPercent(fiveHour.usedPercent, display)}% ${display} · ` : "";
      windows.push({ kind: "unknown", label, value: "—", percent: 0, tone: "calm", under: known + "Reset time unknown" });
    } else if (fiveHour) {
      windows.push(reading(label, fiveHour, now, display, login.fiveHourState === "exhausted" || atLimit(fiveHour)));
    }
  }
  if (weekly) {
    const window = reading("Weekly window", weekly, now, display);
    if (window.kind === "reading" && weeklyPace && weeklyPace > 0) {
      const elapsed = Math.min(100, weekly.usedPercent / weeklyPace);
      const percent = display === "left" ? 100 - elapsed : elapsed;
      const warn = weeklyPace > 1.1;
      const days = Math.max(1, Math.round(7 * (1 - 1 / weeklyPace)));
      window.pace = { warn, text: warn ? `Runs out ${days} days early at this pace` : weeklyPace >= 0.9 ? "On even pace" : "Under even pace" };
      window.marker = { percent, tooltip: `Even pace: ${Math.round(percent)}% ${display} by now` };
    }
    windows.push(window);
  }
  if (monthly) windows.push(reading("Monthly window", monthly, now, display));
  return windows;
}

function quotaGroup(login: QuotaLogin, now: number, display: QuotaDisplay, grouped: boolean) {
  const title = grouped ? login.plan ?? login.accountRef : undefined;
  const ring = title === undefined
    ? quotaRing(login, now, display)
    : quotaRing({ ...login, plan: undefined }, now, display, `for ${title} models`);
  const flag = ring.state === "exhausted" ? "limit" : ring.state === "error" ? "error" : login.stale ? "stale" : null;
  const tone = flag === "limit" ? "crit" : flag === "error" ? "warn" : null;
  const account = `Account ${shortAccount(login.accountRef)}`;
  return {
    title,
    planLine: grouped ? undefined : ring.plan ? `${ring.plan} plan · ${account}` : account,
    stale: login.stale,
    flag,
    alert: tone && ring.alert ? {
      // A sign-in problem stops the readings until the user acts: it takes the danger wash.
      tone: ring.alert.signIn ? "crit" : tone,
      text: ring.alert.text,
      ...(ring.alert.signIn && { lead: ring.alert.lead, signIn: ring.alert.signIn }),
    } : null,
    windows: flag === "error" ? [] : windowsFor(login, now, display),
  };
}

function readingAge(now: number, updatedAt: number) {
  const minutes = Math.floor((now - updatedAt) / 60);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

export function quotaTabs(quota: ModelQuota, now: number) {
  const tabs = new Map<string, QuotaLogin[]>();
  const counts = new Map<string, number>();
  for (const login of sortQuotaLogins(quota.logins)) {
    const { provider, accountRef } = login;
    counts.set(provider, (counts.get(provider) ?? 0) + 1);
    if (GROUPED_PROVIDERS.has(provider)) {
      if (!tabs.has(provider)) tabs.set(provider, quota.logins.filter((group) => group.provider === provider));
    } else {
      tabs.set(`${provider}:${accountRef}`, [login]);
    }
  }

  return Array.from(tabs, ([key, logins]) => {
    const { provider, accountRef } = logins[0]!;
    const grouped = GROUPED_PROVIDERS.has(provider);
    const providerName = PROVIDER_NAMES[provider] ?? provider;
    const groups = logins.map((login) => quotaGroup(login, now, quota.display ?? "used", grouped));
    const latest = logins.reduce((best, login) => (login.updatedAt ?? -Infinity) > (best.updatedAt ?? -Infinity) ? login : best);
    const { updatedAt, source } = latest;
    return {
      key,
      provider,
      name: !grouped && counts.get(provider)! > 1 ? `${providerName} · ${shortAccount(accountRef)}` : providerName,
      flag: FLAGS.find((flag) => groups.some((group) => group.flag === flag)) ?? null,
      groups,
      legend: groups.some((group) => group.windows.some((window) => window.kind === "reading" && window.marker)),
      updatedAt,
      updated: updatedAt === null ? "No reading yet" : `Updated ${readingAge(now, updatedAt)}${source ? ` from the ${SOURCES[source] ?? source}` : ""}`,
    };
  });
}
