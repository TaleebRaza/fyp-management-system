import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScriptWithMocks } from './support/loadTypeScriptWithMocks.mjs';

async function fixture(overrides = {}) {
  const state = {
    user: { _id: '507f1f77bcf86cd799439011', role: 'student', isActive: true,
      name: 'Test Student', rollNo: 'F23-0201', password: 'original-hash', sessionVersion: 2 },
    policy: { enabled: true, version: 3 }, paused: false, restricted: false, locked: false,
    verifies: 0, rehashes: 0, lookups: 0, policyReads: 0, failures: 0, writes: [], activities: [],
    ...overrides,
  };
  let options;
  const policy = {
    getStudentLoginPolicy: async () => {
      state.policyReads++;
      if (state.policyError) throw new Error('Database unavailable');
      return { ...state.policy };
    },
    isStudentLoginSessionAllowed: (value, token) => token.role === 'student'
      && Number.isSafeInteger(token.studentLoginVersion) && token.studentLoginVersion > 0
      && value.enabled && token.studentLoginVersion === value.version,
  };
  await loadTypeScriptWithMocks('app/api/auth/[...nextauth]/route.ts', {
    'next-auth': (config) => { options = config; return () => {}; },
    'next-auth/providers/credentials': (config) => config,
    '../../../../lib/mongodb': async () => {},
    '../../../../models/User': {
      findOne: () => {
        state.lookups++;
        const query = { select: () => query, lean: () => query, exec: async () => state.user };
        return query;
      },
      updateOne: async (_filter, update) => { state.writes.push(update); },
    },
    '../../../../lib/rollNo': {
      normalizeRollNo: (value) => String(value || '').trim().toUpperCase(),
      buildRollNoRegex: (value) => new RegExp(`^${value}$`, 'i'),
    },
    '../../../../lib/security/password': {
      verifyPassword: async (password, hash) => {
        state.verifies++;
        assert.equal(hash, 'original-hash');
        return { matches: password === 'correct-password', needsRehash: state.needsRehash ?? false };
      },
      hashPassword: async () => { state.rehashes++; return 'upgraded-hash'; },
    },
    '../../../../lib/rateLimit': {
      hashRateLimitIdentifier: (value) => value,
      getTrustedClientIp: () => 'shared-lab-ip',
      getLoginRateLimitStatus: async () => ({ accountExceeded: state.locked, ipExceeded: false, resetAt: Date.now() + 60_000 }),
      consumeRateLimit: async () => { state.failures++; return { allowed: true }; },
      clearRateLimit: async () => {},
    },
    '../../../../lib/portalActivityLog': {
      isPortalActivityActorRole: (role) => ['student', 'supervisor', 'admin'].includes(role),
      recordPortalActivity: async (entry) => { state.activities.push(entry); },
    },
    '../../../../lib/portalPause': { getPortalPause: async () => ({ paused: state.paused, reason: 'Portal paused' }) },
    '../../../../lib/studentLoginPolicy': policy,
    '../../../../config/appSettings': { PORTAL_TIME_ZONE: 'Asia/Karachi' },
    '../../../../lib/vivaAccessRestriction': {
      isVivaSessionAccessRestricted: async () => {
        if (state.disableDuringLogin) state.policy = { enabled: false, version: 4 };
        return state.restricted;
      },
      VIVA_ACTIVE_SESSION_ACCESS_ERROR: 'Viva restricted',
    },
  });
  return { state, options, login: (credentials) => options.providers[0].authorize(credentials, { headers: {} }) };
}

test('active student signs in with roll number only without verifying or modifying their password', async () => {
  const { state, login } = await fixture({ needsRehash: true });
  const user = await login({ rollNo: ' f23-0201 ', loginMode: 'student-rollno' });
  assert.equal(user.role, 'student');
  assert.equal(user.authMethod, 'student-rollno');
  assert.equal(user.studentLoginVersion, 3);
  assert.equal(user.sessionVersion, 2);
  assert.equal(state.verifies, 0);
  assert.equal(state.rehashes, 0);
  assert.equal(state.failures, 0, 'successful students sharing an IP do not consume the failure quota');
  assert.equal(state.user.password, 'original-hash');
  assert.ok(state.writes.every((update) => !JSON.stringify(update).includes('password')));
  assert.equal(state.activities[0].action, 'student-rollno-login');
});

for (const role of ['student', 'supervisor', 'admin']) {
  for (const enabled of [false, true]) {
    test(`password login for ${role} remains unchanged with toggle ${enabled}`, async () => {
      const { state, login } = await fixture({ policy: { enabled, version: 3 } });
      state.user.role = role;
      const user = await login({ rollNo: 'F23-0201', password: 'correct-password' });
      assert.equal(user.role, role);
      assert.notEqual(user.authMethod, 'student-rollno');
      assert.equal(state.verifies, 1);
      assert.equal(state.policyReads, 0, 'ordinary login does not acquire a policy dependency');
      assert.equal(state.activities[0].action, 'login');
      await assert.rejects(login({ rollNo: 'F23-0201', password: 'wrong' }), /Invalid/);
      await assert.rejects(login({ rollNo: 'F23-0201' }), /Invalid/);
    });
  }
}

test('OFF rejects roll-number mode, even when the visitor sends an enabled flag', async () => {
  const { state, login } = await fixture({ policy: { enabled: false, version: 4 } });
  await assert.rejects(login({ rollNo: 'F23-0201', loginMode: 'student-rollno', enabled: true }), /STUDENT_LOGIN_MODE_ENDED/);
  assert.equal(state.writes.length, 0);
});

for (const account of ['missing', 'inactive', 'supervisor', 'admin']) {
  test(`roll-number mode rejects ${account} accounts`, async () => {
    const { state, login } = await fixture();
    if (account === 'missing') state.user = null;
    else if (account === 'inactive') state.user.isActive = false;
    else state.user.role = account;
    await assert.rejects(login({ rollNo: 'F23-0201', loginMode: 'student-rollno', role: 'student' }), /Invalid/);
    assert.equal(state.writes.length, 0);
    assert.equal(state.verifies, 0);
    assert.equal(state.failures, 2);
  });
}

test('cooldown is checked before account or policy reads in roll-number mode', async () => {
  const { state, login } = await fixture({ locked: true });
  await assert.rejects(login({ rollNo: 'F23-0201', loginMode: 'student-rollno' }), /LOGIN_RATE_LIMITED/);
  assert.equal(state.lookups, 0);
  assert.equal(state.policyReads, 0);
});

test('portal pause and active viva restrictions still block roll-number login', async () => {
  for (const [option, message] of [['paused', /Portal paused/], ['restricted', /Viva restricted/]]) {
    const { state, login } = await fixture({ [option]: true });
    await assert.rejects(login({ rollNo: 'F23-0201', loginMode: 'student-rollno' }), message);
    assert.equal(state.writes.length, 0);
  }
});

test('policy read failure or disabling during login cannot issue a usable temporary login', async () => {
  for (const option of ['policyError', 'disableDuringLogin']) {
    const { login } = await fixture({ [option]: true });
    await assert.rejects(login({ rollNo: 'F23-0201', loginMode: 'student-rollno' }));
  }
});

test('blank and oversized IDs, and unknown login modes, are rejected before database lookup', async () => {
  const { state, login } = await fixture();
  for (const credentials of [
    { rollNo: ' ', loginMode: 'student-rollno' },
    { rollNo: 'X'.repeat(41), loginMode: 'student-rollno' },
    { rollNo: 'F23-0201', loginMode: 'admin-no-password', password: 'correct-password' },
  ]) await assert.rejects(login(credentials), /Invalid/);
  assert.equal(state.lookups, 0);
});

test('session callbacks distinguish revocation from an unavailable database and ignore client updates', async () => {
  const { state, options } = await fixture();
  const token = await options.callbacks.jwt({ token: {}, user: {
    id: state.user._id, role: 'student', authMethod: 'student-rollno', studentLoginVersion: 3,
  } });
  await options.callbacks.jwt({ token, trigger: 'update', session: { studentLoginVersion: 5, authMethod: 'password' } });
  assert.equal(token.studentLoginVersion, 3);
  assert.equal(token.authMethod, 'student-rollno');
  const session = () => options.callbacks.session({ session: { user: {} }, token });
  assert.equal((await session()).studentLoginStatus, 'active');
  state.policy = { enabled: false, version: 4 };
  assert.equal((await session()).studentLoginStatus, 'revoked');
  state.policy = { enabled: true, version: 5 };
  assert.equal((await session()).studentLoginStatus, 'revoked');
  state.policyError = true;
  assert.equal((await session()).studentLoginStatus, 'unavailable');
});

test('legacy password sessions do not read the new policy', async () => {
  const { state, options } = await fixture({ policyError: true });
  const result = await options.callbacks.session({ session: { user: {} }, token: { id: state.user._id, role: 'student' } });
  assert.equal(result.user.id, state.user._id);
  assert.equal(state.policyReads, 0);
});
