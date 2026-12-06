# ParikshaHub platform solution

## Requirements and choices

The platform separates candidate/payment data from exam operations into three PostgreSQL databases. The application service owns applications and publishes transactional outbox events; the payment simulator owns idempotent charges; the exam service owns candidate read models, centre allocation, admit cards, scans, answer keys, and scores.

RabbitMQ is the event broker. Durable topic queues connect the services and workers, with publisher confirms, retry queues, and a dead-letter queue. PostgreSQL transactional outboxes keep state changes and emitted events atomic. Consumers use database uniqueness and processed-event records to tolerate duplicate deliveries. Redis supports service-side caching and simulator state. RustFS provides local S3-compatible storage for admit-card PDFs, scan chunks, and answer-sheet images.

Bulk work is handled by independent allocation, admit-card, scan-ingestion, and scoring workers. The scanning-hub, notification-vendor, payment-gateway, and department endpoint are local simulators; they do not contact real vendors or process real payments. Centre capacity represents available seats at one sitting; the six exam sittings each have their own shift capacity.

## Run locally

Start Docker Desktop (or another Docker Compose engine), then from the repository root:

```powershell
npm run platform:up
```

The platform Compose file builds and starts the services, workers, simulators, infrastructure, and frontend. Service endpoints are on ports 3101–3106; the frontend is on port 5173, RabbitMQ management on 15672, and RustFS console on 9001.

Install the platform's host-side scenario-runner dependencies once, then run one or all required scenarios:

```powershell
npm --prefix platform install
npm run platform:scenario -- 1
npm run platform:scenario -- 2
npm run platform:scenario -- 4
npm run platform:scenario -- 7
npm run platform:scenario -- 10
```

The runner defaults allocation to 900,000 candidates. For a smaller local smoke run, set `SCENARIO_CANDIDATES` before running scenario 2; the admit-card recovery scenario processes all eligible candidates already in the platform database. Use `npm run platform:down` to stop the stack.

## Minimum-scope scenario coverage

The runner contains executable assertions for:

1. A timed-out payment accepted by the gateway, repeated/delayed success callbacks, reconciliation with the status query, and one idempotent charge.
2. Capacity- and accessibility-aware allocation, overfill checks, and identical assignment hashes after rerunning.
4. Admit-card generation with an injected worker crash, restart/retry, and QR verification.
7. Repeated upload of a scan batch with idempotent chunk ingestion.
10. Versioned answer-key revision, rescoring, and recomputed normalization.

These are live integration scenarios, not unit tests; they require the Compose stack and are run with the scenario commands above. This solution document describes the intended minimum scope. It does not claim that a scenario has passed until it has been run against the live stack.

## Deliberate limits

This is a local demonstration platform, not a production deployment. It uses local-only credentials, generated district/centre data, and simulated vendors. It does not yet provide production identity and authorization controls, deployed public endpoints, production object storage, result publication/read models, full department notification delivery, or operational throughput evidence. Those are outside the minimum scenario set and require additional work before real candidate data or a live examination can be handled.
