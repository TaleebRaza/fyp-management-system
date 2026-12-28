import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('portal pause is server-enforced and keeps only admin access', async () => {
  const [proxy, auth, authGuard, registerRoute, adminRoute, login] = await Promise.all([
    readFile(new URL('../proxy.ts', import.meta.url), 'utf8'),
    readFile(new URL('../app/api/auth/[...nextauth]/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../lib/security/auth.ts', import.meta.url), 'utf8'),
    readFile(new URL('../app/api/register/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../app/api/admin/portal-status/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../components/auth/LoginView.tsx', import.meta.url), 'utf8'),
  ]);

  assert.doesNotMatch(proxy, /fetch\(new URL\('\/api\/portal-status'/);
  assert.match(authGuard, /currentUser\.role === 'admin' \? Promise\.resolve\(null\) : getPortalPause\(\)/);
  assert.match(authGuard, /if \(portal\?\.paused \|\| vivaAccessRestricted\) return null/);
  assert.match(registerRoute, /code: 'PORTAL_PAUSED'/);
  assert.match(auth, /portal\.paused && user\.role !== 'admin'/);
  assert.match(adminRoute, /requireCurrentUser\(req, \['admin'\]\)/);
  assert.match(login, /Administrator access only/);
  assert.match(login, /!portalPaused && <div/);
});

test('admins can pause profile edits while students retain dashboard access', async () => {
  const [adminRoute, studentRoute, emailRoute, authGuard, adminDashboard, profile] = await Promise.all([
    readFile(new URL('../app/api/admin/portal-status/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../app/api/dashboard/student/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../app/api/dashboard/student/email/route.ts', import.meta.url), 'utf8'),
    readFile(new URL('../lib/security/auth.ts', import.meta.url), 'utf8'),
    readFile(new URL('../components/dashboards/AdminDashboard.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../components/student/StudentProfileSection.tsx', import.meta.url), 'utf8'),
  ]);

  assert.match(adminRoute, /profileUpdatesPaused\?: unknown/);
  assert.match(studentRoute, /\['completeProfile', 'updateName', 'updateProgramBatch'\]/);
  assert.match(emailRoute, /await areStudentProfileEditsLocked\(\)/);
  assert.doesNotMatch(authGuard, /profileUpdatesPaused/);
  assert.match(adminDashboard, /Lock student profile editing/);
  assert.match(adminDashboard, /role="switch"\s+aria-labelledby="profile-lock-label"[^>]*aria-checked=\{profileUpdatesPaused === true\}/);
  assert.match(profile, /disabled=\{profileUpdatesPaused !== false\}/);
});
