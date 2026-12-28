# Plan: admin override for three-person teams

Status: implemented and verified locally on 2026-12-28.

## Goal and scope

Add an admin switch labeled **Allow three-person teams without supervisor approval**. ON permits a third student to join through the existing invite-code flow. OFF restores the existing supervisor-approval requirement. The maximum remains three, and every unrelated restriction remains in force. Default OFF, including existing databases where the field is missing.

This is permission to join a team, not automatic team creation, supervisor assignment, project approval, or a change to supervisor project slots. It applies globally to student teams, including teams that have not selected a supervisor yet, subject to their existing join restrictions.

## Findings from the current code

- `models/Project.ts` stores `maxTeamSize`, default 2, allowed values 2 and 3.
- `config/appSettings.ts` provides `getTeamCapacity`, `DEFAULT_TEAM_SIZE`, and `EXPANDED_TEAM_SIZE`.
- `app/api/dashboard/supervisor/route.ts` handles `expandTeam`: the assigned supervisor sets the project's `maxTeamSize` to 3. Preserve this independent permission and ownership check.
- `app/api/project/join/route.ts` checks capacity inside a MongoDB transaction and guards the final update with an indexed array-position condition. Transaction retries reload the project. It also checks student authorization, invite code, fines, graded status of source and destination projects, program matching, and duplicate membership. It handles notifications, old-project cleanup, storage cleanup, supervisor slot release, and activity recording.
- `components/student/selectors/studentDashboardViewModel.ts` derives the displayed capacity and whether the invite code can be shared from the stored project capacity.
- `components/student/StudentTeamSection.tsx` currently attributes every three-person capacity to supervisor approval. That wording must distinguish the admin override.
- `components/supervisor/SupervisorProjectDialog.tsx` also displays capacity and the expansion control.
- Admin Operations already contains portal-setting switches backed by `PATCH /api/admin/portal-status`, `models/SystemConfig.ts`, and `lib/portalPause.ts`. The public status reader uses a five-second per-process cache; `app/page.tsx` refreshes it on focus.

## Behavior contract

| Setting / project | Joining behavior |
| --- | --- |
| OFF; project has no supervisor expansion | Maximum 2 |
| OFF; supervisor has expanded the project | Maximum 3, as today |
| ON; either kind of project | Maximum 3 without requiring supervisor expansion |
| Any setting; already 3 members | Reject a fourth member |
| Turn OFF with existing 3-member teams | Keep all members, project data and permissions intact |
| Unapproved 3-member team drops to 2 while OFF | A replacement third member needs supervisor approval or the override ON again |
| Supervisor approves during ON | Store the existing explicit approval; it remains effective after OFF |
| Missing setting | Treat as OFF |
| Failed settings read during joining | Return an error without changing membership; never infer permission |

Do not set every project's `maxTeamSize` to 3 when enabling the switch. That would permanently convert a temporary override into supervisor approval. Do not rewrite team records when disabling it. An existing three-member team after OFF is valid; display its actual member count without misleading text such as “3 of 2 members.” Its admission limit can still be two until approval is given.

## Design

### 1. Persistent setting and server policy

Add `allowThreePersonTeamsWithoutApproval: boolean` to the portal SystemConfig document, default false. Extend `PortalStatus`, its field selection and serialization, and the existing admin PATCH allowlist with strict boolean validation. Only administrators can change it. Update only supplied fields using `$set`; preserve pause, password and profile settings.

Keep `getTeamCapacity` backward compatible. Add a small shared pure helper for effective admission capacity: 3 when the override is strictly true; otherwise the existing normalized project capacity. Keep stored supervisor permission distinct from effective capacity everywhere.

For joining, read the setting from the database inside each transaction callback using its session. Do not use the five-second portal cache to authorize a third member. Both the early check and final guarded membership update must use the same computed capacity. Never accept permission or capacity from the request body.

Concurrency semantics: a transaction that has already read ON may finish while an admin turns the setting OFF. Newly started transactions after the acknowledged setting update must read OFF. This avoids introducing global locking on every team join. Document and test this boundary; do not promise cancellation of in-flight joins. Preserve transactional retry behavior and prove that simultaneous attempts cannot add a fourth member.

### 2. Admin switch

Use the existing Operations / Portal status control pattern, including an accessible switch, ON/OFF text, disabled loading/saving state, error feedback, and confirmation of the saved server value. No optimistic success on failed requests.

Helper text: “When ON, students may form teams of up to three without supervisor approval. When OFF, adding a third member requires supervisor approval. Existing teams stay together.”

Wire the field through `components/admin/adminDashboardTypes.ts`, `components/dashboards/AdminDashboard.tsx`, and `app/page.tsx`. Ensure the existing callback that reconstructs portal state preserves the new field. Refresh/reload must show the persisted value.

### 3. Student and supervisor displays

Use the portal-status field already refreshed by the page for client display; pass it into student dashboard props and the view-model capacity calculation. Avoid a second independent client copy of the setting in dashboard data. Review any client defaults so unavailable status does not grant expansion.

Update invite sharing to use the effective capacity. Use distinct messages for supervisor approval, temporary admin permission, and the normal approval requirement. Existing three-member teams remain visible after OFF; state that a new third-member admission needs approval if necessary. Keep all graded-project and other action locks.

Review supervisor capacity text and keep the explicit supervisor expansion control available when the project has not been approved, even while the admin override is ON. Approval must remain a durable option. If the global setting is displayed there, reuse the page's status rather than rewriting the project field.

UI refresh on focus/reload may lag the cached public setting by up to five seconds. The join API remains authoritative. After a stale-page join rejection, refresh the relevant status and explain the current limit without claiming that joining succeeded. Avoid dashboard refreshes that overwrite unsaved project drafts.

## Restrictions to preserve

- Authentication, role checks, active-account/profile requirements, portal pause and viva-access restrictions.
- Existing fine checks, program matching, invite validation, duplicate prevention and rate limiting. Do not introduce a new batch restriction or relax existing requirements.
- Graded-project locks on both the team being left and the team being joined.
- Existing team leave/reset behavior, project inheritance, supervisor notifications, activity recording, supervisor project-slot accounting, and storage/viva cleanup.
- Teacher profile editing, student profile lock, password settings, document uploads, project submission/review and registration rules.
- No new approval workflow, auto-assignment, schema change to Project, bulk migration or external service.

## Ordered implementation checklist

Each item is a later implementation task, not work authorized by this plan.

1. [ ] **Policy foundation.** Change `models/SystemConfig.ts`, `lib/portalPause.ts`, `config/appSettings.ts`, and `tests/team-capacity.test.mjs`. Accept: missing/false means current behavior; true grants exactly three; existing helper callers remain compatible. Verify the full capacity truth table and malformed inputs.
2. [ ] **Settings endpoint.** Extend `app/api/admin/portal-status/route.ts` and focused API tests. Accept: admin-only, booleans only, unrelated settings preserved, persisted value returned, cache invalidated. Verify unauthorized calls and invalid/mixed payloads cannot partially mutate settings.
3. [ ] **Join enforcement.** Update `app/api/project/join/route.ts` and focused integration tests. Accept: fresh transactional policy read, identical capacity in both guards, no write to supervisor approval, no fourth member under concurrency. Verify failures roll back membership and cleanup changes.
4. [ ] **Admin controls.** Update admin types, dashboard and page wiring. Accept: accessible switch persists, reload restores it, failures retain the previous value, other controls work. Verify through the local admin UI.
5. [ ] **Student controls.** Update student props/types, dashboard, view model and team section. Accept: invite sharing and text match permission source; disabling never hides current members or changes unrelated actions. Verify ON/OFF, approved/unapproved and existing-three-member scenarios.
6. [ ] **Supervisor and refresh behavior.** Update supervisor display/wiring only where necessary, plus stale-join error handling. Accept: explicit approval remains available and durable; status refresh does not erase drafts. Verify from separate admin, student and supervisor browser sessions.
7. [ ] **Regression validation.** Add behavior-focused tests following existing repository patterns; run `npm run test:unit`, `npx tsc --noEmit`, `npm run lint`, and `npm run build`. Run transaction integration tests against a local replica-set MongoDB with dummy users. Record actual results and any unavailable checks.

Checkpoint after tasks 1–3: default-OFF compatibility and concurrent joins verified before UI work.

Checkpoint after tasks 4–7: all acceptance cases below pass and only intended files changed. No deployment or production data mutation as part of implementation testing.

## Acceptance tests with dummy data

- OFF, unapproved two-member team: third student is blocked. ON: that student joins successfully. Both states reject a fourth member.
- OFF, explicitly supervisor-approved team: third member still joins. Approval made while ON survives switching OFF.
- Toggle OFF after a third member joins: all three retain access and their project details. Leave remains governed by existing rules; refilling the third place requires approval while OFF.
- Missing setting behaves exactly like OFF; unknown or malformed API values never enable permission.
- Non-admin callers cannot change the toggle. Saving it cannot alter other portal flags.
- Two students race to fill the third place: exactly one succeeds; the loser retains their original team and data.
- Stale student screen from ON followed by admin OFF: a new join is denied using the latest database setting. Test the documented in-flight transaction boundary separately.
- Test each existing rejection independently while ON: invalid invite, different program, applicable fine, already a member, graded source/destination, unauthorized account, portal/viva lock and exhausted rate limit.
- Successful join still sends the existing supervisor notification and performs old-project cleanup and slot accounting correctly.
- Test phone and desktop switch/team layouts, keyboard access, save failure, page reload, and focus refresh.

## Rollout and limitations

No data backfill is needed: old documents fall back to OFF. Release with the setting OFF and enable it manually after local verification. Disabling is the normal operational rollback and never dissolves teams. A code rollback would also restore old admission rules while leaving existing members in place.

This plan is based on inspection of the current local branch. It does not claim runtime verification or compatibility with unmerged changes from another branch. Before implementation, check the branch and current diff and reconcile any newer changes to the same settings/join files. No application code, database data, or configuration was changed during planning.


## Implementation verification record

- Implemented the default-OFF portal flag, admin-only boolean PATCH, accessible admin switch, page-state propagation, student admission policy and messages, supervisor capacity display, and stale-join status refresh.
- Kept the supervisor expansion field and action independent. The override does not mutate project approval or existing membership.
- Unit suite: 338 tests, 324 passed, 14 skipped, zero failures. Skipped tests require their separate integration environments.
- Focused tests with isolated local replica-set databases: 4 passed. These exercise settings authorization/validation, student invite visibility, actual transactional capacity races, rollback on failed settings lookup, missing/OFF/ON behavior, preserved approval, graded/fine/program restrictions, in-flight toggle semantics, and portal cache behavior.
- TypeScript check passed. ESLint passed with one pre-existing unused-variable warning in tests/support/portal-load-baseline-runner.mjs.
- Production build passed with a local test MONGODB_URI supplied; the first build lacked that required environment variable.
- Chrome UI checks on a fresh local production server: admin switch saves ON, survives reload, saves OFF; profile-lock switch remains visible; 390px mobile viewport has no horizontal overflow. Dummy flag restored OFF.
- Restart any already-running development server before testing because Mongoose caches its existing model schema across hot reloads. An old development process can discard the new field until restarted. Fresh production processes use the new schema.
- No production database or deployment changed. Not every unrelated workflow was manually exercised; preservation is supported by the passing regression suite and localized join-policy change.
