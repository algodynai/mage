const monthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const monthDayYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** "Nov 12", with the year ("Nov 12, 2024") when it is not the current one. */
export function shortDate(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp);
  return (date.getFullYear() === new Date(now).getFullYear() ? monthDay : monthDayYear).format(date);
}
