import type { DaySchedule, PoolAvailability } from "./ai";
import { zagrebDate } from "./dates";

interface TextChanges {
  added: string[];
  removed: string[];
}
export interface ScheduleChanges {
  days: { date: string; before: DaySchedule; after: DaySchedule }[];
  alerts: TextChanges;
  notices: TextChanges;
}

const days = (a: PoolAvailability) => [
  ...a.currentWeek.days,
  ...a.nextWeek.days,
];
const textChanges = (before: string[], after: string[]): TextChanges => ({
  added: after.filter((text) => !before.includes(text)),
  removed: before.filter((text) => !after.includes(text)),
});
/** Croatian only: English is a translation of the same facts. */
function comparable(day: DaySchedule, wording: boolean) {
  return JSON.stringify([
    day.status,
    wording ? (day.reason ?? null) : null,
    day.pools
      .map((pool) => [
        pool.poolType,
        pool.slots.map((slot) => [
          slot.hours,
          wording ? (slot.lanes ?? null) : null,
        ]),
      ])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  ]);
}

/**
 * What changed for dates both schedules cover, from today on; null when nothing did.
 * Dates entering the fortnight are new, not changed. The model may rephrase text it
 * has already read, so an unchanged source is compared by status and hours only.
 */
export function scheduleChanges(
  before: PoolAvailability,
  after: PoolAvailability,
  sourceChanged: boolean,
  now = new Date(),
): ScheduleChanges | null {
  const today = zagrebDate(now);
  const previous = new Map(days(before).map((day) => [day.date, day]));
  const changes: ScheduleChanges = {
    days: days(after).flatMap((day) => {
      const old = previous.get(day.date);
      return old &&
        day.date.split(".").reverse().join("-") >= today &&
        comparable(old, sourceChanged) !== comparable(day, sourceChanged)
        ? [{ date: day.date, before: old, after: day }]
        : [];
    }),
    alerts: sourceChanged
      ? textChanges(before.alerts, after.alerts)
      : textChanges([], []),
    notices: sourceChanged
      ? textChanges(before.notices, after.notices)
      : textChanges([], []),
  };
  return changes.days.length ||
    [changes.alerts, changes.notices].some(
      (text) => text.added.length || text.removed.length,
    )
    ? changes
    : null;
}
