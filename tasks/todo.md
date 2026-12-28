# Tasks: temporary student roll-number login

Status: awaiting user confirmation. All tasks below are proposed, not implemented.
Design and behavior: `tasks/plan.md`.

## Task 1: Persist and expose the policy

Dependencies: none. Scope: medium.

Likely files: `models/SystemConfig.ts`, new `lib/studentLoginPolicy.ts`, `lib/portalPause.ts`, `app/api/admin/portal-status/route.ts`, new `tests/student-login-policy.test.mjs`.

- [ ] Missing policy is OFF; fresh policy reads do not use the five-second display cache.
- [ ] Admin-only, same-origin, validated PATCH atomically changes enabled/version state and preserves unrelated settings; stale updates return conflict.
- [ ] Public portal status includes only the new display flag, and admin writes invalidate its existing cache.

Verification: focused policy/API behavior tests, including missing config, failed reads, first creation, duplicate saves, and concurrent updates.

## Task 2: Add explicit student roll-number authentication

Dependencies: Task 1. Scope: medium.

Likely files: `app/api/auth/[...nextauth]/route.ts`, `types/next-auth.d.ts`, new `tests/student-passwordless-login.test.mjs`, `tests/login-read-order.test.mjs`, `tests/login-rate-limit-structure.test.mjs`.

- [ ] Only active existing database-role students can use explicit roll-number intent while the fresh policy is enabled.
- [ ] Ordinary password verification, cooldown ordering, portal/viva restrictions, login counts, and stored passwords behave as specified.
- [ ] Temporary authentication method and policy version are issued only by the server; stale-mode errors can refresh the UI.

Verification: behavioral credentials-provider tests for both modes/all roles, missing/wrong credentials, account states, legacy roll normalization, restriction checks, and toggle/login races.

## Checkpoint: authentication

- [ ] Focused tests pass; no password-value changes occur on roll-number login.
- [ ] Server decisions are independent of browser flags and cached display status.

## Task 3: Reject expired temporary sessions on APIs

Dependencies: Task 2. Scope: small.

Likely files: `lib/security/auth.ts`, new `tests/student-login-session.test.mjs`.

- [ ] `getCurrentUser` rejects temporary sessions when policy is OFF or its version no longer matches.
- [ ] Existing active-account/sessionVersion checks continue to apply, and ordinary password sessions remain compatible.
- [ ] OFF -> ON does not revive a previous temporary session; callers of both shared auth helpers are covered.

Verification: guard behavior tests with old/new cookies, missing claims, inactive accounts, changed credentials, read failures, and concurrent policy transitions.

## Task 4: Show temporary-session expiration in the browser

Dependencies: Task 3. Scope: medium.

Likely files: `app/api/auth/[...nextauth]/route.ts`, `types/next-auth.d.ts`, `app/Providers.tsx`, new `components/auth/TemporaryStudentSessionGuard.tsx`, new `tests/student-login-session-ui.test.mjs`.

- [ ] Session responses communicate revocation without permitting protected API access.
- [ ] Temporary student sessions check on focus/visible polling and return to password sign-in with an understandable message.
- [ ] Network failures do not masquerade as policy revocation; password sessions do not acquire unnecessary polling.

Verification: real session flow with two browser contexts, invalidation, background/focus behavior, and network-error recovery.

## Checkpoint: revocation

- [ ] Protected requests fail after OFF, independently of browser refresh.
- [ ] Browser sign-out is understandable; ordinary student/staff sessions stay valid.

## Task 5: Connect the admin switch and login form

Dependencies: Tasks 1, 2, and 4. Scope: medium.

Likely files: `components/dashboards/AdminDashboard.tsx`, `components/admin/adminDashboardTypes.ts`, `app/page.tsx`, `components/auth/LoginView.tsx`, new `tests/student-login-controls.test.mjs`.

- [ ] Accessible admin switch shows confirmed state/loading/save errors and explains the roll-number access consequence.
- [ ] ON defaults to student roll-number-only form with a visible staff password option; OFF restores the current form.
- [ ] Status refresh, stale submissions, portal pause, mode switching, and immutable local state updates behave correctly.

Verification: mobile/desktop and keyboard browser checks, two-tab stale forms, failed save/read, staff access in both modes, and existing password-reset controls.

## Task 6: Make temporary mode visible in admin activity

Dependencies: Tasks 1, 2, and 5. Scope: medium.

Likely files: `lib/portalActivityLogPolicy.ts`, `components/admin/AdminActivityLogsPanel.tsx`, `components/admin/AdminOverviewSection.tsx`, `components/dashboards/AdminDashboard.tsx`, `app/api/admin/portal-status/route.ts`.

- [ ] Enabled/disabled changes identify the admin and appear with clear labels; roll-number sign-ins are distinguishable using the existing feed.
- [ ] Admin overview visibly indicates that temporary student login is ON.
- [ ] Existing activity retention and ordinary login counts/entries remain consistent.

Verification: existing activity tests plus assertions in the new login/policy tests; inspect labels in the admin UI. Wire the login action in Task 2's route after adding the action type, without unrelated refactors.

## Task 7: Verify operation and record instructions

Dependencies: Tasks 1-6. Scope: medium.

Likely files: new `tests/student-login-policy.integration.test.mjs`, its local fixture support file, a focused browser-flow test, `README.md`, and this checklist.

- [ ] Full plan verification matrix passes against disposable local fixtures, including multiple app instances and old-token revival prevention.
- [ ] Existing unit suite, lint, and build pass; skipped integration checks are explicitly reported.
- [ ] Document manual event-day ON/OFF operation and session-aware rollback.

Verification: focused tests, `npm run test:unit`, `npm run lint`, `npm run build`, relevant local integration tests, and real NextAuth browser flows. No production data or live deployment is required for implementation verification.

## Completion checkpoint

- [ ] User has confirmed the plan before implementation starts.
- [ ] Acceptance criteria and runtime checks pass; any limitations are documented.
- [ ] Final diff is limited to this feature and documentation.
- [ ] Present the completed change and verification results for review.
