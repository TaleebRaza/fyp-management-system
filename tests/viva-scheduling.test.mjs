import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import mongoose from 'mongoose';

import { importTypeScriptModuleWithDependencies } from './support/importTypeScript.mjs';

const {
  parseVivaAutomaticScheduleInput,
  parseVivaAutomaticScheduleSaveInput,
  parseVivaScheduleInput,
  parseVivaScheduleUpdateInput,
  parseVivaPanelSwapInput,
  getConfirmedVivaSchedulesForStudent,
  reconcileMissingVivaProjects,
} = await importTypeScriptModuleWithDependencies('lib/vivaScheduling.ts');

test('a cancelled snapshot cannot hide a confirmed replacement or reveal a draft', async (t) => {
  const { VivaSession, VivaRound, VivaPanel, User } = mongoose.models;
  const student = String(new mongoose.Types.ObjectId());
  const project = new mongoose.Types.ObjectId();
  const host = String(new mongoose.Types.ObjectId());
  const query = (rows) => ({ select() { return this; }, sort() { return this; }, lean: async () => rows });
  const slot = { projectId: project, panelId: 'panel', roundId: 'confirmed', version: 1,
    scheduledAt: new Date(), vivaEndsAt: new Date(Date.now() + 60000) };
  t.mock.method(VivaSession, 'find', (filter) => {
    assert.equal(filter.$or[0].projectId, project);
    assert.equal(filter.$or[1]['projectSnapshot.members.userId'], student);
    return query([
      { ...slot, _id: 'old', cancelledAt: new Date(), roundSnapshot: { name: 'Original' },
        panelSnapshot: { panelId: 'panel', panelAdmin: { userId: host, name: 'Host', rollNo: 'T1' }, examiners: [] } },
      { ...slot, _id: 'replacement' },
      { ...slot, _id: 'hidden', roundId: 'draft' },
    ]);
  });
  t.mock.method(VivaRound, 'find', (filter) => {
    assert.deepEqual(filter.confirmedAt, { $type: 'date' });
    return query([{ _id: 'confirmed', name: 'Current' }]);
  });
  t.mock.method(VivaPanel, 'find', () => query([{ _id: 'panel', panelAdminId: host, examinerIds: [] }]));
  t.mock.method(User, 'find', () => query([{ _id: host, name: 'Host', rollNo: 'T1' }]));
  const rows = await getConfirmedVivaSchedulesForStudent(student, Promise.resolve({ _id: project }));
  assert.deepEqual(rows.map(row => [row.id, row.roundName]), [['old', 'Original'], ['replacement', 'Current']]);
});

test('reconciles a missing future team and keeps the panel in order around conflicts', async (t) => {
  for (const blocked of [false, true]) {
    await t.test(blocked ? 'conflicting slot stays open' : 'next team fills the vacancy', async (t) => {
      const { Project, User, VivaAuditEvent, VivaPanel, VivaRound, VivaSession } = mongoose.models;
      const round = {
        _id: 'round', projectIds: ['missing', 'next'], targetPanelSize: 2,
        minimumPanelSize: 2, vivaDurationMinutes: 30,
      };
      const panel = { _id: 'panel', roundId: round._id, examinerIds: ['teacher', 'examiner'], panelAdminId: 'teacher', locationLabel: 'Lab 3' };
      const project = { _id: 'next', members: ['student'] };
      const date = (time) => new Date(`2040-01-05T${time}:00Z`);
      const gap = { _id: 'gap', projectId: 'missing', panelId: 'panel', scheduledAt: date('09:00'), vivaEndsAt: date('09:30') };
      const next = { _id: 'next-slot', projectId: 'next', panelId: 'panel', locationLabel: 'Lab 3', scheduledAt: date('09:30'), vivaEndsAt: date('10:00') };
      const booking = { panelId: 'panel', projectId: 'next', scheduledAt: date('09:00'), vivaEndsAt: date('09:30') };
      const tx = { withTransaction: (operation) => operation(), endSession: async () => {} };
      const query = (result) => ({
        select() { return this; },
        sort() { return this; },
        session(session) { assert.equal(session, tx); return this; },
        lean: async () => result,
      });
      t.mock.method(mongoose, 'startSession', async () => tx);
      t.mock.method(VivaSession, 'find', (filter) => query(filter.roundId ? [gap, next] : blocked ? [booking] : []));
      t.mock.method(Project, 'find', () => query([project]));
      t.mock.method(Project, 'findById', () => query(project));
      t.mock.method(VivaRound, 'findById', () => query(round));
      t.mock.method(VivaPanel, 'findById', () => query(panel));
      t.mock.method(VivaPanel, 'find', () => query([panel]));
      t.mock.method(User, 'find', () => query([
        { _id: 'student', role: 'student' }, { _id: 'teacher', role: 'supervisor' }, { _id: 'examiner', role: 'supervisor' },
      ]));
      t.mock.method(VivaRound, 'updateOne', async () => ({ matchedCount: 1 }));
      t.mock.method(VivaSession, 'updateMany', async (filter, update, options) => {
        assert.equal(options.session, tx);
        assert.deepEqual(filter._id, { $in: ['gap'] });
        assert.equal(filter.startedAt, null);
        assert.match(update.$set.cancellationReason, /project no longer exists/);
        return { modifiedCount: 1 };
      });
      const move = t.mock.method(VivaSession, 'updateOne', async (filter, update, options) => {
        assert.equal(options.session, tx);
        assert.equal(filter._id, next._id);
        assert.deepEqual(update.$set, { scheduledAt: date('09:00'), vivaEndsAt: date('09:30') });
        return { modifiedCount: 1 };
      });
      t.mock.method(VivaAuditEvent, 'insertMany', async (audit) => {
        assert.deepEqual(audit.map(({ event }) => event),
          blocked ? ['session-cancelled'] : ['session-cancelled', 'session-rescheduled']);
      });

      await reconcileMissingVivaProjects(round._id);
      assert.equal(move.mock.callCount(), blocked ? 0 : 1);
    });
  }
});

test('Viva scheduling is automatic-only', async () => {
  const component = await readFile(
    new URL('../components/admin/VivaScheduleManagement.tsx', import.meta.url),
    'utf8'
  );

  assert.match(component, /action: 'preview-automatic-schedule'/);
  assert.doesNotMatch(component, /schedule-session|reschedule-session|Manual Team Scheduling/);
  assert.match(component, /type="date"/);
  assert.match(component, /type="time"/);
  assert.doesNotMatch(component, /datetime-local/);
});

test('panel swap input rejects duplicate, malformed, and stale-looking identifiers', () => {
  const first = '507f191e810c19729de860ea';
  const second = '507f191e810c19729de860eb';
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: first, version: 0 },
    second: { sessionId: second, version: 3 },
  }).success, true);
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: first, version: 0 },
    second: { sessionId: first, version: 1 },
  }).success, false);
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: { $ne: null }, version: 0 },
    second: { sessionId: second, version: 1 },
  }).success, false);
  assert.equal(parseVivaPanelSwapInput({
    first: { sessionId: first, version: -1 },
    second: { sessionId: second, version: 1 },
  }).success, false);
});

test('parses UTC Viva schedule input and rejects ambiguous timestamps', () => {
  const parsed = parseVivaScheduleInput({
    roundId: '507f191e810c19729de860ea',
    panelId: '507f191e810c19729de860eb',
    projectId: '507f191e810c19729de860ec',
    scheduledAt: '2026-10-10T09:00:00.000Z',
    locationLabel: ' Lab 3 ',
  });

  assert.equal(parsed.success, true);
  assert.equal(parsed.success && parsed.input.scheduledAt.toISOString(), '2026-10-10T09:00:00.000Z');
  assert.equal(parsed.success && parsed.input.locationLabel, 'Lab 3');
  assert.equal(
    parseVivaScheduleInput({
      roundId: '507f191e810c19729de860ea',
      panelId: '507f191e810c19729de860eb',
      projectId: '507f191e810c19729de860ec',
      scheduledAt: '2026-10-10T09:00:00',
    }).success,
    false
  );
  assert.equal(
    parseVivaScheduleUpdateInput({
      roundId: '507f191e810c19729de860ea',
      panelId: '507f191e810c19729de860eb',
      projectId: '507f191e810c19729de860ec',
      scheduledAt: '2026-10-10T09:00:00.000Z',
      sessionId: '507f191e810c19729de860ed',
      version: -1,
    }).success,
    false
  );
});

test('requires one fixed room for every automatically scheduled panel', () => {
  const roundId = '507f191e810c19729de860ea';
  const firstPanelId = '507f191e810c19729de860eb';
  const secondPanelId = '507f191e810c19729de860ec';
  const projectId = '507f191e810c19729de860ed';

  assert.equal(parseVivaAutomaticScheduleInput({
    roundId,
    availability: [
      { startsAt: '2026-10-10T09:00:00.000Z', endsAt: '2026-10-10T11:00:00.000Z', locationLabel: 'Lab 3' },
      { startsAt: '2026-10-10T09:30:00.000Z', endsAt: '2026-10-10T11:00:00.000Z', locationLabel: 'Lab 4' },
    ],
  }).success, false);

  const save = parseVivaAutomaticScheduleSaveInput({
    roundId,
    scheduleRooms: ['Lab 3', 'Unused Lab'],
    panelRooms: [
      { panelId: firstPanelId, locationLabel: 'Lab 3' },
      { panelId: secondPanelId, locationLabel: 'Lab 3' },
    ],
    schedules: [{
      panelId: firstPanelId,
      projectId,
      scheduledAt: '2026-10-10T09:00:00.000Z',
      locationLabel: 'Lab 3',
    }],
  });
  assert.equal(save.success, true);
  assert.deepEqual(save.success && save.input.scheduleRooms, ['Lab 3', 'Unused Lab']);
  assert.deepEqual(save.success && save.input.panelRooms, [
    { panelId: firstPanelId, locationLabel: 'Lab 3' },
    { panelId: secondPanelId, locationLabel: 'Lab 3' },
  ]);
  assert.equal(parseVivaAutomaticScheduleSaveInput({
    roundId,
    panelRooms: [{ panelId: firstPanelId, locationLabel: 'Lab 4' }],
    schedules: [],
  }).success, true);
});

test('validates automatic room counts, programs, and unique explicit panel assignments', () => {
  const panelId = '507f191e810c19729de860eb';
  const room = {
    startsAt: '2026-10-10T09:00:00.000Z',
    endsAt: '2026-10-10T11:00:00.000Z',
    locationLabel: 'Lab 3',
    panelCount: 2,
    panelIds: [panelId],
    programs: ['BSCS', 'BSAI'],
  };
  const parse = (...availability) => parseVivaAutomaticScheduleInput({
    roundId: '507f191e810c19729de860ea',
    availability,
  });

  const valid = parse(room);
  assert.equal(valid.success, true);
  assert.deepEqual(valid.input.availability[0].programs, ['BSCS', 'BSAI']);
  assert.deepEqual(valid.input.availability[0].panelIds, [panelId]);
  assert.equal(valid.input.availability[0].panelCount, 2);
  for (const invalid of [
    { panelCount: 0 },
    { panelCount: 1.5 },
    { programs: [{ $ne: null }] },
    { panelIds: ['invalid'] },
  ]) {
    assert.equal(parse({ ...room, ...invalid }).success, false);
  }
  assert.equal(parse(room, { ...room, locationLabel: 'Lab 4' }).success, false);
});
