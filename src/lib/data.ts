import "server-only";
import { POOLS, type Pool } from "./pools";
import type { PoolAvailability } from "./ai";
import { database } from "./db";
import { scheduleScope } from "./refresh";
import { requestSourceChecks } from "./jobs";
import { sourceCheckIsStale } from "./cache-policy";

export interface PoolData {
  pool: Pool;
  availability: PoolAvailability;
  /** Last successful source check, including checks that reused an extraction. */
  fetchedAt: string;
  stale: boolean;
  model: string;
}
export interface PoolResult {
  pool: Pool;
  data: PoolData | null;
  error: string | null;
}

export async function getPoolData(poolId: string): Promise<PoolData> {
  const pool = POOLS.find((p) => p.id === poolId);
  if (!pool) throw new Error(`Pool not found: ${poolId}`);
  const {
    rows: [row],
  } = await database().query(
    `SELECT availability, model, checked_at, extracted_at, last_error
    FROM pool_state WHERE pool_id = $1 AND scope = $2 AND availability IS NOT NULL`,
    [poolId, scheduleScope()],
  );
  if (!row)
    throw new Error(
      "Schedules have not been loaded by the background worker yet",
    );
  return {
    pool,
    availability: row.availability,
    fetchedAt: (row.checked_at ?? row.extracted_at).toISOString(),
    stale:
      !!row.last_error ||
      sourceCheckIsStale(row.checked_at ?? row.extracted_at),
    model: row.model,
  };
}

export async function getPoolResults(
  options: { force?: boolean; poolId?: string } = {},
): Promise<PoolResult[]> {
  const pools = POOLS.filter((p) => !options.poolId || p.id === options.poolId);
  let pending = new Set<string>();
  if (options.force && pools.length) {
    const ids = pools.map((pool) => pool.id);
    try {
      pending = await requestSourceChecks(ids);
    } catch {
      console.error("Could not confirm manual source checks");
      pending = new Set(ids);
    }
  }
  return Promise.all(
    pools.map(async (pool) => {
      try {
        const data = await getPoolData(pool.id);
        if (pending.has(pool.id)) data.stale = true;
        return { pool, data, error: null };
      } catch {
        return {
          pool,
          data: null,
          error:
            "Raspored trenutačno nije dostupan. Provjerite službeni izvor.",
        };
      }
    }),
  );
}
