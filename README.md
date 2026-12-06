# ParikshaHub MVP

A Government exam application portal MVP for candidate registration, simulated fee payment, centre allocation, admit cards, provisional answer keys, response review, answer challenges, and result publication.

The backend uses Express and TypeScript. SQLite remains the local persistence layer, and the existing Vite/React frontend calls the same `/api` endpoints.

## Architecture

The repository currently contains two separate ways to run ParikshaHub: the connected, browser-based local MVP and a Docker platform with independently running services and workers.

```mermaid
flowchart LR
  subgraph MVP["Local MVP"]
    candidate["Candidate / Admin"] --> vite["React + Vite<br/>:5173"]
    vite -->|" /api proxy "| express["Express API<br/>:3000"]
    express --> sqlite[("SQLite")]
    express --> uploads[("Local uploads")]
  end

  subgraph Platform["Docker platform"]
    client["API clients"] --> applications["Applications service<br/>:3101"]
    applications -->|"HTTP charge"| payment["Payment simulator<br/>:3102"]
    applications --> appdb[("PostgreSQL<br/>applications DB")]
    payment --> paymentdb[("PostgreSQL<br/>payments DB")]
    appdb -.->|transactional outbox| broker["RabbitMQ"]
    paymentdb -.->|transactional outbox| broker
    broker -->|"payment confirmations"| applications
    broker -->|"candidate events"| exam["Exam service<br/>:3103"]
    exam --> examdb[("PostgreSQL<br/>exams DB")]
    examdb -.->|transactional outbox| broker
    exam --> cache[("Redis<br/>cache / simulator state")]
    broker --> allocation["Allocation worker"]
    broker --> admit["Admit-card worker"]
    broker --> scans["Scan worker"]
    broker --> scoring["Scoring worker"]
    allocation --> examdb
    admit --> examdb
    scans --> examdb
    scoring --> examdb
    admit --> storage[("RustFS<br/>S3-compatible storage")]
    scans --> storage
    hub["Scanning-hub simulator<br/>:3104"] -->|"chunk upload"| exam
    vendor["Notification-vendor simulator<br/>:3105"] --> cache
    department["Department simulator<br/>:3106"] --> cache
    platformUi["React + Vite container<br/>(not integrated with platform APIs)"]
  end
```

In the Docker platform, the services use separate PostgreSQL databases; the dashed outbox links represent events published to RabbitMQ. The notification and department simulators currently stand alone rather than participating in an end-to-end notification/result workflow. The platform frontend container is included in Compose, but the existing UI still targets the local MVP API.

## Backend layout

- `backend/src/app.ts` configures Express middleware and mounts API routes; `server.ts` starts the process.
- `controllers/` handles HTTP requests, `routes/` maps endpoints, and `middleware/` contains auth, authorization, security, and error handling.
- `services/` owns application, auth, upload, centre, and allocation workflows.
- `database/`, `domain/`, `types/`, `config/`, and `utils/` hold persistence, validation/rules, shared types, configuration, and small helpers.

Backend tasks can also be run from the project root with `npm --prefix backend run build`, `npm --prefix backend run check`, `npm --prefix backend test`, or `npm --prefix backend start`.

## Requirements

For the local MVP:

- Git.
- Node.js 22.13 or newer (the backend uses the built-in `node:sqlite` module) and npm.

For the Docker platform, also install Docker Desktop (or another Docker Compose engine) and make sure its engine is running.

## Start the local MVP (recommended first run)

From a terminal, clone the repository and enter its folder:

```powershell
git clone https://github.com/chaitanya-sahu-123/parikshaHub.git
cd parikshaHub
```

Install dependencies from the repository root and for the frontend:

```powershell
npm install
npm --prefix frontend install
```

Open a terminal in the repository root, set the administrator login, and start the backend:

```powershell
$env:ADMIN_EMAIL = "admin@example.test"
$env:ADMIN_PASSWORD = "use-a-long-local-password"
npm start
```

Keep the backend running. Open a second terminal in the repository root and start the frontend:

```powershell
npm --prefix frontend run dev
```

Open the Vite URL printed in the terminal (normally `http://localhost:5173`). Register as a candidate to try the application flow. Sign in as an administrator using the email and password set in the backend terminal. The Vite development server proxies `/api` requests to the backend on port 3000.

To stop either server, press `Ctrl+C` in its terminal. The application database and uploaded files are stored locally under the backend directory.

### macOS/Linux shell commands

The same steps work in a macOS/Linux terminal. Set the admin account for the backend process like this instead:

```bash
export ADMIN_EMAIL="admin@example.test"
export ADMIN_PASSWORD="use-a-long-local-password"
npm start
```

### Build and serve the frontend through the backend

For a production-style local run, stop the development servers, then run:

```powershell
npm run build
npm start
```

Open `http://localhost:3000`. Rebuild after frontend changes to update the files served by the backend.

## Start the Docker platform

The Docker platform is a separate, multi-service implementation. Start Docker Desktop and wait until its engine is running, then run these commands from the repository root:

```powershell
npm run platform:up
docker compose -f platform/compose.yaml ps
```

The first command builds and starts the platform services, workers, simulators, infrastructure, and frontend. Service endpoints use ports 3101–3106; the frontend uses 5173, RabbitMQ management uses 15672, and the RustFS console uses 9001. Use `npm run platform:logs` to follow logs and `npm run platform:down` to stop the stack.

To run the platform's live scenario runner, install its dependencies once:

```powershell
npm --prefix platform install
npm run platform:scenario -- 1
npm run platform:scenario -- 2
npm run platform:scenario -- 4
npm run platform:scenario -- 7
npm run platform:scenario -- 10
```

Scenario 2 defaults to 900,000 candidates and can take substantial time and resources. For a smaller local smoke run in PowerShell, set a lower count first:

```powershell
$env:SCENARIO_CANDIDATES = "1000"
npm run platform:scenario -- 2
```

The original MVP frontend is not yet integrated with the separate platform APIs. Use the local MVP instructions above for the complete browser-based candidate/admin flow. More platform architecture and scenario details are in [platform/SOLUTION.md](./platform/SOLUTION.md).

## MVP behavior and limitations

- The database seeds two clearly labelled demo centres in New Delhi, Jaipur, Hyderabad, Mumbai, Bengaluru, Chennai, Kolkata, Pune, Lucknow, Ahmedabad, Bhopal, Patna, Chandigarh, Guwahati, and Bhubaneswar. Each city has one explicit default capacity in `backend/src/database/db.ts`, shared by its two seeded centres; existing centre capacities are preserved, and missing centre capacities are migrated from their shift capacities. Each has three equal-capacity shifts on each of two exam days. Admins can add more centres and set their capacity.
- Seed addresses refer to real public campus locations but are demonstration data only; their availability or authorization as exam venues is not verified.
- Allocated-candidate counts are derived from the persisted application-to-centre assignments, so counts stay consistent when admins reassign a candidate.
- Automatic allocation requires successful payment and tries the candidate's first, second, then third city preference, using another centre in a city when the earlier one is full. Accommodation requests wait for admin document verification and require an accessible centre. If every preferred city is full, the application stays unallocated for manual admin assignment.
- The exam fee is ₹500. Applications requesting accommodation and uploading a supporting document receive a full fee waiver and are placed in the Person with Disability (PwD) category; candidates also declare whether they have a disability. Document review is still required before accommodation allocation.
- Mock payment is finalized only when the callback result and status-query result agree. Conflicting results leave the application pending; a real gateway integration is not configured in this MVP.
- Paid, allocated candidates automatically receive clearly labeled sample provisional answer keys and candidate-specific response data for demonstrations; admins do not need to configure these first. Candidates can view their response beside the key, see a provisional (non-final) score preview, and submit challenges. Admins can review or replace the sample data, resolve challenges, and publish final session results. Manual response capture is available for non-demo workflows. Scoring uses +1 for correct answers, −0.25 for wrong answers, 0 for blank answers, +1 for dropped questions, and accepts multiple correct options. Current MVP results show raw session marks and ranks; cross-shift normalization is not implemented here.
- A unique 10-digit roll number is assigned after confirmed payment or a fee waiver. Admit cards include candidate, exam, centre, day, shift, preference, fee, disability-category, and roll-number details and can be downloaded as PDFs. Their QR code contains the same details in readable JSON for anyone to scan.
- Candidates enter a 12-digit Aadhaar number, but only its last four digits are retained and displayed on the admit card.
- The admin can assign or change a centre and shift, subject to capacity and accommodation requirements.
- Payment buttons simulate matching callback and status-query results only. No funds are transferred. SMS notifications are recorded in the candidate dashboard; no message is sent to a mobile network.
- Candidate photos and supporting documents are stored outside the static frontend directory and are only served to the owning candidate or an administrator.
- Automated OMR/scanning-hub ingestion, cross-shift score normalization, and production payment/SMS integrations are intentionally deferred.
- This MVP uses a local SQLite database and local file storage. Do not use it to process real candidate documents, identity numbers, or payments without a security, privacy, operational, and compliance review.

## Checks

```powershell
npm test
npm run check:backend
npm run build:backend
npm run build
npm run lint
```
