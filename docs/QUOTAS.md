# Quotas: TightBucket stays at ≤ 20% of every free quota

You should never have to think about quotas. The Worker meters itself, cross-checks against Cloudflare's own
analytics, and slows down (or degrades gracefully) before it reaches **20%** of any free-plan daily quota.
GitHub Actions is held to 20% of the free private-repo minutes the same way.

## Budgets (per UTC day; Cloudflare resets at 00:00 UTC)

| Resource | Free quota | TightBucket budget (20%) | Background share (paced) |
|---|---|---|---|
| D1 rows written | 100,000 | 20,000 | 14,000 |
| D1 rows read | 5,000,000 | 1,000,000 | 700,000 |
| Workers AI neurons | 10,000 | 2,000 | 1,000 |
| Worker requests | 100,000 | 20,000 (monitored) | — |
| KV | 100k reads / 1k writes | **0** (KV isn't used) | — |
| Cron triggers (per account) | 5 | 2 | — |
| D1 storage | 5 GB | 1 GB (steady state ≈ 0.1–0.3 GB) | — |
| GitHub Actions (private repo) | 2,000 min/month | 400 min/month | e2e skipped at 80% |

## How it's enforced (`worker/src/lib/quota.ts`)
1. **Measure.** Every D1 call reports the rows Cloudflare bills (`meta.rows_read` / `rows_written`, index writes
   included). Every Workers AI call reports its neurons. Counts are saved to the one-row-per-day `quota_daily` table,
   and each save is one row write, so saves are kept rare:
   - big deltas (≥ 25 writes, ≥ 10 neurons or ≥ 20k reads) are saved at once;
   - smaller pending writes are saved after 10 minutes, and reads-only deltas (idle cron ticks) after 30 minutes;
   - every 30 minutes the cron saves the meter, Cloudflare's numbers and the cron heartbeat in **one** statement;
   - a save pre-counts its own write (+1) instead of queueing it for the next save, so an idle meter goes idle.
2. **Cross-check.** Every 30 minutes the cron reads Cloudflare's GraphQL analytics for this Worker, this database
   and the account's AI usage, using the read-only `CF_ANALYTICS_TOKEN`. The governor always uses the **higher** of
   the two numbers.
3. **Pace.** Background work gets 70% of each budget, released evenly across the UTC day (plus a one-hour head
   start). That covers prospect audits, enrichment, discovery, and AI for monitor summaries, community answers and
   content. So the pipeline runs flat out all day without bunching up in the morning.
4. **Degrade, don't fail.** The remaining 30% is headroom for visitors and customers.
   - At 100% of the budget, anonymous audits are served from any report of the same site in the last 30 days, or
     get a friendly "try again after 00:00 UTC".
   - AI summaries fall back to Gemini (if keyed), then to templates.
   - Paying members, monitors and the API are never refused. Their plan caps bound them.

The cockpit's **Health** tab shows today's usage for each metric against the budget and the free quota.

## Measured unit costs (local D1, index writes included)

| Unit | Rows written | Rows read |
|---|---|---|
| Prospect audit via the job queue (claim + audit + delete) | ~10 | ~15 |
| Anonymous instant audit | ~11 | ~10 |
| Report view | 1 | 2 |
| Idle cron minute | 0 | ~2 |
| Quota save (meter + Cloudflare numbers + heartbeat) | 1 per 30 min idle | 0 |

Confirmed in production (2026-10-26):
- A live audit wrote 11 rows.
- Its AI summary cost 4.41 neurons. Cloudflare's analytics reported 4.4096, matching the meter.
- The full gzipped findings for one report take 1.5 KB.

Before this pass an audit cost ~120 row writes: 38 findings rows × (row + 2 indexes). Findings now live gzipped on
the audit row (`audits.findings_z`), with a compact `audits.checks` map for SQL stats.

### Mailbox lanes (SMTP/IMAP)
TCP sockets are subrequests, not D1 work. Per mailbox: one IMAP session per 5 minutes (288/day, ~1 settings read
each, a settings write only when new mail arrives or once an hour for liveness) and one SMTP session per outbox
tick that has mail for it. Sending a message costs the same row writes as a Gmail send (outbox row + touch). No new
indexes were added (migration 0006 only adds columns), so outbox writes cost what they did before.

## Account move (2026-10-29)
TightBucket now runs alone on its own Cloudflare account (Worker `0x`, `https://0x.tightbucket.workers.dev`) and its own
GitHub account (`tight-bucket/tightbucket`). The 20% budgets above are unchanged; nothing else shares the account's
remaining 80% or the GitHub minutes any more.

Measured in production before the move (Cloudflare `d1QueriesAdaptiveGroups`, 2026-10-28): **1,436 of 1,883 row writes
(76%) were the quota meter saving itself**. Every idle cron tick has a few reads and every save added a write that the
next save had to record, so the meter never went idle and saved about once a minute. With the policy above the meter
and the cron heartbeat cost ~48 writes/day, and LinkedIn polling (~580 queries/day while LinkedIn isn't connected) is
skipped until its secrets exist. Expected idle-day total: ~400–500 writes instead of ~1,900.

## What changed to get here
- Findings moved onto the audit row (migration 0005). Unused/ineffective indexes were replaced by expression indexes
  on `lower(email)`, so email lookups no longer scan whole tables.
- Mail budget: one grouped count per outbox run, instead of up to three range scans per email (~2.6M reads/day).
- KV removed entirely. The Gmail access token is cached in memory plus one encrypted settings row.
- AI model: `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (~6× fewer neurons than the non-fast 8B). Prospect audits use
  template summaries, and the classifier input is capped at 2,000 characters.
- Cron: one every-minute trigger rotates job queue / Gmail / inbox. The schedule has ~1,700 audits/day of capacity,
  so throughput is set by the governor, not the clock. Idle minutes cost ~2 reads and 0 writes.
- No-op writes are skipped:
  - settings that didn't change;
  - priorities that didn't move;
  - finished jobs are deleted rather than updated;
  - errors are de-duplicated (once an hour);
  - report open counts are capped.
- Retention:
  - prospect audits nobody opened are pruned after 90 days;
  - old mail bodies are cleared through an index window instead of a full scan.

## GitHub Actions (`.github/workflows/deploy.yml`)
- One job per push (every job is billed rounded up to a minute). A typical run is ~3 min.
- Docs-only commits are skipped, and a newer push cancels an older run.
- The browser e2e runs weekly or on demand only.
- A minutes guard sums this month's run time first: it skips at the cap (`ACTIONS_MINUTES_CAP`, default 400) and
  drops the weekly e2e at 80%. Manual runs always go through, and you can always deploy locally with `npm run deploy`.

## Tuning
- Change `SHARE` (0.2) or `BG_SHARE` (0.7) in `worker/src/lib/quota.ts`.
- Email volume is limited by Gmail, not Cloudflare: `EMAIL_DAILY_CAP` (400). Its D1 cost (~9 rows per email) is
  counted by the governor like everything else.
