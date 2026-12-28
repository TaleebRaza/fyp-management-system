# Student profile edit lock

Planning only, for branch `feature/new-task`.

## Current behavior found in source

Admin → Operations → Portal status already has a control backed by `profileUpdatesPaused`. The student profile screen uses it for name, email, program and batch. The student dashboard API checks the setting for profile mutations, and the dedicated email route checks it too. The shared authorization helper also changes how it treats incomplete profiles during a pause. These findings are from source inspection. Runtime behavior still needs verification.

## Required behavior

The requested UI is a dedicated ON/OFF switch labeled **Lock student profile editing**. Use the existing profile setting as its single source of truth. ON blocks only students editing their own name, email, program and batch, including edits submitted through profile completion. Viewing the profile stays available. If another editable field is discovered, confirm it belongs to the student profile before adding it to the lock.

Changing this switch must neither grant nor remove permissions for any non-profile action, including for students with incomplete profiles. Treat any change to those permissions as a regression. Test teachers’ own profile editing and admin corrections independently.

- ON freezes existing students’ personal and academic profile fields. Students can view their details. An open editor or pending email verification must not let a student save after the lock takes effect.
- OFF restores ordinary editing, including existing cooldowns, validation and email verification. Switching either way must not modify any student record.
- The lock applies only to student self-service. Teachers retain their normal permissions, and admins can correct the printed list when authorized. Registration, password recovery, login, team membership and project work keep their existing independent rules.

## Work proposed for the next turn

1. Exercise the existing admin control first. Verify its default is OFF for older databases, only admins can save it, failed saves show the actual state, and changes persist after reload. Reuse the existing setting and endpoint.
2. Inventory every student-writable profile field and entry point. Test name, program, batch, email request and confirmation, and initial profile completion. Confirm each write is denied on the server while ON and the stored values are unchanged. Test turning the lock on after an editor opens or after an email code is sent.
3. Check timing across two server instances. Portal status uses a per-process cache. Verify a student cannot save using a stale OFF value after an admin successfully enables the lock. If needed, tighten the write-time check for profile mutations only.
4. Exercise an imported student with an incomplete profile. While ON, avoid forcing that student into a form they cannot save. Check that skipping completion does not grant actions whose existing prerequisites are missing. Verify completion resumes after OFF.
5. Check both roles in separate browsers. Verify the student sees readable locked fields and a reason, teachers retain normal access, and an admin can still correct a student record. Check that changing the lock leaves portal pause and password reset settings intact.
6. Run the existing portal-pause and student-email tests, then add behavioral coverage only for gaps. Verify normal student project and viva access in both modes. If the existing feature meets these checks, close the task without duplicating it. Otherwise fix only the demonstrated gaps and run the regression suite.

## Limit

This control freezes student edits to existing records. It does not freeze new registrations, admin corrections or batch promotions. Those operations can still change the roster after printing and are separate administrative decisions.
