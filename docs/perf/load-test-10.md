Load test: 10 virtual users (8 signed-in people) for 60 s against http://localhost:3000, 2026-12-09T01:27:13.801Z.
Each virtual user loops without think time: Home (catalog, open requests, counters in parallel), inbox, my requests, one request, a search; 5% of loops of people with a manager also submit a leave request (the worker then runs the approval, notifications and SLA timers).

**60872 requests, 1013.7 per second, 0 errors (0.0%).**

| Endpoint | Requests | Per second | p50 ms | p95 ms | p99 ms | Max ms | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| GET /tasks/mine (Home) | 9299 | 154.8 | 11.1 | 18.4 | 23.3 | 35.3 | 0 |
| GET /catalog/services | 9299 | 154.8 | 11.9 | 19.3 | 24.3 | 37.2 | 0 |
| GET /tasks/counters | 9299 | 154.8 | 15.3 | 23.7 | 29.0 | 46.3 | 0 |
| GET /workflows/inbox | 9299 | 154.8 | 12.4 | 19.9 | 24.5 | 39.7 | 0 |
| GET /tasks/mine (list) | 9299 | 154.8 | 9.5 | 16.6 | 21.1 | 34.0 | 0 |
| GET /tasks/:id | 4824 | 80.3 | 16.8 | 26.2 | 32.0 | 50.4 | 0 |
| GET /search | 9299 | 154.8 | 14.7 | 23.1 | 28.5 | 39.0 | 0 |
| POST request (annual leave) | 254 | 4.2 | 50.2 | 72.7 | 97.5 | 121.1 | 0 |
