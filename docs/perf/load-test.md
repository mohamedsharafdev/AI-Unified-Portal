# Load test (Phase 5 freeze)

Script: `scripts/perf/load-test.mjs`. It signs in real people through the test IdP (PKCE, like the browser), then each virtual user loops without think time over what an employee does most: Home (catalog, open requests and counters in parallel), the approvals inbox, my requests, one request, a search. 5% of the loops of people who have a manager also submit an annual leave request, so the worker runs approvals, notifications, SLA timers and delegation at the same time.

```
NODE_TLS_REJECT_UNAUTHORIZED=0 node scripts/perf/load-test.mjs --vus 50 --seconds 60 --out docs/perf/load-test-50.md
```

`NODE_TLS_REJECT_UNAUTHORIZED=0` is only for the test IdP's self-signed certificate on localhost.

## Results

Environment: one API process and one worker process on a 4-core container, PostgreSQL 16 and Redis on the same machine, the demo tenant from `scripts/dev/seed-demo.mjs`.

| Virtual users | Requests | Per second | Errors | Slowest read endpoint p95 | Leave request p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 60,872 | 1,014 | 0 | under 27 ms | 73 ms |
| 50 | 62,038 | 1,031 | 0 | 96 ms (counters) | 216 ms |

Full tables per endpoint: [load-test-10.md](load-test-10.md), [load-test-50.md](load-test-50.md).

Worker, measured right after the 50-user run: outbox events published with a p95 delay of 0.35 s, nothing left unpublished, 1,635 notifications sent, no request stuck between states.

## What it means

- Throughput is flat from 10 to 50 users (about 1,000 requests per second) while latency grows: one Node.js API process on 4 cores is the ceiling, not the database. Scale the API horizontally (it is stateless); the database had headroom.
- 50 users without think time is roughly 2,500 to 5,000 real employees clicking at a normal pace (one action every 5 to 10 seconds each).
- No errors and no stuck work under load: idempotency, the outbox and the SLA and approval consumers hold up with concurrent submissions.

## Volume (1.2M tasks)

Query plans at volume are covered separately by `npm run perf:explain` on the seeded database (`scripts/perf/seed.sql`, then `scripts/perf/seed-phase5.sql`): [explain-baselines.md](../db/explain-baselines.md). Every screen query stays under 100 ms; the dashboard under 200 ms; the yearly module report about 1 s (budget 2 s). The "Without RLS" column shows what row-level security costs: at most about 2x on the heaviest queries, nothing on keyset pages.
