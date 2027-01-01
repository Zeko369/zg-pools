import type { DaySchedule } from "./ai";
import type { ScheduleChanges } from "./changes";
import { database } from "./db";
import { messages } from "./i18n";

export const HISTORY_LIMIT = 30;
export interface ChangeRecord {
  id: string;
  pool_id: string;
  observed_at: Date;
  /** False when the same source text was read again with a different result. */
  source_changed: boolean;
  changes: ScheduleChanges;
}

export async function getChangeHistory(): Promise<ChangeRecord[]> {
  const db = database();
  // Web may be deployed before the worker has applied migration 003.
  const table = await db.query("SELECT to_regclass('pool_changes') AS name");
  if (!table.rows[0].name) return [];
  const { rows } = await db.query<ChangeRecord>(
    `SELECT id, pool_id, observed_at, changes,
      previous_source_hash <> source_hash AS source_changed
    FROM pool_changes ORDER BY observed_at DESC, id DESC LIMIT $1`,
    [HISTORY_LIMIT],
  );
  return rows;
}

const STATUS = { open: "Open", closed: "Closed", unknown: "Hours unknown" };
/** Source wording stays Croatian, because that is what changes are detected on. */
function dayLines(day: DaySchedule) {
  return [
    STATUS[day.status],
    ...(day.reason ? [day.reason] : []),
    ...day.pools.map(
      (pool) =>
        `${messages.en.poolTypes[pool.poolType]}: ${pool.slots
          .map((slot) => slot.hours + (slot.lanes ? ` (${slot.lanes})` : ""))
          .join(", ")}`,
    ),
  ];
}

/** Only the lines that differ, with dates that changed the same way grouped together. */
export function describeDays(days: ScheduleChanges["days"]) {
  const groups = new Map<
    string,
    { dates: string[]; before: string[]; after: string[] }
  >();
  for (const { date, before, after } of days) {
    const [old, current] = [dayLines(before), dayLines(after)];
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
