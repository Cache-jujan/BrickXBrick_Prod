# CA2 plan: request, approve, release (phone and web)

Read first: routes/workforce.js (crew, scoping by siteManagerId/projectManagerId), routes/payRuns.js (notify, release, photo upload via inspectUpload), lib/cashAdvances.js (CA1), mobile components/crew-list.tsx, app/site-manager/visits.tsx, app/manager/approvals.tsx (P2/R3 extension point), web Payroll pages and WorkerProfilePage (advances tab was "coming soon").
Migration 085 (placeholder number in the prompt): notice types CashAdvanceRequested/Approved/Rejected/Released and entity type CashAdvance.

Rules built (routes/cashAdvances.js, /api/cash-advances):
- POST /: Site Manager or PM for a worker on their own project (assigned today, or recorded there in the last 14 days); HR only for office/OJT staff; worker must be employed today. Amount in pesos (0 < x <= 100,000). Note required unless today (Manila) is the CA day setting. A PM's own request is Approved on the spot with approvedBy = the PM and goes to HR; otherwise the PM of the project is told (the GM for office staff).
- approve / reject: the PM of the request's project or the GM (office staff: GM only, since they have no project). Approved amount <= requested; installment <= approved. Reject needs a reason. Both audited and notified (requester + HR).
- cancel: the requester withdraws while it is still waiting.
- slip-photo + release (HR): inspectUpload on the photo; release writes the one 'advance' ledger row for the approved amount in the same transaction; a second release is refused (409).
- GET /mine (status and typed amount only, plus caDay/isCaDay for the phone), /pending (with the worker's balance), /to-release, /balances, /worker/:id/ledger (HR, GM; a PM only for people assigned to their projects; the Site Manager gets 403 for all of these).
Phone: Crew list has "Ask cash advance" per worker -> request screen (online only); Visits tab has a Requests segment with status chips and Withdraw; Manager Approvals lists pending advances (PM own projects, GM all) with Approve (amount, installment) / Reject (reason); notices open the right place.
Web: /payroll/cash-advances (To approve, To release with slip photo, Balances), worker profile Cash advances tab shows the ledger with running balance.
Tests: backend/test/cashAdvanceFlow.test.js (11) and mobile lib/sync/test/cash-advance.test.mjs (4).
Not done / decisions: the Site Manager never sees what was approved or any balance (money rule). The phone request needs a connection (not queued offline) because the approval needs a live answer.
