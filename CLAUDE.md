# CLAUDE.md: JJC-R HR & Payroll (BrickXBrick_Prod)

You are working in the BrickXBrick_Prod repo (Cache-jujan/BrickXBrick_Prod). It is an HR, attendance and payroll system for JJC-R Blueprints and Drafting Services, built on a copy of the BrickXBrick capstone (BrickXBrick_CAP2). Never touch the capstone repo or its services.

## How every session works (auto mode, unattended)

1. Read `PROGRESS.md`. Take the first session that isn't done and open `prompts/session-N.md`.
2. Do every item in that file, in its order, on branch `session-N`. One commit per item.
3. Before an item, write a short plan to `docs/plans/<ITEM>.md`, then build it. Don't wait for approval.
4. If something is unclear, read only that item's section in `IMPLEMENTATION_PLAN.md`. Don't guess. If the plan doesn't answer it either, choose the option that changes the least existing code. Record that choice in `PROGRESS.md` under "Defaults to confirm".
5. If an item needs an input that isn't in `inputs/`, follow its BLOCKED-INPUT instructions and continue with the next item. Never invent client data, expected pay figures or sheet layouts.
6. Finish with the recheck at the end of the session file (tests, "Done when" lists, UI skills on the screens you touched, security review), then update `PROGRESS.md`.
7. Never push to or merge `main`, and never use `git push --force`. The owner reviews each session branch.

If `IMPLEMENTATION_PLAN.md` or a prompt says something different (wait for an OK, migrations from 100, the fresh baseline B3), this file wins.

## Database for this build: local only

- Never run `npm run migrate`, or any SQL, against the Neon database in `backend/.env`. That is the live Prod database.
- Use the private Postgres 16 cluster in WSL (no Docker, no sudo), on port 5433 (a Windows Postgres owns 5432): `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/jjcr_dev` for migrations and database tests.
- After a restart, check it with `wsl -e bash -c 'pg_isready -h 127.0.0.1 -p 5433'`. If it is down, start it with: `wsl -e bash -c 'cd ~/pgjjcr && /usr/lib/postgresql/16/bin/pg_ctl -D data -o "-p 5433 -c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp" -l log.txt start'`.
- Every migration must pass CI's check: a second `npm run migrate` prints "nothing to apply".
- If the local database can't be reached, stop the database steps, write the migrations and tests anyway, and mark the item PARTIAL (needs DB run) in `PROGRESS.md`. Never fall back to the Neon database.

## Mobile

- `mobile/CLAUDE.md` points to `mobile/AGENTS.md`: read the versioned Expo docs it names before writing phone code.

## Stack

- Backend: Node/Express in `backend/src`, CommonJS.
- Database: Postgres on Neon, plain SQL migrations in `infra/db/migrations` (`npm run migrate`, tracked by filename in `schema_migrations`). There is no Prisma, whatever the README says.
- Auth and storage: Supabase Auth; Cloudflare R2 private bucket.
- Documents: pdfmake for PDFs; exceljs for .xlsx.
- Web: React + Vite in `frontend/src`.
- Phone: Expo React Native Android app in `mobile/`, with an offline SQLite queue (100 entries / 72 hours).

## Design rules (from the HR & Payroll System Plan)

- Workers are person records, not logins. Each person has one permanent record; stints, rates and site assignments are dated history. Nothing is deleted.
- Anything that counts toward pay is insert-only, enforced by database triggers and not only by app code. That covers attendance lines, released payslips and their lines, cash advance ledger entries, corrections and audit events. Fixes are new linked records, never edits.
- Money is computed on the server in integer centavos (or NUMERIC), never JavaScript floats. Net pay is rounded to the peso.
- The Site Manager sees hours only, never money. A PM sees only projects where `projects.projectManagerId` is theirs. GM and HR see everything.

## Code rules for every item

1. Read every file the item names before changing anything, and follow the patterns already there:
   - `inputRules.js` for typed input
   - `httpError` for errors
   - `withTransaction` (`lib/db.js`) for multi-step writes
   - `notify()` (`lib/notify.js`) for notifications
   - `requireRole` for access
   - `t()` and i18n keys in `shared/i18n/messages.json` for any text the user sees, in English and Bisaya (`npm run i18n:check` in frontend)
2. The server is the authority. Web and phone checks only help the user earlier.
3. Migrations:
   - Session 1 does not build the fresh baseline (B3 is skipped). The existing migrations 001-075 stay.
   - A new migration takes the next free number after the highest existing file (076, 077, ...). The numbers written in the prompts (100, 101, 102, 110, 120, ...) are placeholders: use the next free number, in order.
   - Every migration must be safe to re-run: IF NOT EXISTS, guarded DO $$ blocks, NOT VALID for new CHECKs on old rows. Copy the style of the existing files.
4. Shared helpers to reuse:
   - Who changed what is written with `recordAudit()` / `recordAudits()` from `lib/audit.js`, on the caller's transaction client. That gives one audit_events row per changed value (field, oldValue, newValue, plus the reason when the person gave one).
   - Every upload goes through `lib/fileSafety.js` `inspectUpload()`.
   - Offline work checks the phone clock with `lib/clockCheck.js` (`lastServerSeenAt`).
5. Add or extend tests:
   - in `backend/test` (node:test) for every backend rule
   - in the `mobile/lib` tests when phone logic changes
   Run them and keep them green.
6. Where an item says "find", search the code first, and write which file you found in the item's plan file.
7. Never put real worker names, rates or pay from the client's Excel into the repo, tests or fixtures. Only anonymized data from `inputs/` goes into fixtures. The client's workbook itself is never committed.
8. Commits:
   - one commit per item, with a message like `feat(w1): workforce tables and rules`
   - do NOT add Co-Authored-By or Claude-Session lines
9. Every item gets a line in `PROGRESS.md` with its commit hash, the files it changed, and a short manual test the owner can do in the browser or on the phone.

## Where things are

| File | What it is |
| --- | --- |
| `IMPLEMENTATION_PLAN.md` | The full plan: why each item exists, what exists today, what changes. Reference only; read the one section you need. |
| `prompts/session-1.md` ... `session-5.md` | The work, five sessions. |
| `PROGRESS.md` | What's done, blocked, defaulted and left for later. Update it as you go. |
| `inputs/` | Anonymized client inputs (fixtures, headers, payslip layout, sample CSV). Read `inputs/README.md`. |
