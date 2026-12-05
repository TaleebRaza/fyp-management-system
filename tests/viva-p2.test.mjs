import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function load(path, modules = {}) {
  const source = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, Date, URL, console, require(name) {
    assert.ok(name in modules, `Unexpected import: ${name}`);
    return modules[name];
  } });
  return exports;
}

async function fixture() {
  const date = new Date('2026-10-10T09:00:00Z');
  const actor = { id: 'examiner1', name: 'Examiner One', rollNo: 'E01' };
  const round = { _id: 'round', name: 'Round', targetPanelSize: 2, minimumPanelSize: 2, vivaDurationMinutes: 30, confirmedAt: date };
  const panel = { _id: 'panel', roundId: 'round', examinerIds: [actor.id, 'examiner2'], panelAdminId: actor.id };
  const project = { _id: 'project', title: 'Project', members: ['student'], supervisorId: 'examiner2', pdfUrl: 'proposals/test.pdf', pdfSize: 123 };
  const users = [
    { _id: actor.id, name: actor.name, rollNo: actor.rollNo, role: 'supervisor', isActive: true },
    { _id: 'examiner2', name: 'Examiner Two', rollNo: 'E02', role: 'supervisor', isActive: true },
    { _id: 'student', name: 'Student', rollNo: 'S01', role: 'student', isActive: true },
  ];
  const person = (user) => ({ userId: user._id, name: user.name, rollNo: user.rollNo });
  const scheduled = { _id: 'scheduled', roundId: 'round', panelId: 'panel', projectId: 'project', scheduledAt: date, vivaEndsAt: new Date(+date + 1800000), version: 0 };
  const running = { ...scheduled, _id: 'running', startedAt: date, roundSnapshot: { name: 'Round', vivaDurationMinutes: 30 }, projectSnapshot: { projectId: 'project', title: 'Snapshot', members: [person(users[2])], supervisor: person(users[1]) }, panelSnapshot: { panelId: 'panel', panelAdmin: person(users[0]), examiners: users.slice(0, 2).map(person) } };
  const completed = { ...running, _id: 'completed', completedAt: date };
  const cancelled = { ...completed, _id: 'cancelled', cancelledAt: date };
  const unrelated = { ...completed, _id: 'unrelated', panelId: 'other-panel' };
  const rows = [scheduled, running, completed, cancelled, unrelated];
  const tx = {};
  const calls = [];
  const query = (result) => { const q = { select: () => q, sort: () => q, limit: () => q, session: (session) => { assert.equal(session, tx); return q; }, lean: async () => result }; return q; };
  const model = (name, row) => ({ collection: { name }, findById: () => { calls.push(`read:${name}`); return query(row); }, find: () => { calls.push(`find:${name}`); return query([row]); } });
  const api = await load('lib/vivaSessionDashboard.ts', {
    mongoose: { Types: { ObjectId: class { constructor(value) { this.value = value; } static isValid(value) { return Boolean(value); } } } },
    '../models/Project': model('projects', project), '../models/VivaPanel': model('viva_panels', panel),
    '../models/VivaRound': {
      ...model('viva_rounds', round),
      updateOne: async (filter, update, options) => {
        assert.equal(filter._id, round._id);
        assert.equal(update.$inc.scheduleRevision, 1);
        assert.equal(options.session, tx);
        calls.push('reserve-schedule');
      },
    },
    '../models/User': { collection: { name: 'users' }, find: () => { calls.push('users'); return query(users); } },
    '../models/VivaSession': {
      findById: (id) => { calls.push('session'); return query(rows.find((row) => row._id === id)); },
      find(filter) {
        calls.push('agenda');
        const hits = rows.filter((row) => filter.panelId.$in.includes(row.panelId) && !row.cancelledAt && (filter.completedAt === null ? !row.completedAt : filter.completedAt?.$type === 'date' ? row.completedAt instanceof Date : true));
        return query(hits);
      },
      aggregate(pipeline) {
        calls.push('context');
        assert.equal(pipeline[0].$match._id.value, scheduled._id);
        assert.deepEqual(Array.from(pipeline.filter((stage) => stage.$lookup), (stage) => stage.$lookup.from), ['viva_rounds', 'viva_panels', 'projects', 'users']);
        return { session(session) { assert.equal(session, tx); return this; }, exec: async () => [{ round, panel, project, people: users }] };
      },
      findOneAndUpdate: (_filter, update, options) => { assert.equal(options.session, tx); calls.push('start'); return query({ ...scheduled, ...update.$set }); },
    },
    '../models/VivaParticipantLock': { insertMany: async (locks, options) => { assert.equal(options.session, tx); assert.equal(locks.length, 3); calls.push('locks'); } },
    './viva': await load('lib/viva.ts'),
    './vivaPersistence': { withVivaTransaction: (operation) => operation(tx), recordVivaAuditEvent: async (_event, session) => { assert.equal(session, tx); calls.push('audit'); } },
  });
  return { api, actor, date, calls, round, users };
}

test('start uses one transactional context lookup and preserves snapshots, locks and audit', async () => {
  const { api, actor, date, calls } = await fixture();
  const result = await api.startVivaSession('scheduled', actor, date);
  assert.equal(result.success, true);
  assert.equal(result.workspace.phase, 'running');
  assert.equal(result.workspace.project.title, 'Project');
  assert.equal(result.workspace.panel.admin.id, actor.id);
  assert.deepEqual(calls, ['session', 'context', 'locks', 'reserve-schedule', 'start', 'audit']);
});

test('start rejects an unconfirmed round and a non-admin without locks or writes', async () => {
  const { api, actor, date, calls, round } = await fixture();
  round.confirmedAt = null;
  assert.equal((await api.startVivaSession('scheduled', actor, date)).reason, 'invalid');
  round.confirmedAt = date;
  assert.equal((await api.startVivaSession('scheduled', { ...actor, id: 'examiner2' }, date)).reason, 'forbidden');
  assert.ok(!calls.includes('locks') && !calls.includes('start') && !calls.includes('audit'));
});

test('active and history are disjoint; history only reads saved snapshots; full API remains compatible', async () => {
  const { api, actor, calls } = await fixture();
  const ids = (sessions) => Array.from(sessions, ({ id }) => id);
  assert.deepEqual(ids(await api.getVivaPanelSessions(actor.id, false, 'active')), ['scheduled', 'running']);
  calls.length = 0;
  assert.deepEqual(ids(await api.getVivaPanelSessions(actor.id, false, 'history')), ['completed']);
  assert.deepEqual(calls, ['find:viva_panels', 'agenda']);
  assert.deepEqual(ids(await api.getVivaPanelSessions(actor.id)), ['scheduled', 'running', 'completed']);
});

test('route validates scope, forwards active/history, and keeps authorization and legacy defaults', async () => {
  const calls = [];
  let authorized = true;
  const route = await load('app/api/dashboard/supervisor/viva/route.ts', {
    '../../../../../lib/workAdmission': { isCheckoutTimeout: () => false },
    'next/server': { NextResponse: Response },
    '../../../../../lib/vivaSessionDashboard': {
      getVivaPanelSessions: async (...args) => { calls.push(args); return []; },
      requeueVivaSession: async () => ({ success: true }),
    },
    '../../../../../lib/security/auth': { requireCurrentUser: async () => authorized ? { id: 'examiner' } : null },
    '../../../../../lib/security/input': { isRecord: () => true },
    '../../../../../lib/security/request': { JSON_BODY_LIMITS: { form: 1000 }, readBoundedJson: async () => ({ ok: true, value: { action: 'requeue-session', sessionId: 'session', version: 0 } }) },
  });
  const req = (query = '') => ({ nextUrl: new URL(`http://localhost/api/viva${query}`) });
  assert.equal((await route.GET(req('?scope=active'))).status, 200);
  assert.equal((await route.GET(req('?scope=history'))).status, 200);
  assert.equal((await route.GET(req())).status, 200);
  assert.equal((await route.GET(req('?scope=invalid'))).status, 400);
  assert.equal((await route.POST(req('?scope=active'))).status, 200);
  authorized = false;
  assert.equal((await route.GET(req('?scope=history'))).status, 401);
  assert.deepEqual(calls, [['examiner', false, 'active'], ['examiner', false, 'history'], ['examiner', false], ['examiner', false, 'active']]);
});

test('workspace requests history only on demand, keeps immediate completion, and requeues only active rows', async () => {
  const source = await readFile(new URL('../components/supervisor/VivaSessionWorkspace.tsx', import.meta.url), 'utf8');
  const initial = source.slice(source.indexOf('const loadSessions'), source.indexOf('const loadHistory'));
  assert.match(initial, /scope=active/);
  assert.doesNotMatch(initial, /scope=history/);
  assert.match(source, /onClick=\{\(\) => void loadHistory\(\)\}/);
  assert.match(source, /scope=history/);
  assert.match(source, /!completedIds\.has\(session\.id\)/);
  const requeue = source.slice(source.indexOf('const requeueSession = async'));
  assert.match(requeue, /scope=active/);
  assert.match(requeue, /current\.filter\(\(candidate\) => candidate\.phase === 'completed'\)/);
});
