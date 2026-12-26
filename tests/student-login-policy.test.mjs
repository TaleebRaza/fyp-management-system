import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScriptWithMocks } from './support/loadTypeScriptWithMocks.mjs';

async function fixture(initial = null) {
  const state = { document: initial, reads: 0, failRead: false };
  const query = (read) => {
    const value = { select: () => value, lean: async () => read() };
    return value;
  };
  const policy = await loadTypeScriptWithMocks('lib/studentLoginPolicy.ts', {
    './mongodb': async () => {},
    './portalPause': { PORTAL_CONFIG_KEY: 'portal' },
    '../models/SystemConfig': {
      findOne: () => query(() => {
        state.reads++;
        if (state.failRead) throw new Error('Database unavailable');
        return state.document && { ...state.document };
      }),
      updateOne: async () => { state.document ??= { configKey: 'portal' }; },
      findOneAndUpdate: (filter, update) => query(() => {
        const expected = filter.studentPasswordlessLoginVersion;
        const current = state.document.studentPasswordlessLoginVersion;
        const matches = typeof expected === 'object'
          ? expected.$in.includes(current ?? null) : expected === current;
        if (!matches) return null;
        Object.assign(state.document, update.$set);
        return { ...state.document };
      }),
    },
  });
  return { state, ...policy };
}

test('missing setting defaults OFF, and policy reads never reuse an earlier enabled result', async () => {
  const { state, getStudentLoginPolicy } = await fixture();
  assert.deepEqual({ ...await getStudentLoginPolicy() }, { enabled: false, version: 0 });
  state.document = { studentPasswordlessLoginEnabled: true, studentPasswordlessLoginVersion: 1 };
  assert.equal((await getStudentLoginPolicy()).enabled, true);
  state.document.studentPasswordlessLoginEnabled = false;
  assert.equal((await getStudentLoginPolicy()).enabled, false);
  assert.equal(state.reads, 3);
  state.failRead = true;
  await assert.rejects(getStudentLoginPolicy(), /Database unavailable/);
});

test('ON/OFF advances the version and preserves existing portal/storage/password-reset settings', async () => {
  const { state, updateStudentLoginPolicy } = await fixture({ portalPaused: true, passwordChangesPaused: true, usedBytes: 321 });
  const first = await updateStudentLoginPolicy(true, 0);
  assert.deepEqual({ ...first.policy }, { enabled: true, version: 1 });
  assert.equal(first.changed, true);
  assert.equal(await updateStudentLoginPolicy(false, 0), null);
  const duplicate = await updateStudentLoginPolicy(true, 1);
  assert.equal(duplicate.changed, false);
  assert.equal(duplicate.policy.version, 1);
  assert.equal((await updateStudentLoginPolicy(false, 1)).policy.version, 2);
  assert.equal((await updateStudentLoginPolicy(true, 2)).policy.version, 3);
  assert.equal(state.document.portalPaused, true);
  assert.equal(state.document.passwordChangesPaused, true);
  assert.equal(state.document.usedBytes, 321);
});

test('a concurrent admin update can win only once for the same expected version', async () => {
  const { updateStudentLoginPolicy } = await fixture();
  const results = await Promise.all([updateStudentLoginPolicy(true, 0), updateStudentLoginPolicy(true, 0)]);
  assert.equal(results.filter(Boolean).length, 1);
});

test('temporary sessions require a student role and matching positive version', async () => {
  const { isStudentLoginSessionAllowed: allowed } = await fixture();
  const policy = { enabled: true, version: 3 };
  assert.equal(allowed(policy, { role: 'student', studentLoginVersion: 3 }), true);
  for (const token of [
    { role: 'admin', studentLoginVersion: 3 },
    { role: 'supervisor', studentLoginVersion: 3 },
    { role: 'student', studentLoginVersion: 1 },
    { role: 'student', studentLoginVersion: '3' },
    { role: 'student' },
  ]) assert.equal(allowed(policy, token), false);
  assert.equal(allowed({ enabled: false, version: 3 }, { role: 'student', studentLoginVersion: 3 }), false);
  assert.equal(allowed({ enabled: true, version: 0 }, { role: 'student', studentLoginVersion: 0 }), false);
});

test('protected API identity checks revoke temporary sessions without disturbing password sessions', async () => {
  const policyFixture = await fixture({ studentPasswordlessLoginEnabled: true, studentPasswordlessLoginVersion: 1 });
  const token = { id: '507f1f77bcf86cd799439011', role: 'student', sessionVersion: 2, authMethod: 'student-rollno', studentLoginVersion: 1 };
  let account = { _id: token.id, role: 'student', sessionVersion: 2, name: 'Test Student', rollNo: 'F23-0201', program: 'BSCS', batch: 'Fall 2023' };
  let sameOrigin = true;
  const guards = await loadTypeScriptWithMocks('lib/security/auth.ts', {
    'next-auth/jwt': { getToken: async () => token },
    mongoose: { Types: { ObjectId: { isValid: () => true } } },
    '../mongodb': async () => {},
    '../../models/Project': {},
    '../../models/User': { findOne: (filter) => {
      assert.equal(filter.isActive, true);
      const query = { select: () => query, lean: async () => account };
      return query;
    } },
    './origin': { isSameOriginMutation: () => sameOrigin },
    '../vivaAccessRestriction': { isVivaSessionAccessRestricted: async () => false },
    '../portalPause': { getPortalPause: async () => ({ paused: false }) },
    '../studentProfile': { hasStudentName: () => true, isValidStudentProgram: () => true },
    '../studentLoginPolicy': policyFixture,
  });
  assert.equal((await guards.getCurrentUser({})).id, token.id);
  await policyFixture.updateStudentLoginPolicy(false, 1);
  assert.equal(await guards.getCurrentUser({}), null);
  assert.equal(await guards.requireCurrentUser({}, ['student']), null);
  await policyFixture.updateStudentLoginPolicy(true, 2);
  assert.equal(await guards.getCurrentUser({}), null, 're-enabling must not revive the old cookie');
  token.studentLoginVersion = 3;
  assert.ok(await guards.getCurrentUser({}));
  account.role = 'admin';
  assert.equal(await guards.getCurrentUser({}), null, 'a temporary student cookie never grants staff access');
  account.role = 'student';
  account.sessionVersion = 4;
  assert.equal(await guards.getCurrentUser({}), null, 'existing credential revocation is preserved');
  account.sessionVersion = 2;
  token.authMethod = 'password';
  policyFixture.state.failRead = true;
  assert.ok(await guards.getCurrentUser({}), 'password sessions have no new policy read');
  delete token.authMethod;
  assert.ok(await guards.getCurrentUser({}), 'legacy cookies remain compatible');
  sameOrigin = false;
  assert.equal(await guards.getCurrentUser({}), null);
  sameOrigin = true;
  account = null;
  assert.equal(await guards.getCurrentUser({}), null, 'deactivated or deleted accounts remain rejected');
});

test('admin policy API rejects unauthorized/malformed writes and keeps password reset updates independent', async () => {
  let admin = { id: 'test-admin', role: 'admin' };
  let body;
  let conflict = false;
  let calls = 0;
  const updates = [];
  const events = [];
  const response = { json: (value, init) => ({ body: value, status: init?.status ?? 200, headers: init?.headers }) };
  const routes = await loadTypeScriptWithMocks('app/api/admin/portal-status/route.ts', {
    'next/server': { NextResponse: response },
    '../../../../lib/security/auth': { requireCurrentUser: async (_req, roles) => {
      assert.deepEqual(Array.from(roles), ['admin']); return admin;
    } },
    '../../../../lib/security/request': { JSON_BODY_LIMITS: { control: 1000 }, readBoundedJson: async () => ({ ok: true, value: body }) },
    '../../../../lib/mongodb': async () => {},
    '../../../../lib/portalPause': { PORTAL_CONFIG_KEY: 'portal', invalidatePortalPauseCache: () => {}, DEFAULT_PORTAL_PAUSE_REASON: 'Paused' },
    '../../../../models/SystemConfig': { updateOne: async (_filter, update) => { updates.push(update); } },
    '../../../../lib/studentLoginPolicy': {
      getStudentLoginPolicy: async () => ({ enabled: false, version: 0 }),
      updateStudentLoginPolicy: async (enabled, version) => {
        calls++; return conflict ? null : { policy: { enabled, version: version + 1 }, changed: true };
      },
    },
    '../../../../lib/portalActivityLog': { recordCurrentUserActivity: async (action) => { events.push(action); } },
  });
  assert.equal((await routes.GET({})).headers['Cache-Control'], 'no-store, max-age=0');
  admin = null;
  assert.equal((await routes.GET({})).status, 403);
  assert.equal((await routes.PATCH({})).status, 403);
  assert.equal(calls, 0);
  admin = { id: 'test-admin', role: 'admin' };
  for (body of [null, [], {},
    { studentPasswordlessLoginEnabled: 'true', expectedVersion: 0 },
    { studentPasswordlessLoginEnabled: true },
    { studentPasswordlessLoginEnabled: true, expectedVersion: -1 },
    { studentPasswordlessLoginEnabled: true, expectedVersion: 0, passwordChangesPaused: true },
  ]) assert.equal((await routes.PATCH({})).status, 400);
  assert.equal(calls, 0);
  body = { studentPasswordlessLoginEnabled: true, expectedVersion: 0 };
  assert.equal((await routes.PATCH({})).status, 200);
  assert.deepEqual(events, ['admin-student-login-enabled']);
  conflict = true;
  assert.equal((await routes.PATCH({})).status, 409);
  body = { passwordChangesPaused: true };
  assert.equal((await routes.PATCH({})).status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(updates)), [{ $set: { passwordChangesPaused: true } }]);
});
