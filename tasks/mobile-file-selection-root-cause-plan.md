# Mobile file-selection failure: second investigation and targeted fix plan

Status: plan only. No implementation in this turn. User confirms the affected browser is Chrome; OS, login method and exact interruption timing remain unknown.

## Outcome and scope

Keep the original file input mounted while Chrome returns from the native document picker so the selected PDF reaches the existing change handler and can be submitted. Fix only the demonstrated interruption cause. Preserve Vercel hosting, direct browser-to-storage PUT, upload limits, signing, storage accounting, database schema, dependencies and all permission rules.

## Why the previous attempt did not resolve it

The earlier patch restores My Project and saves text before picker activation. Those measures recover after a remount; they cannot recover a File that the browser never delivered to the input. Mocked uploads and manually reloading after selection did not reproduce the native picker callback ordering. Do not repeat those tests alone and claim the phone issue resolved.

## Concrete code path found in this review

1. `components/auth/TemporaryStudentSessionGuard.tsx` calls NextAuth `update()` on visibilitychange when the document becomes visible. It also calls it every 30 seconds while visible for temporary roll-number sessions.
2. The installed `node_modules/next-auth/react/index.js` sets loading true in that explicit update path, then performs the session request. This is source evidence; do not edit node_modules.
3. `app/page.tsx` returns a full-screen loader whenever status is loading. Its renderView also renders the dashboard only when status is authenticated.
4. Consequently, session update can remove StudentDashboard and its native input. If Chrome is returning a selected file at that moment, the change may target an input that is no longer mounted. A later dashboard restoration cannot retrieve a File that never reached React/IndexedDB.

This is a concrete application-remount mechanism, not proof of the exact event ordering on the affected phone. It specifically implicates temporary password-free sessions. Normal password sessions and actual browser process restarts need separate observation. Do not generalize ordinary SessionProvider focus refetch to explicit update() without testing their actual behavior.

## Step 1: confirm before editing

- Obtain Chrome OS/version, password versus roll-number login, exact failure moment, and local Downloads versus cloud-provider PDF. Chrome alone is not enough to determine the mobile platform.
- Use the same deployed version on a physical affected phone and a small dummy PDF. Record whether a new document navigation happens or only React unmounts the dashboard.
- Locally trace picker activation, visibilitychange, explicit session update, session loading transitions, dashboard mount/unmount and file-input change. Use timestamps and event categories only; no filenames, PDF data, student details, session cookies or signed URLs.
- Reproduce with temporary login and ordinary password login separately. Delay the session response in a test to expose ordering; trigger visibility return while selection is pending. Also test the 30-second update while My Project is open.
- Establish a failing regression test showing that the same input DOM node is destroyed during explicit session revalidation. Verify the selected File is not received or retained in that case.
- If the physical failure is an actual full-document restart, or occurs independently with password login, investigate that trace before choosing a fix. Do not assume tab recovery is sufficient.

## Step 2: smallest candidate fix, conditional on confirmation

Preferred candidate: narrowly adjust rendering in `app/page.tsx` so an already authenticated student dashboard with the same existing session identity remains mounted during background session revalidation. Initial authentication still shows the loader. Both the top-level loading branch and authenticated renderView condition must be considered; changing just one is insufficient.

Use existing session state if the installed provider preserves it during update; verify this before coding. Do not add persistent session caching or preserve a prior account after identity changes. If a loading overlay is needed, render it without replacing/key-changing the dashboard or native input. Avoid broad changes to teacher/admin rendering.

Keep TemporaryStudentSessionGuard's revocation handling, polling interval and visibility checks intact unless a proven necessity requires revising this plan. Do not suppress session revalidation merely to keep the picker working. OFF, expiry, inactive accounts, identity change and sign-out must still remove protected UI/access as appropriate, and server authorization must remain authoritative.

Existing upload recovery remains a fallback. Do not rewrite draft storage, change MIME acceptance, add upload retries, change the 4MB limit, or modify upload APIs. Inspect the earlier recovery flag only for compatibility with the targeted mount-preservation change.

If keeping the current session during loading cannot preserve input identity safely, document alternatives and seek approval before changing authentication architecture. No blind retry of submissions or file uploads.

## Step 3: prove selection and submission work

Required browser/component regression checks:

- Capture the file input node before revalidation; it must remain the same connected node while the session request is pending and after successful revalidation for the same student.
- Trigger explicit update via picker-return visibility and timer, then deliver a file-selection event. Confirm File name/size/content reach the existing handler and remain available for Submit.
- Verify a second revalidation after selection does not clear the File or current form text.
- Test an initial loading session, expired session, sign-out, changed identity, revoked temporary policy and a failed session read. Do not retain access for revoked users.
- Toggle OFF during picker use: protected API access must still be denied and the temporary-session guard must end access; this is expected, not an upload bug.
- Verify password login, admin/supervisor access, profile lock, three-person team toggle, fines, viva restrictions and graded-project rules retain existing behavior.
- Test picker cancellation and selecting the same file again, browser storage denied and the earlier fallback recovery.

Physical Chrome acceptance:

- Repeat the actual failing flow on the affected device using Downloads; also use the original cloud provider if relevant.
- Test both login modes, immediate return and a picker open longer than 30 seconds, with normal and slow network.
- Confirm the selected filename appears and a real dummy PDF successfully follows the existing preparation/direct-PUT/final-submit flow on local or authorized staging infrastructure. Read the saved project and verify the PDF; mock success alone is insufficient.
- Confirm desktop upload and replacement PDF still work. Run focused tests, existing unit suite, TypeScript, lint and production build with local configuration.

## Guardrails for your friend's deployment

No Vercel config, paid services, new server, service worker, database migration, dependencies, environment-variable changes or extra polling. No proxying PDF bytes through Vercel. No changes to storage or upload signing/CORS without separate evidence and approval. Preserve other work and commit history; no automatic push or deployment.

Expected implementation footprint is app/page.tsx plus focused regression tests. A test-only reproduction harness may be added. Touch additional application files only if the demonstrated cause requires it and explain why. The existing guard should ideally require no changes.

## Limits and completion gate

Phone process eviction cannot be prevented by retaining React nodes, and files not delivered before process death still require reselection. If the original failure also occurs under ordinary password login or on a fresh page navigation, the candidate fix may not cover it.

Do not mark the original issue resolved solely because unit tests, viewport emulation or screen recovery pass. Report separately: application-remount regression fixed, physical Chrome picker verified or unavailable, and real PDF submission verified or unavailable. If physical reproduction cannot be obtained, present the uncertainty rather than another guaranteed fix claim.

Rollback should revert only the focused rendering change and its tests; it must not require data changes or infrastructure rollback.


## Final implementation result

The application bug was reproduced in local Chrome: visibility-triggered NextAuth update detached the native file input while awaiting the selected PDF. Student rendering now retains the existing dashboard/input during background session loading with the current session. Initial loading and existing revocation checks remain intact. The NextAuth v4 runtime retains session data during update even though its declared type union omits that state; the page now explicitly types that runtime value without introducing a session cache.

Verified: production build including TypeScript passed; existing suite 351 passed, 14 skipped; lint has one pre-existing warning. Production-browser regression checks passed for two session updates, selected file/text retention, account-change input removal, temporary policy unavailability and revoked access removal.

Physical-phone native picker testing remains unavailable. The real local storage-transfer test encountered a test-origin mismatch: the local bucket allows localhost:3100 while the temporary server used localhost:3101. No storage CORS or Vercel configuration was changed. A complete real PDF transfer was not verified in that test. Further testing stopped at the user's request. No push or deployment performed.
