Load test: 50 virtual users (8 signed-in people) for 60 s against http://localhost:3000, 2026-12-09T01:28:14.204Z.
Each virtual user loops without think time: Home (catalog, open requests, counters in parallel), inbox, my requests, one request, a search; 5% of loops of people with a manager also submit a leave request (the worker then runs the approval, notifications and SLA timers).

**62038 requests, 1030.8 per second, 0 errors (0.0%).**

| Endpoint | Requests | Per second | p50 ms | p95 ms | p99 ms | Max ms | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GET /tasks/mine (Home) | 9581 | 159.2 | 65.1 | 87.6 | 106.1 | 184.5 | 0 |
| GET /catalog/services | 9581 | 159.2 | 65.1 | 88.0 | 106.8 | 186.0 | 0 |
| GET /tasks/counters | 9581 | 159.2 | 72.8 | 96.3 | 116.8 | 199.5 | 0 |
| GET /workflows/inbox | 9581 | 159.2 | 67.1 | 89.3 | 102.3 | 167.5 | 0 |
| GET /tasks/mine (list) | 9581 | 159.2 | 61.4 | 82.0 | 94.4 | 156.8 | 0 |
| GET /search | 9581 | 159.2 | 69.9 | 92.6 | 107.8 | 161.8 | 0 |
| GET /tasks/:id | 4336 | 72.0 | 75.1 | 98.7 | 113.8 | 170.3 | 0 |
| POST request (annual leave) | 216 | 3.6 | 147.8 | 216.2 | 245.5 | 291.3 | 0 |
