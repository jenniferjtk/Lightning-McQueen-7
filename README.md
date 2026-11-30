# Lightning McQueen — Good Driver Incentive Program

Team 07's driver rewards app (CPSC 4910). Drivers apply to sponsor programs and
earn points for good driving; sponsors review applications and manage point
rules; admins manage driver accounts.

Sponsors use Reports for the Audit Log and Driver Point Report. Admins use the
same Reports page for sales, sponsor invoices, and audit events, with the
filters and CSV exports available for each report.

Live at https://pqo7vj4gc4.execute-api.us-east-2.amazonaws.com/

## Project structure

- `index.js` — the Express API. **This is the only backend**: every endpoint
  goes here, and it runs the same code locally and on AWS.
- `src/` — the React frontend (Vite).
- `lambda.js` — wraps the Express app for AWS Lambda.
- `frontend.js` — serves the built React app (`dist/`) from Lambda.
- `serverless.yml` — the AWS deployment (one stack for API + frontend).
- `backend/db/schema.sql` — the complete database structure, for creating
  the database from scratch.
- `backend/db/migrations/` and `backend/db/seeds/` — the step-by-step changes
  that built the database, and sample data.
- `android/` — the native Android driver app (see `android/README.md`).
- `demo/` — sample files for demoing bulk loading.
- `.github/workflows/test.yml` — runs the tests and deploys to AWS.

## Setup

Create a `.env` file in the repo root (it is gitignored). Copy
`.env.example` and fill in the values:

```
DB_HOST='host name'
DB_PORT='3306'
DB_USER='user name'
DB_PASSWORD='password'
DB_NAME='DB name'
SESSION_SECRET='random long string'
```

Then install dependencies from the repo root:

```bash
npm install
```

## Run the app locally

Open two terminals, both in the repo root.

Start the API (http://localhost:4000):

```bash
npm run server
```

Start the frontend (http://localhost:5173):

```bash
npm run dev
```

Vite proxies `/api` requests to the API on port 4000. Locally, sessions are kept
in memory, so restarting the API logs everyone out.

## Run the tests

```bash
npm test
```

API tests (`tests/api/`) call the Express routes with Supertest against a mocked
database, so no `.env` or MySQL is needed. Frontend tests (`tests/frontend/`)
render React components with React Testing Library. `npm run test:watch` reruns
them on save. GitHub Actions runs the suite and the build on every push to
`main` and every pull request (`.github/workflows/test.yml`).

## Database

### Recreate the database from scratch

1. Create an empty MySQL 8 database (on Amazon RDS for the deployed site) and
   put its connection details in `.env`.
2. Run `backend/db/schema.sql` against it. It creates all 15 tables, keys,
   and indexes in the right order. It was generated from the live database
   after every migration below was applied, so the migrations don't need to
   be run on a new database.
3. Load the seed data from `backend/db/seeds/`, in this order:
   `about_page.sql` (the About page's sprint list) and `sponsors.sql` (the two
   starter sponsors), then optionally `sponsor_review_test_data.sql`,
   `catalog_demo_data.sql`, and `point_history_demo_data.sql` for test
   accounts and demo data. Every seed is safe to run again.
4. Create the first admin: register on the website, then in a SQL client run
   `UPDATE users SET role = 'admin' WHERE email = 'you@example.com';`.

For example, with the MySQL command-line client:

```bash
mysql -h "$DB_HOST" -u "$DB_USER" -p "$DB_NAME" < backend/db/schema.sql
mysql -h "$DB_HOST" -u "$DB_USER" -p "$DB_NAME" < backend/db/seeds/about_page.sql
```

### Migrations

Apply the required files in `backend/db/migrations/` to the database before
deploying code that depends on them. The sessions table is required on AWS,
where logins are stored in MySQL instead of memory. The point-change reports
table stores driver and sponsor reports for administrator review. The
`audit_events` table records password changes and login attempts; application
decisions are read from `driver_applications`, and point changes from
`point_audit_log`. The orders table holds catalog redemptions; a driver's
balance with a sponsor is the points that sponsor awarded minus their orders
with it that aren't canceled.

`backend/db/seeds/sponsor_review_test_data.sql` adds a test sponsor and a test
driver; see the comments at the top of that file for the logins.
`backend/db/seeds/point_history_demo_data.sql` (run after it) gives that test
driver a few weeks of demo point history for the dashboard charts.

## Deploy to AWS

Every push to `main` deploys automatically once the tests pass (the `deploy`
job in `.github/workflows/test.yml`). It can also be rerun by hand from the
Actions tab ("Tests" → "Run workflow"). It needs these repository secrets in
Settings → Secrets and variables → Actions; without them the deploy step is
skipped:

- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`: an IAM user allowed to deploy
  the stack in the CPSC 4910 account
- `SERVERLESS_ACCESS_KEY`: from the `jennagracejohnson3` Serverless dashboard
- `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `SESSION_SECRET` (and
  optionally `DB_PORT`): the same values as `.env`

Migrations are not run by the workflow. Apply new files in
`backend/db/migrations/` to the database before merging code that needs them.

To deploy by hand instead, from the repo root, with the `.env` above:

```bash
set -a && source .env && set +a && npm run deploy
```

This builds the frontend and deploys the API (`/api/*`) and the frontend
(everything else) as the `lightning-mcqueen-app` stack in `us-east-2`. The URL
stays the same across deploys.

All of the code that runs on AWS is in this repository. The stack's two
Lambda functions (`lightning-mcqueen-app-dev-api` and
`lightning-mcqueen-app-dev-frontend`) are built from `index.js`, `lambda.js`,
`frontend.js`, and the React build each time `serverless deploy` runs, and the
API Gateway routes, environment variables, and deployment bucket name are all
defined in `serverless.yml`. Nothing is edited directly in the AWS console.
