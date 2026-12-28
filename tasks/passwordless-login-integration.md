# Passwordless student login integration

Integrated the existing feature from commit b65f17e on feature/student-rollno-login into the current feature/new-task working tree. No branch switch, merge commit, commit, push or deployment was performed.

Preserved the current profile lock, three-person team override and mobile upload recovery. Shared admin portal settings, types and page callbacks include all settings. Login control is in Admin > Operations > Portal status, labelled Student login without password. Missing setting defaults OFF.

Validation:
- Full suite: 365 tests, 351 passed, 14 skipped, zero failures.
- Focused cross-feature tests: 32 passed, one database integration test skipped without its opt-in environment variable.
- TypeScript and production build passed using local test configuration.
- ESLint passed with the existing unused-variable warning in tests/support/portal-load-baseline-runner.mjs.
- Local production Chrome test with seeded dummy accounts: all three switches visible, student signs in with roll number only while ON, OFF revokes the temporary session and protected API access, normal password login returns. Passwordless setting restored OFF.

Restart an existing dev server to load the new Mongoose configuration fields. No production data was changed. All code remains uncommitted so the user can review and push all features together. Include the types directory when staging the combined changes.
