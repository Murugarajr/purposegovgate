# Performance evaluation (R26)

This document reports **measured** results only (R26.4). The targets below are targets. They are not results and not benchmark claims.

**Status: NOT RUN.** No performance run has been executed for this submission, so the results section contains no numbers. The harness, its dry run and its tests exist; the real run is a manual step (see "How to run"). Anything that appears under "Measured results" must be copied from the results file the run writes, with the host it ran on.

## Targets (not results)

| Requirement | Target |
|---|---|
| R26.1 Gateway policy evaluation | within 500 ms (this document uses the 95th percentile of the intake transaction, which contains the evaluation) |
| R26.2 primary governance dashboard | loads within 2 s |
| R26.3 audit timeline of a selected request | loads within 2 s |

## What is measured

| Measurement | Where it comes from | What it includes |
|---|---|---|
| `evaluate` | the server, around the policy evaluation call | evaluation only |
| `intake_tx` | the server, around the whole intake transaction | the governance lock wait, the reads, the evaluation, the writes, the audit events and the commit; **no provider call** |
| client request time | the load generator | from sending a request to the end of its response, over loopback |
| dashboard and timeline load | Playwright (`--pages`) | navigation start until the page's own content is visible, in a fresh page of a signed-in browser context, repeated 10 times |

The server writes its timings only when `PGG_TIMING_LOG` names a file. Each line holds a step name from a closed list, a time and a duration, and nothing else: no payload, request field, identifier or credential. No HTTP route exposes it. The performance harness sets the variable itself for its own server process.

## The workload

Five synthetic agents send 10 requests per second in total for 60 seconds (600 requests) to the Gateway of one server process, against the deterministic fake model provider (no network, no credentials). Requests are sent on a fixed schedule whatever the speed of earlier responses, so a slow server appears as higher latency and not as a lower rate. Each block of ten requests holds six allowed reads of the synthetic ticket dataset, two denied reads of the restricted dataset, and two refund requests that wait for approval. A short warm-up before the run is discarded.

## How the measuring instrument was checked

The load generator is part of this project (it is not autocannon), so it was checked before any number was trusted. A unit test points it at a local stub whose response time is known (10 to 105 ms in twenty equal steps, so the true p50, p95 and p99 are 55, 100 and 105 ms) and asserts that it sends the documented shape (five agents, ten requests per second) and reports those percentiles to within a few milliseconds. It found that the first request of a new process costs about 50 ms more than the rest, which is why a real run starts with a warm-up of two seconds that is discarded. The stub is not PurposeGovGate: this checks the instrument and says nothing about the system. It was not compared with autocannon.

## How to run

```bash
npm run perf -- --dry-run      # automated: validates the configuration and prints the plan; creates, starts and connects to nothing
npm run perf                   # MANUAL: the API workload
npm run perf -- --pages        # MANUAL: the API workload and the dashboard and timeline page loads (builds the web app)
```

A real run creates the disposable database `pgg_perf`, migrates and seeds it with random secrets, starts a server on `127.0.0.1:4020`, runs the load, and drops `pgg_perf` again (`--keep-db` keeps it). It never touches `pgg_dev`, `pgg_test`, `pgg_e2e` or `pgg_reset_check`, never calls a provider, and writes only under `.local/perf/` (git-ignored): a results file, the server timing file and, with `--pages`, a Playwright trace. The trace holds the session cookie of the disposable run; keep it local and do not share or commit it. Run it on the host size you want to describe, with nothing else heavy running, and write that host into the results.

The dry run accepts `--agents`, `--rate`, `--duration`, `--page-repeats` and `--out` to check a different plan.

## Measured results

NOT RUN. Fill this section only from a results file written by `npm run perf`, in this form:

```
Measured on: <platform, CPU model and cores, memory, Node version: copied from the results file>
Date: <UTC>   Server: one process on 127.0.0.1   Database: local PostgreSQL, disposable pgg_perf

| Measurement (ms)                 | n | p50 | p95 | p99 | max |
|----------------------------------|---|-----|-----|-----|-----|
| server: evaluate()               |   |     |     |     |     |
| server: intake transaction       |   |     |     |     |     |
| client: request to response      |   |     |     |     |     |
| page: dashboard                  |   |     |     |     |     |
| page: audit timeline             |   |     |     |     |     |
```

## What these numbers cannot show

- They are for one machine, one server process and one local database over loopback. They say nothing about a network, a remote database or a different host size.
- The workload is the documented demonstration workload. It is not a capacity test, a soak test or a measurement of concurrent users.
- Provider latency is excluded by design. A real model provider adds its own time to a hosted drafting request.
- Percentiles over 600 requests, and over 10 page loads, are rough. The 99th percentile of 10 page loads is the slowest one.
- The first page load of a browser context is slower than later ones because the static files are not cached yet. The results file keeps every sample.
