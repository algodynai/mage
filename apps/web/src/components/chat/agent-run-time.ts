const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

export const agentRunClock = (timestamp: number) => clock.format(timestamp);

/** Whole calendar days before today, in the time zone of the browser. */
export function daysAgo(timestamp: number) {
  const day = (value: number) => new Date(value).setHours(0, 0, 0, 0);
  return Math.round((day(Date.now()) - day(timestamp)) / 86_400_000);
}

/** The time today, "Yesterday", the short weekday, or the short date after a week. */
export function agentRunDay(timestamp: number): string {
  const days = daysAgo(timestamp);
  return days <= 0 ? clock.format(timestamp) : days === 1 ? "Yesterday" : days < 7 ? weekday.format(timestamp) : shortDate.format(timestamp);
}

/** As `agentRunDay`, with the time also for an earlier day. */
export function agentRunMoment(timestamp: number): string {
  return daysAgo(timestamp) <= 0 ? clock.format(timestamp) : `${agentRunDay(timestamp)}, ${clock.format(timestamp)}`;
}
