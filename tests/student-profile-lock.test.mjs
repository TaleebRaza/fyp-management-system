import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function load(path, dependencies) {
  const source = await readFile(new URL('../' + path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Response, console, performance, process,
    require: (name) => dependencies[name.split('/').at(-1)] ?? {},
  });
  return exports;
}

test('student profile writes follow the saved lock across servers while other dashboard actions keep their checks', async () => {
  const config = { portalPaused: false, passwordChangesPaused: true };
  const database = {
    mongodb: { default: async () => {} },
    SystemConfig: { default: {
      findOne: () => ({ select: () => ({ lean: async () => ({ ...config }) }) }),
      updateOne: async (_filter, update) => Object.assign(config, update.$set),
    } },
  };
  const serverA = await load('lib/portalPause.ts', database);
  const serverB = await load('lib/portalPause.ts', database);
  const student = { id: 's1', role: 'student', name: 'Sara', rollNo: 'F23-0001', program: 'BSCS', batch: 'Fall 2023' };
  let actor = student;
  const shared = {
    server: { NextResponse: Response },
    auth: { requireCurrentUser: async (_req, roles) => roles.includes(actor.role) ? actor : null },
    request: { JSON_BODY_LIMITS: {}, readBoundedJson: async value => ({ ok: true, value }) },
  };
  const admin = await load('app/api/admin/portal-status/route.ts', { ...shared, ...database, portalPause: serverA });
  const dashboard = await load('app/api/dashboard/student/route.ts', {
    ...shared, portalPause: serverB,
    studentProfile: { hasStudentName: Boolean, isValidStudentProgram: Boolean },
    input: { isRecord: () => true, normalizeText: value => value },
    mongoose: { default: { Types: { ObjectId: { isValid: Boolean } } } },
    dashboard: { getStudentDashboard: async () => ({ workspace: true }) },
  });
  const toggle = profileUpdatesPaused => admin.PATCH({ profileUpdatesPaused });
  assert.equal((await serverB.getPortalPause()).profileUpdatesPaused, false);
  for (const role of ['student', 'supervisor']) {
    actor = { role };
    assert.equal((await toggle(true)).status, 403);
  }
  actor = { role: 'admin' };
  assert.equal((await toggle('on')).status, 400);
  assert.equal((await toggle(true)).status, 200);
  assert.equal(config.passwordChangesPaused, true);
  assert.equal(config.portalPaused, false);
  actor = student;
  assert.equal((await dashboard.GET({ nextUrl: new URL('https://example.org/') })).status, 200);
  for (const action of ['completeProfile', 'updateName', 'updateProgramBatch']) {
    assert.equal((await dashboard.POST({ action, id: student.id })).status, 403);
  }
  // The team operation reaches its own validation even during a lock.
  assert.equal((await dashboard.POST({ action: 'assignSupervisor', id: student.id, supervisorId: '' })).status, 400);
  student.name = '';
  const incomplete = await dashboard.GET({ nextUrl: new URL('https://example.org/') });
  assert.equal((await incomplete.json()).incompleteProfile.batch, student.batch);
  actor = { role: 'admin' };
  assert.equal((await toggle(false)).status, 200);
  actor = student;
  assert.equal((await dashboard.POST({ action: 'completeProfile', name: '' })).status, 400);
  assert.equal((await dashboard.POST({ action: 'updateName', name: '' })).status, 400);
  assert.equal((await dashboard.POST({ action: 'updateProgramBatch', id: 'other' })).status, 401);
});
