# Production services

Keep a single Coolify project and environment. Web (including the API and MCP)
and Postgres run on `coolify-worker-01`. The only worker runs on
`coolify-office-01`. Each server has its own `coolify` Docker network.

| Resource | Coolify UUID | Configuration |
| --- | --- | --- |
| Web: `zg-pools` | `ws08kwwkcg0sock8cgw48ckk` | GitHub `Zeko369/zg-pools`, `main`, Dockerfile `runner` target, port 3000 |
| Worker: `zg-pools-worker` | `jswzb3xxrfjkslklczimaknl` | Same repo and branch, Dockerfile `worker` target, no public domain or HTTP health check, 300-second stop grace period |
| Database: `zg-pools-postgres` | `0cueioiywd9qvryylrsasanq` | Managed `postgres:17-alpine`, database/user `pools`, persistent volume, public access disabled |

Configure the same internal `DATABASE_URL` as a **runtime-only** secret on web and
worker. Only the worker needs `OPENAI_API_KEY`. Only web needs `POOLS_API_SECRET`.
Keep credentials in Coolify, out of Git, build arguments and images.

## Private database connection

The worker's Coolify Docker run options map the database container name to
the Hetzner host's Tailscale IPv4 address with `--add-host`. Keep this override
on the office worker only. Do not publish any ports or enable a proxy there.
The web app continues to use Docker DNS directly.

On Hetzner, `zg-pools-db.socket` listens on the Tailscale address, port 5432,
bound to `tailscale0`. It starts with the network device and denies all sources
except the office host's Tailscale IPv4 /32. For each accepted connection,
`zg-pools-db@.service` runs `/usr/local/libexec/zg-pools-db`, which checks the
peer again, resolves the running database container on the private Docker
network and drops privileges before forwarding TCP. Postgres authenticates
each session. Preserve these files and the two units in `/etc/systemd/system`
when rebuilding that host. If addresses change, update both checks, the
listener and the worker mapping as appropriate. Verify with `systemctl status
zg-pools-db.socket` and `ss -lnt 'sport = :5432'` before deploying.

## Deployment

The worker applies `db/migrations` before starting pg-boss. Both services should
auto-deploy from `main`; build and update the worker before switching a fresh
website to database reads. Later schema migrations must remain compatible with
both services during a rolling deployment. The initial production database was
populated from locally verified **real official-source schedules**, not test
fixtures. No pg-boss jobs or instance records were copied.

Check `pool_state` for source-check freshness and failures, `pool_source_versions`
for relevant source body changes, and `pool_extractions` for outputs and reported
usage. `pgboss.schedule` holds the two Europe/Zagreb cron entries; `pgboss.job`
holds completion/retry/failure history. pg-boss prunes its jobs after seven days;
source revisions, extraction history and `pool_changes` remain durable. The last one
gets a row only when a published schedule differs from the previous one, starting
with migration 003. Changes from 16 November to 29 December 2026 were backfilled once
from `pool_extractions` on 1 January 2027.

Public schedule GETs never trigger scraping or AI. An unchanged source check
advances `checked_at` without adding a `pool_extractions` row. The worker checks
on boot as well as every 15 minutes from 05:00 through 21:00. It retries source or
validation failures while keeping the last good schedule.

Owner refreshes use the same exclusive source queue and cooldown. Web never
starts a scheduler. Verify one live worker, two cron entries, successful checks
for all eight pools and a non-partial public response after a move.

For a host rollback, pause worker auto-deploy, drain active jobs and stop the
office worker. Confirm it is gone before migrating that same application back
to the Hetzner destination without volumes. Remove the office host mapping,
deploy once and restore auto-deploy. Leave the database volume in place.
Disable the private socket when no longer needed. Check official-site
reachability first since the Hetzner network previously timed out.

## MCP, documentation and observability

`/mcp` and `/docs` are public. The job dashboard `/owner/jobs`, JSON report
`/api/jobs`, and MCP owner tools require the existing owner key/session. Configure
`POOLS_API_SECRET` only on web as a runtime-only secret; the worker does not need it.

Roll out the worker first for migration 002 and HTTP-attempt tracking, then deploy
web. No schedule-cache invalidation or initial paid extraction is required. The
tracking boundary is visible in `pool_metrics_metadata.tracking_since`. Keep
Swagger assets in Next.js output tracing when changing deployment packaging.
