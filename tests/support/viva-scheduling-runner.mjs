import assert from 'node:assert/strict';

import mongoose from 'mongoose';

import { importTypeScriptModuleWithDependencies } from './importTypeScript.mjs';

const [
  { default: User },
  { default: Project },
  { default: VivaRound },
  { default: VivaPanel },
  { default: VivaSession },
  { default: VivaAuditEvent },
  { deleteProjectAndUpdateVivas, getVivaSchedules, reconcileMissingVivaProjects, rescheduleVivaSession, scheduleVivaSession, swapVivaSessionPanels },
  { withVivaTransaction },
] = await Promise.all([
  importTypeScriptModuleWithDependencies('models/User.ts'),
  importTypeScriptModuleWithDependencies('models/Project.ts'),
  importTypeScriptModuleWithDependencies('models/VivaRound.ts'),
  importTypeScriptModuleWithDependencies('models/VivaPanel.ts'),
  importTypeScriptModuleWithDependencies('models/VivaSession.ts'),
  importTypeScriptModuleWithDependencies('models/VivaAuditEvent.ts'),
  importTypeScriptModuleWithDependencies('lib/vivaScheduling.ts'),
  importTypeScriptModuleWithDependencies('lib/vivaPersistence.ts'),
]);

function scheduleInput(roundId, projectId, panelId, scheduledAt) {
  return {
    roundId,
    projectId,
    panelId,
    scheduledAt: new Date(scheduledAt),
    locationLabel: 'Lab 3',
  };
}

export async function runVivaSchedulingIntegration(testDatabaseUri) {
  const testDatabase = new URL(testDatabaseUri);
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(testDatabase.hostname)
    || testDatabase.pathname !== '/fyp_viva_m6_test'
  ) {
    throw new Error('VIVA_TEST_MONGODB_URI must target local database fyp_viva_m6_test.');
  }

  try {
    await mongoose.connect(testDatabaseUri);
    await mongoose.connection.dropDatabase();
    await Promise.all([
      User.init(),
      Project.init(),
      VivaRound.init(),
      VivaPanel.init(),
      VivaSession.init(),
      VivaAuditEvent.init(),
    ]);

    const [admin, supervisorOne, supervisorTwo, supervisorThree, supervisorFour, supervisorFive, studentOne, studentTwo, studentThree, studentFour, studentFive, studentSix] = await User.create([
      { name: 'Admin Example', email: 'admin.schedule@example.test', rollNo: 'A26-0001', password: 'not-a-real-password', role: 'admin' },
      { name: 'Supervisor One', email: 'supervisor.one@example.test', rollNo: 'E26-0001', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Two', email: 'supervisor.two@example.test', rollNo: 'E26-0002', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Three', email: 'supervisor.three@example.test', rollNo: 'E26-0003', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Four', email: 'supervisor.four@example.test', rollNo: 'E26-0004', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Five', email: 'supervisor.five@example.test', rollNo: 'E26-0005', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Student One', email: 'student.one@example.test', rollNo: 'F26-0001', password: 'not-a-real-password', role: 'student' },
      { name: 'Student Two', email: 'student.two@example.test', rollNo: 'F26-0002', password: 'not-a-real-password', role: 'student' },
      { name: 'Student Three', email: 'student.three@example.test', rollNo: 'F26-0003', password: 'not-a-real-password', role: 'student' },
      { name: 'Student Four', email: 'student.four@example.test', rollNo: 'F26-0004', password: 'not-a-real-password', role: 'student' },
      { name: 'Student Five', email: 'student.five@example.test', rollNo: 'F26-0005', password: 'not-a-real-password', role: 'student' },
      { name: 'Student Six', email: 'student.six@example.test', rollNo: 'F26-0006', password: 'not-a-real-password', role: 'student' },
    ]);
    const actor = { id: String(admin._id), name: admin.name, rollNo: admin.rollNo };

    const [projectOne, projectTwo, projectThree, projectFour, projectFive, projectSix] = await Project.create([
      { supervisorId: supervisorOne._id, members: [studentOne._id, studentTwo._id], inviteCode: 'SCHED01', title: 'Alpha team' },
      { supervisorId: supervisorTwo._id, members: [studentThree._id], inviteCode: 'SCHED02', title: 'Beta team' },
      { supervisorId: supervisorFive._id, members: [studentOne._id], inviteCode: 'SCHED03', title: 'Shared-student team' },
      { supervisorId: supervisorFive._id, members: [studentFour._id], inviteCode: 'SCHED04', title: 'Delta team' },
      { supervisorId: supervisorFive._id, members: [studentFive._id], inviteCode: 'SCHED05', title: 'Echo team' },
      { supervisorId: supervisorFive._id, members: [studentSix._id], inviteCode: 'SCHED06', title: 'Foxtrot team' },
    ]);
    const round = await VivaRound.create({
      name: 'Scheduling Viva',
      targetPanelSize: 2,
      minimumPanelSize: 2,
      vivaDurationMinutes: 30,
      projectIds: [projectOne._id, projectTwo._id, projectThree._id, projectFour._id, projectFive._id, projectSix._id],
      examinerIds: [supervisorOne._id, supervisorTwo._id, supervisorThree._id, supervisorFour._id, supervisorFive._id],
    });
    const [primaryPanel, secondaryPanel, undersizedPanel] = await VivaPanel.create([
      { roundId: round._id, examinerIds: [supervisorTwo._id, supervisorThree._id], panelAdminId: supervisorTwo._id, locationLabel: 'Lab 3' },
      { roundId: round._id, examinerIds: [supervisorOne._id, supervisorFour._id], panelAdminId: supervisorOne._id, locationLabel: 'Lab 3' },
      { roundId: round._id, examinerIds: [supervisorFive._id], panelAdminId: supervisorFive._id, locationLabel: 'Lab 3' },
    ]);

    const firstSchedule = await scheduleVivaSession(
      scheduleInput(String(round._id), String(projectOne._id), String(primaryPanel._id), '2026-10-10T09:00:00.000Z'),
      actor
    );
    assert.equal(firstSchedule.success, true, firstSchedule.success ? '' : firstSchedule.error);
    assert.equal(firstSchedule.schedule.vivaEndsAt, '2026-10-10T09:30:00.000Z');
    assert.equal(await VivaAuditEvent.countDocuments({ event: 'session-scheduled' }), 1);

    const ownSupervisor = await scheduleVivaSession(
      scheduleInput(String(round._id), String(projectTwo._id), String(primaryPanel._id), '2026-10-10T10:00:00.000Z'),
      actor
    );
    assert.equal(ownSupervisor.success, true, ownSupervisor.success ? '' : ownSupervisor.error);

    const undersizedPanelResult = await scheduleVivaSession(
      scheduleInput(String(round._id), String(projectFour._id), String(undersizedPanel._id), '2026-10-10T10:00:00.000Z'),
      actor
    );
    assert.equal(undersizedPanelResult.success, false);
    assert.match(undersizedPanelResult.error, /cannot conduct/);

    const teacherConflict = await scheduleVivaSession(
      scheduleInput(String(round._id), String(projectFour._id), String(primaryPanel._id), '2026-10-10T09:15:00.000Z'),
      actor
    );
    assert.equal(teacherConflict.success, false);
    assert.match(teacherConflict.error, /teacher is already booked/);

    const studentConflict = await scheduleVivaSession(
      scheduleInput(String(round._id), String(projectThree._id), String(secondaryPanel._id), '2026-10-10T09:15:00.000Z'),
      actor
    );
    assert.equal(studentConflict.success, false);
    assert.match(studentConflict.error, /team member is already booked/);

    const secondSchedule = await scheduleVivaSession(
      scheduleInput(String(round._id), String(projectFour._id), String(secondaryPanel._id), '2026-10-10T10:00:00.000Z'),
      actor
    );
    assert.equal(secondSchedule.success, true, secondSchedule.success ? '' : secondSchedule.error);

    const duplicateAttempt = await scheduleVivaSession(
      scheduleInput(String(round._id), String(projectFour._id), String(secondaryPanel._id), '2026-10-10T11:00:00.000Z'),
      actor
    );
    assert.equal(duplicateAttempt.success, false);
    assert.match(duplicateAttempt.error, /already has a Viva attempt/);

    const rescheduled = await rescheduleVivaSession(
      secondSchedule.schedule.id,
      secondSchedule.schedule.version,
      scheduleInput(String(round._id), String(projectFour._id), String(secondaryPanel._id), '2026-10-10T11:30:00.000Z'),
      actor
    );
    assert.equal(rescheduled.success, true, rescheduled.success ? '' : rescheduled.error);
    assert.equal(rescheduled.schedule.version, 1);
    assert.equal(rescheduled.schedule.vivaEndsAt, '2026-10-10T12:00:00.000Z');

    const staleReschedule = await rescheduleVivaSession(
      secondSchedule.schedule.id,
      secondSchedule.schedule.version,
      scheduleInput(String(round._id), String(projectFour._id), String(secondaryPanel._id), '2026-10-10T12:30:00.000Z'),
      actor
    );
    assert.equal(staleReschedule.success, false);
    assert.equal(staleReschedule.reason, 'concurrent-change');

    await VivaPanel.updateOne({ _id: secondaryPanel._id }, { $set: { locationLabel: 'Lab 4' } });
    await VivaSession.updateOne({ _id: secondSchedule.schedule.id }, { $set: { locationLabel: 'Lab 4' } });
    for (const [schedule, panel, teachers] of [
      [firstSchedule.schedule, primaryPanel, [supervisorTwo, supervisorThree]],
      [secondSchedule.schedule, secondaryPanel, [supervisorOne, supervisorFour]],
    ]) {
      const examiners = teachers.map(({ _id, name, rollNo }) => ({ userId: String(_id), name, rollNo }));
      await VivaSession.updateOne({ _id: schedule.id }, {
        $set: { panelSnapshot: { panelId: String(panel._id), panelAdmin: examiners[0], examiners } },
      });
    }
    const occupiedTargetPanel = await scheduleVivaSession({
      ...scheduleInput(String(round._id), String(projectFive._id), String(secondaryPanel._id), '2026-10-10T09:00:00.000Z'),
      locationLabel: 'Lab 4',
    }, actor);
    assert.equal(occupiedTargetPanel.success, true, occupiedTargetPanel.error);
    const swapInput = {
      first: { sessionId: firstSchedule.schedule.id, version: firstSchedule.schedule.version },
      second: { sessionId: rescheduled.schedule.id, version: rescheduled.schedule.version },
    };
    const concurrentSwaps = await Promise.all([
      swapVivaSessionPanels(swapInput, actor),
      swapVivaSessionPanels(swapInput, actor),
    ]);
    assert.equal(concurrentSwaps.filter((result) => result.success).length, 1);
    assert.equal(concurrentSwaps.filter((result) => !result.success && result.reason === 'concurrent-change').length, 1);
    const successfulSwap = concurrentSwaps.find((result) => result.success);
    const swappedById = new Map(successfulSwap.schedules.map((schedule) => [schedule.id, schedule]));
    assert.equal(swappedById.get(firstSchedule.schedule.id).panelId, String(secondaryPanel._id));
    assert.equal(swappedById.get(firstSchedule.schedule.id).locationLabel, 'Lab 4');
    assert.equal(swappedById.get(firstSchedule.schedule.id).scheduledAt, rescheduled.schedule.scheduledAt);
    assert.equal(swappedById.get(firstSchedule.schedule.id).vivaEndsAt, rescheduled.schedule.vivaEndsAt);
    assert.equal(swappedById.get(secondSchedule.schedule.id).panelId, String(primaryPanel._id));
    assert.equal(swappedById.get(secondSchedule.schedule.id).locationLabel, 'Lab 3');
    assert.equal(swappedById.get(secondSchedule.schedule.id).scheduledAt, firstSchedule.schedule.scheduledAt);
    assert.equal(swappedById.get(secondSchedule.schedule.id).vivaEndsAt, firstSchedule.schedule.vivaEndsAt);
    const movedSession = await VivaSession.findById(firstSchedule.schedule.id).lean();
    assert.equal(movedSession.panelSnapshot.panelAdmin.userId, String(supervisorOne._id));
    assert.equal(await VivaAuditEvent.countDocuments({ event: 'session-panel-swapped' }), 2);
    await VivaSession.deleteOne({ _id: occupiedTargetPanel.schedule.id });

    const movedToPrimary = swappedById.get(secondSchedule.schedule.id);
    const samePanelSwap = await swapVivaSessionPanels({
      first: { sessionId: movedToPrimary.id, version: movedToPrimary.version },
      second: { sessionId: ownSupervisor.schedule.id, version: ownSupervisor.schedule.version },
    }, actor);
    assert.equal(samePanelSwap.success, true, samePanelSwap.error);
    const samePanelById = new Map(samePanelSwap.schedules.map((schedule) => [schedule.id, schedule]));
    assert.equal(samePanelById.get(movedToPrimary.id).scheduledAt, ownSupervisor.schedule.scheduledAt);
    assert.equal(samePanelById.get(ownSupervisor.schedule.id).scheduledAt, movedToPrimary.scheduledAt);
    assert.ok(samePanelSwap.schedules.every(({ panelId, locationLabel }) => (
      panelId === String(primaryPanel._id) && locationLabel === 'Lab 3'
    )));
    const unchanged = await VivaSession.findById(firstSchedule.schedule.id).lean();
    assert.equal(unchanged.scheduledAt.toISOString(), rescheduled.schedule.scheduledAt);

    const foreignRound = await VivaRound.create({
      name: 'Foreign round',
      targetPanelSize: 2,
      minimumPanelSize: 2,
      vivaDurationMinutes: 30,
      projectIds: [projectFive._id],
      examinerIds: [supervisorOne._id, supervisorFour._id],
    });
    const foreignSession = await VivaSession.create({
      roundId: foreignRound._id,
      panelId: secondaryPanel._id,
      projectId: projectFive._id,
      scheduledAt: new Date('2026-10-11T09:00:00.000Z'),
      vivaEndsAt: new Date('2026-10-11T09:30:00.000Z'),
      locationLabel: 'Foreign Lab',
    });
    const crossRoundSwap = await swapVivaSessionPanels({
      first: { sessionId: firstSchedule.schedule.id, version: swappedById.get(firstSchedule.schedule.id).version },
      second: { sessionId: String(foreignSession._id), version: 0 },
    }, actor);
    assert.equal(crossRoundSwap.success, false);
    assert.equal(crossRoundSwap.reason, 'invalid');
    await VivaSession.deleteOne({ _id: foreignSession._id });
    await VivaRound.deleteOne({ _id: foreignRound._id });

    await VivaSession.updateOne({ _id: secondSchedule.schedule.id }, { $set: { startedAt: new Date('2026-10-10T11:30:00.000Z') } });
    const startedSwap = await swapVivaSessionPanels({
      first: { sessionId: firstSchedule.schedule.id, version: swappedById.get(firstSchedule.schedule.id).version },
      second: { sessionId: secondSchedule.schedule.id, version: swappedById.get(secondSchedule.schedule.id).version },
    }, actor);
    assert.equal(startedSwap.success, false);
    assert.equal(startedSwap.reason, 'not-swappable');
    const startedReschedule = await rescheduleVivaSession(
      secondSchedule.schedule.id,
      rescheduled.schedule.version,
      scheduleInput(String(round._id), String(projectFour._id), String(secondaryPanel._id), '2026-10-10T12:30:00.000Z'),
      actor
    );
    assert.equal(startedReschedule.success, false);
    assert.equal(startedReschedule.reason, 'not-reschedulable');

    const concurrentSchedules = await Promise.all([
      scheduleVivaSession(
        scheduleInput(String(round._id), String(projectFive._id), String(primaryPanel._id), '2026-10-10T14:00:00.000Z'),
        actor
      ),
      scheduleVivaSession(
        scheduleInput(String(round._id), String(projectSix._id), String(primaryPanel._id), '2026-10-10T14:00:00.000Z'),
        actor
      ),
    ]);
    assert.equal(concurrentSchedules.filter((result) => result.success).length, 1);
    assert.equal(concurrentSchedules.filter((result) => !result.success).length, 1);

    const schedules = await getVivaSchedules();
    assert.equal(schedules.length, 4);
    assert.equal(await VivaAuditEvent.countDocuments({ event: 'session-scheduled' }), 6);

    const legacyMissing = new mongoose.Types.ObjectId();
    const runningMissing = new mongoose.Types.ObjectId();
    const cleanupRound = await VivaRound.create({
      name: 'Missing-project cleanup',
      targetPanelSize: 2,
      minimumPanelSize: 2,
      vivaDurationMinutes: 30,
      projectIds: [legacyMissing, runningMissing, ...round.projectIds],
      examinerIds: round.examinerIds,
    });
    const [cleanupPanel, unaffectedPanel] = await VivaPanel.create([primaryPanel, secondaryPanel].map(panel => ({
      roundId: cleanupRound._id, examinerIds: panel.examinerIds, panelAdminId: panel.panelAdminId, locationLabel: 'Lab 3',
    })));
    const addSlot = (project, panel, start, end, fields = {}) => VivaSession.create({
      roundId: cleanupRound._id, projectId: project, panelId: panel._id, locationLabel: 'Lab 3',
      scheduledAt: new Date(start), vivaEndsAt: new Date(end), ...fields,
    });
    const time = (clock) => `2040-01-05T${clock}:00.000Z`;
    const past = await addSlot(new mongoose.Types.ObjectId(), cleanupPanel, '2000-01-05T09:00:00.000Z', '2000-01-05T09:30:00.000Z');
    const running = await addSlot(runningMissing, cleanupPanel, time('08:30'), time('09:00'), { startedAt: new Date(time('08:30')) });
    const completed = await addSlot(new mongoose.Types.ObjectId(), cleanupPanel, time('08:00'), time('08:30'), {
      startedAt: new Date(time('08:00')), completedAt: new Date(time('08:30')),
    });
    const firstGap = await addSlot(legacyMissing, cleanupPanel, time('09:00'), time('09:30'));
    const secondGap = await addSlot(projectTwo._id, cleanupPanel, time('09:30'), time('10:00'));
    const next = await addSlot(projectOne._id, cleanupPanel, time('10:00'), time('10:30'));
    const last = await addSlot(projectFour._id, cleanupPanel, time('10:30'), time('11:00'));
    const conflict = await addSlot(projectThree._id, unaffectedPanel, time('09:00'), time('09:30'));

    await Promise.all([
      reconcileMissingVivaProjects(String(cleanupRound._id)),
      reconcileMissingVivaProjects(String(cleanupRound._id)),
    ]);
    const readSlot = (slot) => VivaSession.findById(slot._id).lean();
    assert.equal((await readSlot(firstGap)).cancelledAt instanceof Date, true);
    assert.equal((await readSlot(secondGap)).scheduledAt.toISOString(), time('09:00'));
    assert.equal((await readSlot(next)).scheduledAt.toISOString(), time('09:30'));
    assert.equal((await readSlot(last)).scheduledAt.toISOString(), time('10:00'));
    assert.equal((await readSlot(past)).cancelledAt, null);
    assert.equal((await readSlot(running)).cancelledAt, null);
    assert.equal((await readSlot(completed)).cancelledAt, null);

    await withVivaTransaction((session) => deleteProjectAndUpdateVivas(projectTwo._id, session));
    assert.equal(await Project.exists({ _id: projectTwo._id }), null);
    assert.equal((await readSlot(secondGap)).cancelledAt instanceof Date, true);
    assert.equal((await readSlot(next)).scheduledAt.toISOString(), time('09:30'), 'Shared student prevents a move into 09:00');
    assert.equal((await readSlot(next)).vivaEndsAt.toISOString(), time('10:00'));
    assert.equal((await readSlot(last)).scheduledAt.toISOString(), time('10:00'));
    assert.equal((await readSlot(conflict)).scheduledAt.toISOString(), time('09:00'));
    assert.equal((await readSlot(next)).version, 1);
    assert.equal(await VivaAuditEvent.countDocuments({
      event: 'session-cancelled', sessionId: { $in: [firstGap._id, secondGap._id] },
    }), 2);
    assert.ok(!(await getVivaSchedules()).some(({ id }) => [String(firstGap._id), String(secondGap._id)].includes(id)));
    await withVivaTransaction((session) => deleteProjectAndUpdateVivas(projectOne._id, session));
    assert.equal((await readSlot(last)).scheduledAt.toISOString(), time('09:30'));
    assert.equal((await readSlot(last)).vivaEndsAt.toISOString(), time('10:00'));
    assert.equal((await readSlot(last)).version, 2);
    assert.equal(await VivaAuditEvent.countDocuments({ event: 'session-rescheduled', sessionId: last._id }), 2);

    console.log(JSON.stringify({
      database: testDatabase.pathname.slice(1),
      seededUsers: 12,
      seededTeams: 6,
      verified: ['panel-eligibility', 'own-supervisor-assignment', 'teacher-overlap', 'student-overlap', 'duplicate-attempt', 'reschedule', 'panel-swap', 'swap-race', 'optimistic-concurrency', 'concurrent-overlap', 'started-session-lock', 'utc-reservation'],
    }));
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  }
}
