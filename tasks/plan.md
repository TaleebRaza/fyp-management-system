# Plan: temporary student login using roll number only

Status: proposed; awaiting the user's confirmation before implementation.

## Goal

Allow an administrator to enable roll-number-only login for existing active students on viva day or any other exceptional day. OFF restores the current password login. The switch is manual, reusable, and initially OFF; it is not tied to a particular January 5 or year.

## Review scope and findings

The repository structure, module exports, and API authorization call sites were surveyed. Detailed review focused on the full affected flow: shared login form, NextAuth credentials and callbacks, API identity checks, portal settings and cache, admin controls, student dashboard entry, account lifecycle, activity logging, viva restrictions, and existing authentication tests. This is a feature-impact review, not an exhaustive line-by-line audit of every unrelated module.

Relevant current behavior:

- `components/auth/LoginView.tsx` is shared by students, supervisors, and admins. It requires a password in both the form and submit handler.
- `app/api/auth/[...nextauth]/route.ts` also requires a password, checks account/IP cooldowns before user lookup, normalizes roll numbers, checks active accounts and portal/viva restrictions, verifies passwords, and records login activity/counts.
- JWT sessions last eight hours. `lib/security/auth.ts` checks active status and per-user `sessionVersion` on protected API requests. JWT/session callbacks currently do not revalidate a login-mode setting.
- `models/SystemConfig.ts`, `lib/portalPause.ts`, and the public/admin portal-status endpoints already support shared portal settings. The helper caches settings for five seconds in each application process.
- `app/page.tsx` loads public portal status on mount and focus. Its portal-update callback explicitly rebuilds the status object; new fields must be preserved there.
- `components/dashboards/AdminDashboard.tsx` has an Operations > Portal status section suitable for the toggle.
- Starting a student's assigned viva can restrict that student's portal access. The restriction is enforced during login and later API access; `useVivaAccessRestriction` also checks on mount/focus.
- Student email changes independently require the current password and email verification. Registration, password recovery, imports, and account deactivation have separate policies that must continue to work.
- Existing tests cover throttling order, portal pause/cache, password/session behavior, roll normalization, and viva restrictions. Some assert exact source structure and need updating alongside behavioral tests.

## Product behavior

| Situation | Expected result |
| --- | --- |
| Initial deployment or missing setting | OFF; current password login remains available |
| OFF | Existing shared roll-number/username and password form |
| ON, Student sign-in selected | Roll number and Sign in only; no password field or forgotten-password prompt |
| ON, Supervisor / Admin sign-in selected | Username and password form; password always verified |
| ON, active existing student | Roll number grants the student's usual access, subject to existing restrictions |
| Unknown roll number, inactive account, or staff account submitted through Student sign-in | Rejected; no new account and no staff access |
| Portal paused | Administrator password login remains accessible; student and supervisor access remains blocked |
| Student's assigned viva is active and access-restricted | Existing viva restriction still applies |
| Imported student with incomplete profile | Existing profile-completion screen after successful login |
| Student has fines or restricted project actions | Existing fine and workflow rules still apply |
| Student email/password recovery | Existing password/OTP requirements and pause settings continue to apply |
| OFF after roll-number sessions exist | Those temporary sessions lose server access; UI requests password sign-in |
| ON again later | New roll-number sessions allowed; old revoked sessions never regain access |
| Password-authenticated session exists | Toggle changes alone do not end it |
| Save fails | Switch shows last confirmed state and an actionable error |
| Setting cannot be read | Never grant roll-number access on an error; show retry/password option |

When ON, default the login card to Student sign-in and provide a clearly visible Supervisor / Admin option. Do not query an account's role while the visitor types. The selected form expresses intent; the database account role is authoritative.

Admin label: **Student login without password**.

Admin explanation: **When enabled, existing active students can sign in using only their roll number. Anyone who knows a student's roll number can access that account while this is enabled.**

Show the confirmed ON/OFF state in Portal status and a notice on the admin overview while ON. Disable the switch while loading/saving and show errors without falsely reporting success. An accessible switch must support keyboard operation and expose its checked state. No automatic date schedule or expiry is included in the proposed scope.

## Design decisions

### 1. Persistent setting with a version

Add `studentPasswordlessLoginEnabled` (default false) and `studentPasswordlessLoginVersion` (default zero) to the existing portal config record. Treat absent fields as OFF/version zero; no student password migration or bulk account update is needed.

Implement a small server policy helper, tentatively `lib/studentLoginPolicy.ts`, with fresh database reads for authentication decisions. Keep the existing portal cache for its existing uses. Expose the public enabled flag through `/api/portal-status`; never expose student account details or rely on this public UI response to grant access.

Extend `/api/admin/portal-status` PATCH with strict validation and allowlisted settings. Preserve its existing password-reset setting behavior. Use a conditional, atomic update that changes the mode and advances the version together when the mode transitions. Return the saved state. Invalidate the existing UI/status cache after writes. A stale admin version should receive a conflict and reload rather than silently overwrite another admin's change. Handle first-record creation safely using the unique config key.

### 2. Server-enforced student login

Keep the existing NextAuth credentials provider and add an explicit login intent such as `student-rollno`. Requests without that intent follow the existing password path, including existing clients.

For roll-number intent: validate bounded input, preserve cooldown checks before account lookup, normalize the roll number with the existing helper, and require an existing active database account whose role is exactly `student`. Read the current policy from the database and require it to be enabled. Preserve portal-pause and viva checks. Never infer permission from a client role or enabled flag.

Only this authorized branch skips password verification. Do not replace passwords, insert a default password, or run password rehashing on this branch. Standard password login remains valid and verifies the supplied password even while the toggle is ON. Keep login counts and activity records for successful logins.

Give mode-disabled/stale-form failures a recognizable code so the UI can refresh and ask for a password. Keep invalid-account failures generic. Missing or malformed roll numbers must not produce an unbounded lookup.

### 3. Turning OFF ends temporary access

Recommended behavior, subject to the user's approval of this plan: store the authentication method and policy version in server-issued JWTs. Treat existing tokens without these fields as ordinary password sessions.

Check the fresh setting/version in `getCurrentUser` for temporary student sessions, covering callers of both `getCurrentUser` and `requireCurrentUser`. OFF, version mismatch, malformed temporary claims, inactive users, and existing `sessionVersion` invalidation all reject access. A version change prevents an earlier temporary session from reviving after OFF -> ON.

Also communicate temporary-session invalidation through the NextAuth session path and a small browser session watcher. Check on focus and at a modest interval only for temporary sessions (target 30 seconds while visible), then sign out and explain that password sign-in is required. Server rejection does not depend on browser polling. Do not invalidate a session solely because a client/network request failed.

Policy reads after the successful OFF write must deny temporary access across application instances. A login already in flight must retain the version it actually authorized against; it must not silently acquire a newer version. Recheck before returning a temporary login where practical, and reject stale sessions on their first API request. Already-authorized in-flight operations cannot be retroactively undone by the switch.

### 4. UI synchronization

Pass the public setting through `app/page.tsx` and the admin prop types. Preserve all settings when updating local portal state.

Refresh public status on initial load, focus, and a modest visible-login-page interval (target 30 seconds). Account for the existing five-second UI cache; it is display-only. If a student submits an old passwordless form after OFF, the server rejects it and the form restores password entry with an explanation. UI loading or read failure must never imply passwordless mode is available. Keep staff password login accessible during status loading/error and portal pause.

Clear form errors and obsolete password state appropriately when switching forms. Keep the current responsive layout, light/dark styling, and password-reset availability rules. Normal registration still creates an account with a password.

### 5. Activity and operational behavior

Record separate enabled/disabled admin actions and identify roll-number sign-ins in the existing activity feed. Update its action labels alongside the action union. Preserve login counters and ordinary login/logout records. The existing feed keeps only the latest 100 entries; do not present it as a permanent audit archive.

Keep existing account/IP failure limits. Verify that successful students sharing one lab IP do not consume a failure-only quota. A previous failed-login cooldown remains in force; the toggle does not clear it.

Roll-number knowledge is sufficient access while ON. Rate limiting cannot establish which person typed a valid roll number. The feature grants normal student permissions and does not create a viva-only/read-only account type.

## Implementation order

Detailed tasks and checks are in `tasks/todo.md`:

1. Persist the setting, implement fresh policy reads, and provide protected updates/public display state.
2. Implement and test the explicit student login branch.
3. Enforce temporary-session revocation on protected APIs.
4. Add session invalidation feedback in the browser.
5. Add the admin switch and conditional login form.
6. Add activity labels and admin overview visibility.
7. Run integration/browser checks and document operation.

## Verification matrix

- OFF: correct password succeeds; wrong/missing password fails for every role.
- ON: active student + normalized roll number succeeds without a password; unknown/inactive/staff accounts fail on the student branch.
- Staff password login works in both states; tampered client role/mode values cannot change database authorization.
- Password verification is never called on an authorized roll-number branch, and stored password values remain identical afterward. The original password works after OFF.
- Rate limits precede account reads; successful classroom login waves and cooldown behavior remain consistent.
- Missing config, database errors, bad PATCH bodies, unauthorized users, cross-origin mutations, failed saves, and conflicting admin updates behave as specified.
- Portal pause, active viva lock, incomplete profile, fines, registration, imports, password-reset pause, and password/email credential changes retain their established behavior.
- OFF rejects temporary sessions on protected API calls and leads to browser sign-out; password sessions remain valid.
- OFF -> ON never revives old temporary cookies; concurrent mode changes and in-flight logins are covered.
- Two application instances: a warm UI/status cache cannot authorize a disabled login or session.
- Two browsers: admin toggles while a student's form is open; error recovery is clear and no refresh is required to eventually update the form.
- Mobile/desktop, light/dark, keyboard switch operation, and staff access are checked.

Use focused behavioral tests first, then `npm run test:unit`, `npm run lint`, and `npm run build`. Run relevant integration tests against disposable local fixtures and explicitly distinguish passed tests from skipped database-dependent tests. Exercise the real NextAuth sign-in/session flow in browser checks. Do not run destructive fixture scripts against real student data.

## Rollout and rollback

Deploy with the setting OFF. Verify password login for all roles first, then exercise ON/OFF with a test student and a separate admin browser before viva day. Turn ON manually for the event and OFF when finished. No automatic January 5 activation is planned.

For normal rollback, turn OFF and verify temporary sessions are rejected. A code rollback to a version that does not understand the temporary JWT claims must first make those sessions unusable (for example, an explicitly approved student-session revocation). Merely removing the UI or reverting the code is not a sufficient session rollback.

## Approval scope

The user requested a plan now and code only after confirmation in the next message. No implementation or tests were run as part of preparing this proposal. Approval should cover the manual global student toggle, separate staff form while ON, preservation of current viva restrictions, and the recommended revocation of temporary sessions when OFF.
