const DAY = 24 * 60 * 60_000;

/** The time a search hit shows: "5m", "3h", "2d" under a week, then "Nov 14" (with the year when not this year). `title` is the full date. */
export function searchTime(timestamp: number, now = Date.now()): { label: string; title: string } {
  const date = new Date(timestamp);
  const title = date.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" }).replace(/\u202f/g, " ");
  const age = Math.max(0, now - timestamp);
  if (age >= 7 * DAY) {
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    return { label: date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }), title };
  }
  const minutes = Math.floor(age / 60_000);
  if (minutes < 1) return { label: "now", title };
  if (minutes < 60) return { label: `${minutes}m`, title };
  if (minutes < 1440) return { label: `${Math.floor(minutes / 60)}h`, title };
  return { label: `${Math.floor(minutes / 1440)}d`, title };
}
