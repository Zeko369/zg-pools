import type { DaySchedule } from "./ai";
import type { ScheduleChanges } from "./changes";
import { database } from "./db";
import { messages } from "./i18n";

export interface ChangeRecord {
  id: string;
  pool_id: string;
  observed_at: Date;
  /** False when the same source text was read again with a different result. */
  source_changed: boolean;
  changes: ScheduleChanges;
}

/** Every recorded change, newest first. */
export async function getChangeHistory(): Promise<ChangeRecord[]> {
  const db = database();
  // Web may be deployed before the worker has applied migration 003.
  const table = await db.query("SELECT to_regclass('pool_changes') AS name");
  if (!table.rows[0].name) return [];
  const { rows } = await db.query<ChangeRecord>(
    `SELECT id, pool_id, observed_at, changes,
      previous_source_hash <> source_hash AS source_changed
    FROM pool_changes ORDER BY observed_at DESC, id DESC`,
  );
  return rows;
}

/** Opening times alone: touching slots are merged, as lane rows split the same hours differently. */
function openHours(pool: DaySchedule["pools"][number]) {
  const intervals: [string, string][] = [];
  for (const slot of pool.slots) {
    const [from, to] = slot.hours.split(" - ");
    const last = intervals.at(-1);
    if (last?.[1] === from) last[1] = to;
    else intervals.push([from, to]);
  }
  return intervals.map((interval) => interval.join(" - ")).join(", ");
}
const hoursKey = (day: DaySchedule) =>
  JSON.stringify([
    day.status,
    day.pools.map((pool) => `${pool.poolType} ${openHours(pool)}`).sort(),
  ]);

/** Leaves out reworded notices, reasons and lane texts, and entries with nothing else. */
export function hoursHistory(history: ChangeRecord[]): ChangeRecord[] {
  return history.flatMap((entry) => {
    const days = entry.changes.days.filter(
      (day) => hoursKey(day.before) !== hoursKey(day.after),
    );
    const none = { added: [], removed: [] };
    return days.length
      ? [{ ...entry, changes: { days, alerts: none, notices: none } }]
      : [];
  });
}

const STATUS = { open: "Open", closed: "Closed", unknown: "Hours unknown" };
/** Source wording stays Croatian, because that is what changes are detected on. */
function dayLines(day: DaySchedule, lanes: boolean) {
  return [
    STATUS[day.status],
    ...(day.reason ? [day.reason] : []),
    ...day.pools.map(
      (pool) =>
        `${messages.en.poolTypes[pool.poolType]}: ${
          lanes
            ? pool.slots
                .map(
                  (slot) => slot.hours + (slot.lanes ? ` (${slot.lanes})` : ""),
                )
                .join(", ")
            : openHours(pool)
        }`,
    ),
  ];
}

/** Only the lines that differ, with dates that changed the same way grouped together. */
export function describeDays(days: ScheduleChanges["days"], lanes: boolean) {
  const groups = new Map<
    string,
    { dates: string[]; before: string[]; after: string[] }
  >();
  for (const { date, before, after } of days) {
    const [old, current] = [dayLines(before, lanes), dayLines(after, lanes)];
    const lines = {
      before: old.filter((line) => !current.includes(line)),
      after: current.filter((line) => !old.includes(line)),
    };
    const key = JSON.stringify(lines);
    const group = groups.get(key);
    if (group) group.dates.push(date);
    else groups.set(key, { dates: [date], ...lines });
  }
  return [...groups.values()];
}
