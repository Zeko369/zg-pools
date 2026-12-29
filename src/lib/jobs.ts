import { PgBoss } from "pg-boss";
import { setTimeout as delay } from "node:timers/promises";
import { database } from "./db";
import { POOLS } from "./pools";
import { TIME_ZONE } from "./dates";
import { refreshPool } from "./refresh";

export const CHECK_ALL_QUEUE = "pools-check-all";
export const CHECK_POOL_QUEUE = "pools-check-source";
export const REFRESH_SCHEDULES = [
  { key: "quarter-hour", cron: "*/15 5-20 * * *" },
  { key: "last-check", cron: "0 21 * * *" },
];

// The web process only submits jobs. It must never register cron, run migrations
// or fall back to fetching sources when the worker is down.
export async function requestSourceChecks(poolIds: string[], waitMs = 150_000) {
  const db = database();
  const producer = new PgBoss({
    db: { executeSql: (sql, values) => db.query(sql, values) },
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  producer.on("error", () => console.error("Could not queue source checks"));
  try {
    await producer.start();
    await producer.insert(
      CHECK_POOL_QUEUE,
      poolIds.map((poolId) => ({
        data: { poolId, trigger: "manual" },
        singletonKey: poolId,
      })),
    );
  } finally {
    await producer.stop();
  }

  // An exclusive queue may have coalesced this request with an existing
  // check. Wait for those keys too, but never block on a delayed retry.
  const deadline = Date.now() + waitMs;
  for (;;) {
    const { rows } = await db.query<{ singleton_key: string }>(
      `SELECT singleton_key FROM pgboss.job WHERE name = $1
       AND singleton_key = ANY($2::text[]) AND state IN ('created', 'active')`,
      [CHECK_POOL_QUEUE, poolIds],
    );
    if (!rows.length || Date.now() >= deadline)
      return new Set(rows.map((row) => row.singleton_key));
    await delay(1000);
  }
}

export async function startJobs(handler = refreshPool) {
  if (!process.env.DATABASE_URL)
    throw new Error("DATABASE_URL is not configured");
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL,
    max: 3,
  });
  boss.on("error", () => console.error("pg-boss database/worker error"));
  try {
    await boss.start();
    const queueOptions = {
      policy: "exclusive" as const,
      retryLimit: 2,
      retryDelay: 90,
      retryBackoff: true,
      expireInSeconds: 300,
      retentionSeconds: 24 * 3600,
      deleteAfterSeconds: 7 * 24 * 3600,
    };
    await boss.createQueue(CHECK_ALL_QUEUE, queueOptions);
    await boss.createQueue(CHECK_POOL_QUEUE, queueOptions);
    const enqueueAll = async (jobs: { data: { trigger?: string } }[]) => {
      for (const pool of POOLS)
        await boss.send(
          CHECK_POOL_QUEUE,
          { poolId: pool.id, trigger: jobs[0]?.data.trigger ?? "scheduled" },
          { singletonKey: pool.id },
        );
    };
    await boss.work<{ trigger?: string }>(CHECK_ALL_QUEUE, enqueueAll);
    await boss.work<{ poolId: string; trigger?: string }>(
      CHECK_POOL_QUEUE,
      { localConcurrency: 2 },
      async ([job]) => {
        const result = await handler(job.data.poolId, undefined, undefined, {
          jobId: job.id,
          trigger: job.data.trigger ?? "scheduled",
        });
        console.log(JSON.stringify({ poolId: job.data.poolId, ...result }));
        return result;
      },
    );
    for (const schedule of REFRESH_SCHEDULES)
      await boss.schedule(
        CHECK_ALL_QUEUE,
        schedule.cron,
        { trigger: "scheduled" },
        {
          key: schedule.key,
          tz: TIME_ZONE,
          singletonKey: "all",
          missed: "once",
        },
      );
    // Warm on boot; fingerprints and the shared cooldown prevent paid duplicate work.
    await boss.send(
      CHECK_ALL_QUEUE,
      { trigger: "startup" },
      { singletonKey: "all" },
    );
    return boss;
  } catch (error) {
    await boss.stop();
    throw error;
  }
}
