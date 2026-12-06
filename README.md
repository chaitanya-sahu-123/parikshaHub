# ParikshaHub MVP

A Government exam application portal MVP for candidate registration, exam application, simulated fee payment and SMS outcomes, centre allocation, accommodation document review, admit cards generation, and results declaration.

The backend uses Express and TypeScript. SQLite remains the local persistence layer, and the existing Vite/React frontend calls the same `/api` endpoints.

## Backend layout

- `backend/src/app.ts` configures Express middleware and mounts API routes; `server.ts` starts the process.
- `controllers/` handles HTTP requests, `routes/` maps endpoints, and `middleware/` contains auth, authorization, security, and error handling.
- `services/` owns application, auth, upload, centre, and allocation workflows.
- `database/`, `domain/`, `types/`, `config/`, and `utils/` hold persistence, validation/rules, shared types, configuration, and small helpers.

Backend tasks can also be run from the project root with `npm --prefix backend run build`, `npm --prefix backend run check`, `npm --prefix backend test`, or `npm --prefix backend start`.

## Requirements

- Node.js 22.13 or newer (the backend uses the built-in `node:sqlite` module).
- npm.

Install root dependencies once:

```powershell
npm install
```

## Run locally

1. In PowerShell (windows) (terminal in mac), configure an administrator account:

   ```powershell
   $env:ADMIN_EMAIL = "admin@example.test"
   $env:ADMIN_PASSWORD = "use-a-long-local-password"
   ```

2. Start the API server from the project root:

   ```powershell
   npm start
   ```

3. In a second terminal, start the frontend:

   ```powershell
   npm --prefix frontend run dev
   ```

4. Open the local URL printed by Vite. Create a candidate account, submit an application, then choose a simulated payment outcome. Sign in with the configured administrator to review documents, manage centres, and correct allocations.

When developing, use the Vite URL (usually `http://localhost:5173`): its `/api` proxy forwards requests to the backend on port 3000. The backend serves `frontend/dist` instead, so to see frontend edits on port 3000, rebuild with `npm run build` and refresh.

For a production-style local preview, build the frontend with `npm run build`; the backend serves `frontend/dist` when built.

## MVP behavior and limitations

- The database seeds two clearly labelled demo centres in New Delhi, Jaipur, Hyderabad, Mumbai, Bengaluru, Chennai, Kolkata, Pune, Lucknow, Ahmedabad, Bhopal, Patna, Chandigarh, Guwahati, and Bhubaneswar. Each city has one explicit default capacity in `backend/src/database/db.ts`, shared by its two seeded centres; existing centre capacities are preserved, and missing centre capacities are migrated from their shift capacities. Each has three equal-capacity shifts on each of two exam days. Admins can add more centres and set their capacity.
- Seed addresses refer to real public campus locations but are demonstration data only; their availability or authorization as exam venues is not verified.
- Allocated-candidate counts are derived from the persisted application-to-centre assignments, so counts stay consistent when admins reassign a candidate.
- Automatic allocation requires successful payment and tries the candidate's first, second, then third city preference, using another centre in a city when the earlier one is full. Accommodation requests wait for admin document verification and require an accessible centre. If every preferred city is full, the application stays unallocated for manual admin assignment.
- The exam fee is ₹500. Applications requesting accommodation and uploading a supporting document receive a full fee waiver and are placed in the Person with Disability (PwD) category; candidates also declare whether they have a disability. Document review is still required before accommodation allocation.
- Mock payment is finalized only when the callback result and status-query result agree. Conflicting results leave the application pending; a real gateway integration is not configured in this MVP.
- A unique 10-digit roll number is assigned after confirmed payment or a fee waiver. Admit cards include candidate, exam, centre, day, shift, preference, fee, disability-category, and roll-number details and can be downloaded as PDFs. Their QR code contains the same details in readable JSON for anyone to scan.
- Candidates enter a 12-digit Aadhaar number, but only its last four digits are retained and displayed on the admit card.
- The admin can assign or change a centre and shift, subject to capacity and accommodation requirements.
- Payment buttons simulate matching callback and status-query results only. No funds are transferred. SMS notifications are recorded in the candidate dashboard; no message is sent to a mobile network.
- Candidate photos and supporting documents are stored outside the static frontend directory and are only served to the owning candidate or an administrator.
- Answer-sheet upload, answer-key scoring, result publication, and production payment/SMS integrations are intentionally deferred.
- This MVP uses a local SQLite database and local file storage. Do not use it to process real candidate documents, identity numbers, or payments without a security, privacy, operational, and compliance review.

## Checks

```powershell
npm test
npm run check:backend
npm run build:backend
npm run build
npm run lint
```
