import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { importTypeScriptModule } from './support/importTypeScript.mjs';

async function load(file, dependencies) {
  const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Response, console, process, performance,
    require: name => dependencies[name.split('/').at(-1)] ?? {},
  });
  return exports;
}

test('only admins can save a boolean team override and other portal settings survive', async () => {
  let actor = { role: 'admin' };
  const config = { profileUpdatesPaused: true, passwordChangesPaused: true, portalPaused: false };
  let invalidations = 0;
  const route = await load('app/api/admin/portal-status/route.ts', {
    server: { NextResponse: Response },
    auth: { requireCurrentUser: async () => actor?.role === 'admin' ? actor : null },
    request: { JSON_BODY_LIMITS: {}, readBoundedJson: async value => ({ ok: true, value }) },
    mongodb: { default: async () => {} },
    portalPause: { PORTAL_CONFIG_KEY: 'portal', invalidatePortalPauseCache: () => invalidations++ },
    SystemConfig: { default: { updateOne: async (_filter, update) => Object.assign(config, update.$set) } },
  });
  for (const role of ['student', 'supervisor', undefined]) {
    actor = { role };
    assert.equal((await route.PATCH({ allowThreePersonTeamsWithoutApproval: true })).status, 403);
  }
  actor = { role: 'admin' };
  for (const value of ['true', 1, null, {}, []]) {
    assert.equal((await route.PATCH({ allowThreePersonTeamsWithoutApproval: value, profileUpdatesPaused: false })).status, 400);
    assert.equal(config.profileUpdatesPaused, true);
  }
  for (const enabled of [true, false]) {
    const response = await route.PATCH({ allowThreePersonTeamsWithoutApproval: enabled });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { allowThreePersonTeamsWithoutApproval: enabled });
    assert.equal(config.allowThreePersonTeamsWithoutApproval, enabled);
    assert.equal(config.profileUpdatesPaused, true);
    assert.equal(config.passwordChangesPaused, true);
    assert.equal(config.portalPaused, false);
  }
  assert.equal(invalidations, 2);
});

test('student invite sharing follows the current override without losing existing members', async () => {
  const { buildStudentDashboardViewModel } = await importTypeScriptModule('components/student/selectors/studentDashboardViewModel.ts');
  const data = { project: { maxTeamSize: 2, inviteCode: 'ABC', members: [{ _id: '1' }, { _id: '2' }] } };
  assert.equal(buildStudentDashboardViewModel(data, '', '', false).canShareInviteCode, false);
  assert.equal(buildStudentDashboardViewModel(data, '', '', true).canShareInviteCode, true);
  data.project.members.push({ _id: '3' });
  for (const enabled of [true, false]) {
    const view = buildStudentDashboardViewModel(data, '', '', enabled);
    assert.equal(view.canShareInviteCode, false);
    assert.equal(view.projectMembers.length, 3);
  }
  data.project.maxTeamSize = 3;
  data.project.members.pop();
  assert.equal(buildStudentDashboardViewModel(data, '', '', false).canShareInviteCode, true);
  data.project.vivaGraded = true;
  assert.equal(buildStudentDashboardViewModel(data, '', '', true).canShareInviteCode, false);
});

const uri = process.env.TEAM_TOGGLE_TEST_MONGODB_URI;
test('real transactional joins enforce ON/OFF, approval, rollback and concurrent capacity', {
  skip: uri ? false : 'Set TEAM_TOGGLE_TEST_MONGODB_URI to a local fyp_team_toggle_test replica-set database.',
}, async () => {
  const parsed = new URL(uri);
  assert.ok(['localhost', '127.0.0.1'].includes(parsed.hostname));
  assert.equal(parsed.pathname, '/fyp_team_toggle_test');
  const { default: mongoose } = await import('mongoose');
  const { importTypeScriptModuleWithDependencies } = await import('./support/importTypeScript.mjs');
  const { default: Project } = await importTypeScriptModuleWithDependencies('models/Project.ts');
  const { default: User } = await importTypeScriptModuleWithDependencies('models/User.ts');
  const { default: SystemConfig } = await importTypeScriptModuleWithDependencies('models/SystemConfig.ts');
  const settings = await importTypeScriptModule('config/appSettings.ts');
  const ids = Array.from({ length: 7 }, () => new mongoose.Types.ObjectId());
  const targetId = new mongoose.Types.ObjectId();
  const sourceId = new mongoose.Types.ObjectId();
  const graded = new Set();
  let fine = false;
  let failSettings = false;
  let afterPolicyRead;
  let beforeJoin;
  const route = await load('app/api/project/join/route.ts', {
    server: { NextResponse: Response }, mongoose: { default: mongoose },
    mongodb: { default: async () => {} },
    auth: { requireCurrentUser: async req => ({ id: String(req.studentId), role: 'student' }) },
    request: { JSON_BODY_LIMITS: {}, readBoundedJson: async value => ({ ok: true, value }) },
    User: { default: User }, Project: { default: Project },
    SystemConfig: { default: { findOne: (...args) => {
      if (failSettings) throw new Error('Test settings unavailable');
      const query = SystemConfig.findOne(...args);
      query.lean = async () => {
        const value = await query.exec();
        if (afterPolicyRead) {
          const callback = afterPolicyRead;
          afterPolicyRead = undefined;
          await callback();
        }
        return value;
      };
      return query;
    } } },
    portalPause: { PORTAL_CONFIG_KEY: 'portal' }, appSettings: settings,
    projectDomains: { normalizeProjectDomainIds: () => [] },
    gradedProject: { isProjectGraded: async id => graded.has(String(id)), GRADED_PROJECT_LOCK_MESSAGE: 'Graded' },
    fineRestriction: { buildFineRestriction: () => fine ? { active: true } : null },
    rateLimit: { consumeRateLimit: async () => ({ allowed: true }), refundRateLimit: async () => {} },
    publicContentCache: { invalidatePublicContent: () => {} },
    portalActivityLog: { recordCurrentUserActivity: async () => {} },
  });
  const join = studentId => route.POST({ studentId, inviteCode: 'TARGET' });
  const setOverride = enabled => SystemConfig.updateOne({ configKey: 'portal' }, { $set: { allowThreePersonTeamsWithoutApproval: enabled } }, { upsert: true });
  const reset = async (approved = 2) => {
    await Project.deleteMany({});
    await Project.create([
      { _id: targetId, inviteCode: 'TARGET', members: ids.slice(0, 2), maxTeamSize: approved },
      { _id: sourceId, inviteCode: 'SOURCE', members: ids.slice(2) },
    ]);
  };
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    await mongoose.connection.dropDatabase();
    await Promise.all([Project.init(), User.init(), SystemConfig.init()]);
    await User.collection.insertMany(ids.map((_id, i) => ({ _id, name: `Dummy ${i}`, rollNo: `TEST-${i}`, email: `dummy${i}@example.org`, role: 'student', program: 'BSCS' })));
    await reset();
    assert.equal((await join(ids[2])).status, 409); // Missing setting is OFF.
    await setOverride(true);
    const outcomes = await Promise.all([join(ids[2]), join(ids[3])]);
    assert.deepEqual(outcomes.map(r => r.status).sort(), [200, 409]);
    const target = await Project.findById(targetId).lean();
    assert.equal(target.members.length, 3);
    assert.equal(target.maxTeamSize, 2);
    assert.equal((await Project.findById(sourceId)).members.length, 4); // Loser stays in source.
    assert.equal((await join(ids[4])).status, 409);
    await setOverride(false);
    assert.equal((await Project.findById(targetId)).members.length, 3);
    const third = target.members[2];
    await Project.updateOne({ _id: targetId }, { $pull: { members: third } });
    await Project.updateOne({ _id: sourceId }, { $addToSet: { members: third } });
    assert.equal((await join(third)).status, 409);
    await Project.updateOne({ _id: targetId }, { $set: { maxTeamSize: 3 } });
    assert.equal((await join(third)).status, 200);
    // Approval granted during ON is independent and survives switching OFF.
    await reset();
    await setOverride(true);
    await Project.updateOne({ _id: targetId }, { $set: { maxTeamSize: 3 } });
    await setOverride(false);
    assert.equal((await join(ids[2])).status, 200);
    // An in-flight transaction can finish using ON; the next transaction sees OFF.
    await reset();
    await setOverride(true);
    afterPolicyRead = () => setOverride(false);
    assert.equal((await join(ids[2])).status, 200);
    await reset();
    assert.equal((await join(ids[2])).status, 409);
    await reset();
    await setOverride(true);
    for (const blocked of [targetId, sourceId]) {
      graded.add(String(blocked));
      assert.equal((await join(ids[2])).status, 403);
      graded.clear();
    }
    fine = true;
    assert.equal((await join(ids[2])).status, 403);
    fine = false;
    await User.updateOne({ _id: ids[2] }, { $set: { program: 'BSSE' } });
    assert.equal((await join(ids[2])).status, 403);
    await User.updateOne({ _id: ids[2] }, { $set: { program: 'BSCS' } });
    beforeJoin = await Project.findById(sourceId).lean();
    failSettings = true;
    assert.equal((await join(ids[2])).status, 500);
    assert.equal((await Project.findById(sourceId)).members.length, beforeJoin.members.length);
    assert.equal((await Project.findById(targetId)).members.length, 2);
  } finally {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
