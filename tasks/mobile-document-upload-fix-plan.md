# Focused plan: mobile document upload interruption

Status: focused client recovery implemented; original physical-phone reload trigger remains unconfirmed.

## Only requested outcome

Fix the reported mobile case where selecting/uploading a project PDF refreshes the page or returns the student to Home and prevents completion. Preserve your friend's existing Vercel deployment and upload engineering. Do not fix unrelated issues.

## Findings and uncertainty

The student navigation hook initializes to Home on each mount, so a reload/remount loses the My Project screen. The file-selection handler does not explicitly refresh or navigate Home. The actual trigger still needs reproduction on an affected phone. Existing text and PDF draft recovery should be reused. Restoring the tab alone must not be presented as proof that uploading is fixed.

## Strict boundaries

- No Vercel, hosting, environment-variable, runtime, dependency or deployment changes.
- No database schema, authentication/session, storage provider, signed URL, CORS, storage accounting, upload size, retry or API architecture changes.
- Keep direct browser-to-storage upload. Never send PDF bytes through a Vercel function as part of this fix.
- No new server, service worker, background service, polling, paid service or persistent connection. No extra database traffic for recovery.
- Preserve the 4MB PDF limit, server file validation, access permissions, fines, viva locks, profile restrictions, team settings, supervisor approvals and project workflow.
- Defer the previous plan's MIME compatibility work, generic storage hardening, progress indicators and unrelated cleanup unless reproduction proves one directly causes this reported failure.
- If a server/hosting/shared infrastructure change appears necessary, stop and present evidence and a revised plan for approval.

## Step 1: identify the exact interruption

Use an affected phone and a dummy PDF below 4MB. Record browser/OS, in-app versus normal browser, file provider, and whether failure happens when opening the picker, returning from it, or pressing Submit. Distinguish actual reload, dashboard remount, login redirect and browser exit.

Inspect browser errors/network requests locally where available. Do not add production telemetry or log documents, signed URLs or personal details. If the phone is unavailable, report the limitation and distinguish simulated recovery tests from reproduction.

Acceptance: identify the smallest affected path. Do not guess at changes to authentication or hosting.

## Step 2: make the smallest demonstrated correction

Candidate files, only as needed:

- components/student/hooks/useStudentDashboardNavigation.tsx
- components/student/hooks/useStudentProjectDraft.ts
- components/student/StudentProjectSubmissionSection.tsx
- components/dashboards/StudentDashboard.tsx for minimal wiring

If reload/remount is confirmed, retain a per-user My Project recovery marker in guarded sessionStorage for the interrupted document-selection flow. Do not change persistence for every dashboard tab. Clear the marker on intentional navigation away, confirmed successful submission and existing explicit project reset/leave behavior. Fresh sessions still enter normally. Permissions remain authoritative.

Reuse current text/PDF draft storage. If the latest text is demonstrably lost before picker activation, flush it through the existing draft mechanism immediately before opening the picker. If an asynchronous restore demonstrably overwrites a newly selected file, use a local revision guard in the student draft hook. Apply only changes necessary for the reproduced failure.

Do not modify the shared storage helper by default. If it is the proven cause, document affected consumers and propose the smallest correction before broadening scope.

When the actual File cannot be restored, keep the text and project screen and ask for PDF reselection. A filename alone is not a recovered file. Preserve drafts on failure and retain existing success/reset cleanup.

Acceptance: student can complete the existing upload flow after the original interruption. Intentional navigation works. Address any proven application reload trigger rather than only hiding its effect.

## Step 3: focused verification

- Reproduce the original phone sequence before and after using the same dummy PDF.
- Test picker cancellation, selection, background/return and simulated reload/remount.
- Confirm actual file recovery or a clear reselection request, preserved text and server-confirmed successful submission.
- Test unavailable browser storage: recovery failure must not block ordinary in-memory upload.
- Check intentional Home navigation, another user's login, successful submission and reset/leave do not resurrect stale files or the upload screen.
- Smoke-test desktop upload and PDF replacement. Confirm the same preparation request, direct PUT and final submission are used, without polling or server-side PDF transfer.
- Confirm existing permission/restriction checks remain effective.
- Add only focused tests for changed behavior. Run existing unit tests, TypeScript, lint and production build with local test configuration. Record pre-existing failures separately.

## Limitations and practices

A website cannot stop a phone killing a browser under memory pressure. If the process dies before the picker returns a File, the website cannot save it; the student must select it again. Browser storage can be unavailable or evicted, so recovery is best effort. These limitations do not justify hosting changes.

Desktop mobile emulation does not reproduce native Android/iPhone picker behavior. Record physical-device results honestly. A minimal diff and regression tests reduce risk but cannot guarantee zero regressions.

## Review, rollout and rollback

Check the branch and current diff before implementation. Preserve your friend's work and existing three-person-team changes. Do not reset, merge, push or deploy unrelated work.

Report the confirmed cause, exact changed files, test results and remaining limitations. Review the diff for scope violations. Use the normal Vercel deployment process later; this task adds no hosting requirement or deployment configuration.

Rollback should only revert this focused change, with no database migration or project-data rewrite. This turn updates the plan file only; implementation requires a later instruction.


## Implementation record

Implemented only the student PDF recovery path: four existing student UI/hook files, a small browser-only recovery-marker helper, and focused tests. The earlier team-toggle work remains intact.

- Opening the native picker synchronously flushes text through the existing draft mechanism and writes a tab-local, per-user recovery marker.
- A dashboard remount with that marker opens My Project. Ordinary navigation remains session-local as before; intentional navigation away clears recovery.
- Existing IndexedDB PDF restoration is reused. If no actual File is restored, the form asks for reselection before submission rather than silently reusing a different server PDF.
- Picker cancellation does not clear an existing File. Confirmed submission, logout and explicit reset/leave reuse existing draft cleanup to clear recovery. No changes to shared storage, upload requests, authentication, permissions or hosting.
- Unit suite: 341 tests total, 327 passed, 14 skipped, zero failures. Seven focused recovery/draft tests also passed after the final cleanup adjustment.
- TypeScript passed. Full ESLint passed with one existing unused-variable warning in tests/support/portal-load-baseline-runner.mjs.
- Simulated Chrome at 390px width demonstrated that reload after picker activation restores My Project and the latest title, and that a selected PDF restores from IndexedDB. Physical Android/iPhone picker behavior was not tested.
- The native phone reload trigger is not proven fixed: these changes correct the confirmed loss of screen/draft recovery when that interruption happens. Browser process termination before a File is returned still requires reselection.
- No production data, infrastructure settings, dependency or deployment changes.


Final verification: production build passed. A fresh local production server with Chrome at mobile width passed picker-interruption recovery, actual IndexedDB File restoration, the existing prepare/direct-PUT/submit sequence using mocked upload responses, success-marker cleanup, and intentional Home navigation cleanup. No real document submission was made in that browser test. A separate physical-phone check and real storage submission remain necessary before claiming the original phone trigger is resolved.
