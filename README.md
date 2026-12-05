# JJC-R HR & Payroll

HR, attendance and payroll system for JJC-R Blueprints and Drafting Services, together with the construction project, budget and expense tools it grew from.

## Stack

- Backend: Node.js / Express (CommonJS) in `backend/`
- Database: PostgreSQL, plain SQL migrations in `infra/db/migrations` (tracked by filename)
- Web: React + Vite in `frontend/`
- Phone: Expo React Native Android app in `mobile/`, with an offline queue
- Auth: Supabase Auth. Files: Cloudflare R2 (private bucket)
- Documents: pdfmake (PDF), exceljs (.xlsx)

## Run it locally

```bash
# 1. A local database (never point a dev machine at the live one)
docker run -d --name jjcr-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=jjcr_dev -p 5432:5432 postgres:16

# 2. Install
npm run setup

# 3. Configure
cp backend/.env.example backend/.env      # then edit the values
cp frontend/.env.example frontend/.env
cp mobile/.env.example mobile/.env

# 4. Migrate (run it twice: the second run must print "nothing to apply")
cd backend
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/jjcr_dev npm run migrate

# 5. Start
npm run dev                 # backend, port 3000
cd ../frontend && npm run dev
cd ../mobile && npx expo start
```

## Tests

```bash
cd backend && npm test
cd mobile && npm test
cd frontend && npm run i18n:check && npm run build
```

Database tests need `DATABASE_URL` pointing at the local database.

## Migrations

Add a new file to `infra/db/migrations` with the next free number. Every migration must be safe to run again (`IF NOT EXISTS`, guarded `DO $$` blocks). `npm run migrate` applies the ones not yet in `schema_migrations`.

## Origin

This project was built from the BrickXBrick capstone by FourLoop() (Cebu Technological University – Main Campus), which was piloted with JJC-R Blueprints and Drafting Services, Consolacion, Northern Cebu.
