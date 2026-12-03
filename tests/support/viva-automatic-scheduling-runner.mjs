import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import mongoose from 'mongoose';

import { importTypeScriptModuleWithDependencies } from './importTypeScript.mjs';

const [
  { default: User },
  { default: Project },
  { default: VivaRound },
  { default: VivaPanel },
  { default: VivaSession },
  { default: VivaAuditEvent },
  { applyAutomaticVivaSchedule, getConfirmedVivaSchedulesForStudent, parseVivaAutomaticScheduleInput, previewAutomaticVivaSchedule, scheduleVivaSession },
  { appendVivaSession, confirmVivaRound },
  { startVivaSession },
] = await Promise.all([
  importTypeScriptModuleWithDependencies('models/User.ts'),
  importTypeScriptModuleWithDependencies('models/Project.ts'),
  importTypeScriptModuleWithDependencies('models/VivaRound.ts'),
  importTypeScriptModuleWithDependencies('models/VivaPanel.ts'),
  importTypeScriptModuleWithDependencies('models/VivaSession.ts'),
  importTypeScriptModuleWithDependencies('models/VivaAuditEvent.ts'),
  importTypeScriptModuleWithDependencies('lib/vivaScheduling.ts'),
  importTypeScriptModuleWithDependencies('lib/vivaRoundAdmin.ts'),
  importTypeScriptModuleWithDependencies('lib/vivaSessionDashboard.ts'),
]);

function availability(roundId, startsAt, endsAt) {
  return {
    roundId,
    availability: [{
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
      locationLabel: 'Lab 3',
    }],
  };
}

function scheduleInput(roundId, projectId, panelId, scheduledAt) {
  return {
    roundId,
    projectId,
    panelId,
    scheduledAt: new Date(scheduledAt),
    locationLabel: 'Lab 3',
  };
}

function hasIntervalOverlap(first, second) {
  return first.scheduledAt < second.vivaEndsAt && first.vivaEndsAt > second.scheduledAt;
}

function assertPreviewHasNoResourceConflicts(draft, panelsById, projectsById) {
  const reservationsByResource = new Map();

  for (const schedule of draft.scheduled) {
    const reservation = {
      scheduledAt: new Date(schedule.scheduledAt),
      vivaEndsAt: new Date(schedule.vivaEndsAt),
    };
    const panel = panelsById.get(schedule.panelId);
    const project = projectsById.get(schedule.projectId);
    assert.ok(panel);
    assert.ok(project);

    const resourceIds = [
      ...panel.examinerIds.map(String),
      ...project.members.map(String),
    ];
    for (const resourceId of resourceIds) {
      const reservations = reservationsByResource.get(resourceId) || [];
      assert.equal(reservations.some((existing) => hasIntervalOverlap(reservation, existing)), false, `${resourceId} is double-booked`);
      reservations.push(reservation);
      reservationsByResource.set(resourceId, reservations);
    }
  }
}

async function runLargeDraftBenchmark() {
  const supervisorCount = 100;
  const teamCount = 500;
  const roomCount = 25;
  const slotsPerRoom = 40;
  const supervisors = await User.insertMany(Array.from({ length: supervisorCount }, (_, index) => ({
    name: `Performance Supervisor ${index + 1}`,
    email: `performance.supervisor.${index + 1}@example.test`,
    rollNo: `PERF-S-${String(index + 1).padStart(3, '0')}`,
    password: 'not-a-real-password',
    role: 'supervisor',
  })));
  const students = await User.insertMany(Array.from({ length: teamCount }, (_, index) => ({
    name: `Performance Student ${index + 1}`,
    email: `performance.student.${index + 1}@example.test`,
    rollNo: `PERF-T-${String(index + 1).padStart(3, '0')}`,
    password: 'not-a-real-password',
    role: 'student',
  })));
  const projects = await Project.insertMany(Array.from({ length: teamCount }, (_, index) => ({
    supervisorId: supervisors[index % supervisorCount]._id,
    members: [students[index]._id],
    inviteCode: `PERF${String(index + 1).padStart(4, '0')}`,
    title: `Performance team ${index + 1}`,
  })));
  const round = await VivaRound.create({
    name: 'Automatic Scheduling Performance',
    targetPanelSize: 2,
    minimumPanelSize: 2,
    vivaDurationMinutes: 30,
    projectIds: projects.map((project) => project._id),
    examinerIds: supervisors.map((supervisor) => supervisor._id),
  });
  const panels = await VivaPanel.insertMany(Array.from({ length: supervisorCount / 2 }, (_, index) => ({
    roundId: round._id,
    examinerIds: [supervisors[index * 2]._id, supervisors[index * 2 + 1]._id],
    panelAdminId: supervisors[index * 2]._id,
  })));
  const startsAt = new Date('2026-12-01T06:00:00.000Z');
  const endsAt = new Date(startsAt.getTime() + slotsPerRoom * 30 * 60_000);
  const input = {
    roundId: String(round._id),
    availability: Array.from({ length: roomCount }, (_, index) => ({
      startsAt,
      endsAt,
      locationLabel: `Performance Room ${index + 1}`,
    })),
  };

  const previewStartedAt = performance.now();
  const preview = await previewAutomaticVivaSchedule(input);
  const previewDurationMilliseconds = performance.now() - previewStartedAt;
  assert.equal(preview.success, true, preview.success ? '' : preview.error);
  if (!preview.success) throw new Error(preview.error);
  assert.equal(preview.draft.scheduled.length, teamCount);
  assert.equal(preview.draft.unplaced.length, 0);
  assertPreviewHasNoResourceConflicts(
    preview.draft,
    new Map(panels.map((panel) => [String(panel._id), panel])),
    new Map(projects.map((project) => [String(project._id), project]))
  );
  assert.ok(
    previewDurationMilliseconds < 2_000,
    `500 teams, 50 panels, and 1,000 slots took ${previewDurationMilliseconds.toFixed(0)}ms to preview.`
  );

  return { previewDurationMilliseconds, seededUsers: supervisors.length + students.length, seededTeams: projects.length };
}

export async function runVivaAutomaticSchedulingIntegration(testDatabaseUri) {
  const testDatabase = new URL(testDatabaseUri);
  if (
    !['127.0.0.1', 'localhost', '::1'].includes(testDatabase.hostname)
    || testDatabase.pathname !== '/fyp_viva_m13_test'
  ) {
    throw new Error('VIVA_TEST_MONGODB_URI must target local database fyp_viva_m13_test.');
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

    const [
      admin,
      supervisorOne,
      supervisorTwo,
      supervisorThree,
      supervisorFour,
      supervisorFive,
      supervisorSix,
      studentOne,
      studentTwo,
      studentThree,
      studentFour,
      studentFive,
      studentSix,
    ] = await User.create([
      { name: 'Admin Example', email: 'admin.auto@example.test', rollNo: 'A26-0013', password: 'not-a-real-password', role: 'admin' },
      { name: 'Supervisor One', email: 'auto.supervisor.one@example.test', rollNo: 'E26-0101', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Two', email: 'auto.supervisor.two@example.test', rollNo: 'E26-0102', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Three', email: 'auto.supervisor.three@example.test', rollNo: 'E26-0103', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Four', email: 'auto.supervisor.four@example.test', rollNo: 'E26-0104', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Five', email: 'auto.supervisor.five@example.test', rollNo: 'E26-0105', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Supervisor Six', email: 'auto.supervisor.six@example.test', rollNo: 'E26-0106', password: 'not-a-real-password', role: 'supervisor' },
      { name: 'Student One', email: 'auto.student.one@example.test', rollNo: 'F26-0101', password: 'not-a-real-password', role: 'student', program: 'BSCS' },
      { name: 'Student Two', email: 'auto.student.two@example.test', rollNo: 'F26-0102', password: 'not-a-real-password', role: 'student', program: 'BSCS' },
      { name: 'Student Three', email: 'auto.student.three@example.test', rollNo: 'F26-0103', password: 'not-a-real-password', role: 'student', program: 'BSCS' },
      { name: 'Student Four', email: 'auto.student.four@example.test', rollNo: 'F26-0104', password: 'not-a-real-password', role: 'student', program: 'BSAI' },
      { name: 'Student Five', email: 'auto.student.five@example.test', rollNo: 'F26-0105', password: 'not-a-real-password', role: 'student' },
      { name: 'Student Six', email: 'auto.student.six@example.test', rollNo: 'F26-0106', password: 'not-a-real-password', role: 'student' },
    ]);
    const actor = { id: String(admin._id), name: admin.name, rollNo: admin.rollNo };

    const [alpha, beta, gamma, delta, echo, existing] = await Project.create([
      { supervisorId: supervisorOne._id, members: [studentOne._id], inviteCode: 'AUTO01', title: 'Alpha team' },
      { supervisorId: supervisorTwo._id, members: [studentTwo._id], inviteCode: 'AUTO02', title: 'Beta team' },
      { supervisorId: supervisorThree._id, members: [studentThree._id], inviteCode: 'AUTO03', title: 'Gamma team' },
      { supervisorId: supervisorFour._id, members: [studentFour._id], inviteCode: 'AUTO04', title: 'Delta team' },
      { supervisorId: supervisorSix._id, members: [studentFive._id], inviteCode: 'AUTO05', title: 'Echo team' },
      { supervisorId: supervisorSix._id, members: [studentSix._id], inviteCode: 'AUTO06', title: 'Existing team' },
    ]);
    const round = await VivaRound.create({
      name: 'Automatic Scheduling Viva',
      targetPanelSize: 2,
      minimumPanelSize: 2,
      vivaDurationMinutes: 30,
      projectIds: [alpha._id, beta._id, gamma._id, delta._id, echo._id, existing._id],
      examinerIds: [
        supervisorOne._id,
        supervisorTwo._id,
        supervisorThree._id,
        supervisorFour._id,
        supervisorFive._id,
        supervisorSix._id,
      ],
    });
    const [firstPanel, secondPanel, undersizedPanel] = await VivaPanel.create([
      {
        roundId: round._id,
        examinerIds: [supervisorTwo._id, supervisorThree._id],
        panelAdminId: supervisorTwo._id,
        locationLabel: 'Lab 3',
      },
      {
        roundId: round._id,
        examinerIds: [supervisorFour._id, supervisorFive._id],
        panelAdminId: supervisorFour._id,
      },
      { roundId: round._id, examinerIds: [supervisorSix._id], panelAdminId: supervisorSix._id },
    ]);
    const seededSchedule = await scheduleVivaSession(
      scheduleInput(String(round._id), String(existing._id), String(firstPanel._id), '2026-11-10T10:00:00.000Z'),
      actor
    );
    assert.equal(seededSchedule.success, true, seededSchedule.success ? '' : seededSchedule.error);

    const limitedPreview = await previewAutomaticVivaSchedule(
      availability(String(round._id), '2026-11-10T10:00:00.000Z', '2026-11-10T10:30:00.000Z')
    );
    assert.equal(limitedPreview.success, true, limitedPreview.success ? '' : limitedPreview.error);
    if (!limitedPreview.success) throw new Error(limitedPreview.error);
    assert.equal(limitedPreview.draft.scheduled.length, 1);
    assert.equal(limitedPreview.draft.unplaced.length, 5);
    assert.ok(limitedPreview.draft.unplaced.some((entry) => entry.projectId === String(existing._id)));

    const overlappingWindowPreview = parseVivaAutomaticScheduleInput({
      roundId: String(round._id),
      availability: [
        {
          startsAt: '2026-11-10T09:00:00.000Z',
          endsAt: '2026-11-10T10:00:00.000Z',
          locationLabel: 'Lab 3',
        },
        {
          startsAt: '2026-11-10T09:15:00.000Z',
          endsAt: '2026-11-10T10:15:00.000Z',
          locationLabel: 'Lab 4',
        },
      ],
    });
    assert.equal(overlappingWindowPreview.success, false);
    assert.match(overlappingWindowPreview.error, /same availability window/);

    const reservedRoom = {
      startsAt: new Date('2026-11-10T09:00:00.000Z'),
      endsAt: new Date('2026-11-10T10:30:00.000Z'),
      locationLabel: 'lab 3',
      panelCount: 1,
      programs: ['BSCS'],
    };
    const overflowRoom = {
      startsAt: reservedRoom.startsAt,
      endsAt: reservedRoom.endsAt,
      locationLabel: 'Lab 4',
      panelCount: 1,
      panelIds: [String(secondPanel._id)],
    };
    const configuredInput = { roundId: String(round._id), availability: [reservedRoom, overflowRoom] };
    const configured = await previewAutomaticVivaSchedule(configuredInput);
    assert.equal(configured.success, true, configured.error);
    assert.deepEqual(configured.draft.panelRooms, [
      { panelId: String(firstPanel._id), locationLabel: 'lab 3' },
      { panelId: String(secondPanel._id), locationLabel: 'Lab 4' },
    ]);
    const csIds = [alpha, beta, gamma].map((project) => String(project._id));
    const reserved = configured.draft.scheduled.filter((entry) => entry.locationLabel === reservedRoom.locationLabel);
    assert.equal(reserved.length, 2);
    assert.ok(reserved.every((entry) => csIds.includes(entry.projectId)));
    assert.ok(configured.draft.scheduled.some((entry) => entry.locationLabel === 'Lab 4' && csIds.includes(entry.projectId)));
    assertPreviewHasNoResourceConflicts(
      configured.draft,
      new Map([firstPanel, secondPanel].map((panel) => [String(panel._id), panel])),
      new Map([alpha, beta, gamma, delta, echo].map((project) => [String(project._id), project]))
    );

    assert.ok(configured.draft.scheduled.some((entry) => entry.locationLabel === 'Lab 4' && entry.projectId === String(delta._id)));

    const movePanel = await previewAutomaticVivaSchedule({
      ...configuredInput,
      availability: [reservedRoom, { ...overflowRoom, panelIds: [String(firstPanel._id)] }],
    });
    assert.equal(movePanel.success, true, movePanel.error);
    assert.ok(movePanel.draft.panelRooms.some((room) => room.panelId === String(firstPanel._id) && room.locationLabel === 'Lab 4'));

    const exactCounts = await previewAutomaticVivaSchedule({
      ...configuredInput,
      availability: [{ ...reservedRoom, panelCount: 2 }, { ...overflowRoom, panelCount: 0, panelIds: [] }],
    });
    assert.equal(exactCounts.success, true, exactCounts.error);
    assert.equal(exactCounts.draft.panelRooms.length, 2);
    assert.ok(exactCounts.draft.panelRooms.every((entry) => entry.locationLabel.toLowerCase() === 'lab 3'));
    assert.ok(exactCounts.draft.scheduled.every((entry) => csIds.includes(entry.projectId)));


    const previewInput = availability(
      String(round._id),
      '2026-11-10T09:00:00.000Z',
      '2026-11-10T11:00:00.000Z'
    );
    const [firstPreview, secondPreview] = await Promise.all([
      previewAutomaticVivaSchedule(previewInput),
      previewAutomaticVivaSchedule(previewInput),
    ]);
    assert.equal(firstPreview.success, true, firstPreview.success ? '' : firstPreview.error);
    assert.equal(secondPreview.success, true, secondPreview.success ? '' : secondPreview.error);
    if (!firstPreview.success || !secondPreview.success) throw new Error('Automatic Viva preview unexpectedly failed.');
    assert.equal(firstPreview.draft.scheduled.length, 5);
    assert.equal(firstPreview.draft.unplaced.length, 1);
    assert.ok(firstPreview.draft.unplaced.some((entry) => entry.projectId === String(existing._id)));
    assert.ok(firstPreview.draft.scheduled.every((entry) => entry.panelId !== String(undersizedPanel._id)));
    assert.ok(firstPreview.draft.scheduled.every((entry) => (
      entry.panelId !== String(firstPanel._id) || entry.scheduledAt !== '2026-11-10T10:00:00.000Z'
    )));

    const automaticSaveInput = (draft, roundId = String(round._id)) => ({
      roundId,
      panelRooms: draft.panelRooms,
      schedules: draft.scheduled.map((entry) => ({
        roundId,
        projectId: entry.projectId,
        panelId: entry.panelId,
        scheduledAt: new Date(entry.scheduledAt),
        locationLabel: entry.locationLabel,
      })),
    });
    const concurrentApplies = await Promise.all([
      applyAutomaticVivaSchedule(automaticSaveInput(firstPreview.draft), actor),
      applyAutomaticVivaSchedule(automaticSaveInput(firstPreview.draft), actor),
    ]);
    assert.equal(concurrentApplies.filter((result) => result.success).length, 1);
    const applied = concurrentApplies.find((result) => result.success);
    assert.ok(applied?.success);
    if (!applied?.success) throw new Error('Automatic Viva schedule did not save.');
    assert.equal(applied.schedules.length, 5);
    assert.equal(await VivaSession.countDocuments({}), 6);
    assert.equal(await VivaAuditEvent.countDocuments({ event: 'session-scheduled' }), 6);
    const persistedPanels = await VivaPanel.find({ _id: { $in: [firstPanel._id, secondPanel._id] } }).lean();
    assert.ok(persistedPanels.every((panel) => panel.locationLabel === 'Lab 3'));
    assert.ok(applied.schedules.some((first) => applied.schedules.some((second) => (
      first.id !== second.id
      && first.panelId !== second.panelId
      && first.scheduledAt === second.scheduledAt
      && first.locationLabel === second.locationLabel
    ))));

    const cancelledProjectId = applied.schedules[0].projectId;
    await VivaSession.updateOne(
      { _id: applied.schedules[0].id },
      { $set: { cancelledAt: new Date('2026-11-10T12:00:00.000Z') } }
    );
    const stalePreview = await previewAutomaticVivaSchedule(
      availability(String(round._id), '2026-11-10T11:00:00.000Z', '2026-11-10T11:30:00.000Z')
    );
    assert.equal(stalePreview.success, true, stalePreview.success ? '' : stalePreview.error);
    if (!stalePreview.success) throw new Error(stalePreview.error);
    assert.equal(stalePreview.draft.scheduled.length, 1);
    assert.equal(stalePreview.draft.scheduled[0].projectId, cancelledProjectId);

    const replacement = stalePreview.draft.scheduled[0];
    const fixedRoomRejection = await scheduleVivaSession({
      roundId: String(round._id),
      projectId: replacement.projectId,
      panelId: replacement.panelId,
      scheduledAt: new Date(replacement.scheduledAt),
      locationLabel: 'Lab 4',
    }, actor);
    assert.equal(fixedRoomRejection.success, false);
    assert.match(fixedRoomRejection.error, /requested room/);
    const concurrentManualSchedule = await scheduleVivaSession({
      roundId: String(round._id),
      projectId: replacement.projectId,
      panelId: replacement.panelId,
      scheduledAt: new Date(replacement.scheduledAt),
      locationLabel: replacement.locationLabel,
    }, actor);
    assert.equal(concurrentManualSchedule.success, true, concurrentManualSchedule.success ? '' : concurrentManualSchedule.error);

    const staleApply = await applyAutomaticVivaSchedule(automaticSaveInput(stalePreview.draft), actor);
    assert.equal(staleApply.success, false);
    assert.equal(staleApply.reason, 'invalid');
    assert.match(staleApply.error, /already has a Viva attempt/);
    assert.equal(await VivaSession.countDocuments({}), 7);

    const roomOnly = await previewAutomaticVivaSchedule({
      roundId: String(round._id),
      availability: [{ ...overflowRoom, panelCount: 1, panelIds: [String(firstPanel._id)] }],
    });
    assert.equal(roomOnly.success, true, roomOnly.error);
    assert.equal(roomOnly.draft.scheduled.length, 0);
    const savedRoom = await applyAutomaticVivaSchedule(automaticSaveInput(roomOnly.draft), actor);
    assert.equal(savedRoom.success, true, savedRoom.error);
    assert.equal((await VivaPanel.findById(firstPanel._id).lean()).locationLabel, 'Lab 4');
    const firstPanelSessions = await VivaSession.find({ panelId: firstPanel._id, cancelledAt: null }).lean();
    assert.equal(savedRoom.schedules.length, firstPanelSessions.length);
    assert.ok(firstPanelSessions.every(({ locationLabel, version }) => locationLabel === 'Lab 4' && version === 1));
    const existingSession = firstPanelSessions.find(({ projectId }) => String(projectId) === String(existing._id));
    assert.equal(existingSession.scheduledAt.toISOString(), '2026-11-10T10:00:00.000Z');
    assert.equal((await VivaSession.findById(applied.schedules[0].id).lean()).locationLabel, 'Lab 3');
    assert.equal(await VivaSession.countDocuments({}), 7);

    const replacementPreview = await previewAutomaticVivaSchedule({
      ...availability(String(round._id), '2026-11-10T13:00:00.000Z', '2026-11-10T14:00:00.000Z'),
      replaceSaved: true,
    });
    assert.equal(replacementPreview.success, true, replacementPreview.error);
    assert.equal(replacementPreview.draft.scheduled.length, 4);
    assert.equal(await VivaSession.countDocuments({ roundId: round._id, cancelledAt: null }), 6);
    const replacementInput = {
      ...automaticSaveInput(replacementPreview.draft),
      replaceRevision: replacementPreview.draft.replaceRevision,
    };
    const replaced = await applyAutomaticVivaSchedule(replacementInput, actor);
    assert.equal(replaced.success, true, replaced.error);
    assert.equal(replaced.schedules.filter(({ phase }) => phase === 'cancelled').length, 2);
    const survivingSessions = await VivaSession.find({ roundId: round._id, cancelledAt: null }).lean();
    assert.equal(survivingSessions.length, 4);
    assert.ok(survivingSessions.every(({ scheduledAt }) => scheduledAt >= new Date('2026-11-10T13:00:00.000Z')));
    const staleReplacement = await applyAutomaticVivaSchedule(replacementInput, actor);
    assert.equal(staleReplacement.success, false);
    assert.equal(staleReplacement.reason, 'concurrent-change');

    const confirmed = await confirmVivaRound(String(round._id), actor, undefined, {
      roundId: String(round._id),
      panelRooms: [{ panelId: String(firstPanel._id), locationLabel: 'Lab 5' }],
      schedules: [],
    });
    assert.equal(confirmed.success, true, confirmed.error);
    assert.ok(confirmed.schedules.every(({ locationLabel }) => locationLabel === 'Lab 5'));
    const rejectedMove = await applyAutomaticVivaSchedule({
      roundId: String(round._id),
      panelRooms: [{ panelId: String(firstPanel._id), locationLabel: 'Lab 6' }],
      schedules: [],
    }, actor);
    assert.equal(rejectedMove.success, false);
    assert.match(rejectedMove.error, /confirmed/);
    assert.equal((await VivaPanel.findById(firstPanel._id).lean()).locationLabel, 'Lab 5');
    const legacyAppend = await appendVivaSession(
      scheduleInput(String(round._id), String(alpha._id), String(firstPanel._id), '2040-04-12T10:00:00.000Z'),
      actor
    );
    assert.equal(legacyAppend.success, false);
    assert.match(legacyAppend.error, /original availability window/);

    const lateRound = await VivaRound.create({
      name: 'Late additions',
      targetPanelSize: 2,
      minimumPanelSize: 2,
      vivaDurationMinutes: 30,
      projectIds: [alpha._id],
      examinerIds: [supervisorTwo._id, supervisorThree._id],
    });
    const latePanel = await VivaPanel.create({
      roundId: lateRound._id,
      examinerIds: lateRound.examinerIds,
      panelAdminId: supervisorTwo._id,
      locationLabel: 'Lab 3',
    });
    const latePreview = await previewAutomaticVivaSchedule(availability(
      String(lateRound._id), '2040-04-12T09:00:00.000Z', '2040-04-12T10:30:00.000Z'
    ));
    assert.equal(latePreview.success, true, latePreview.error);
    const lateSave = {
      ...automaticSaveInput(latePreview.draft, String(lateRound._id)),
      scheduleWindow: {
        startsAt: new Date(latePreview.draft.scheduleWindow.startsAt),
        endsAt: new Date(latePreview.draft.scheduleWindow.endsAt),
      },
    };
    const lateDraft = await applyAutomaticVivaSchedule(lateSave, actor);
    assert.equal(lateDraft.success, true, lateDraft.error);
    const slot = (project, start) => scheduleInput(String(lateRound._id), String(project._id), String(latePanel._id), start);
    const draftAppend = await appendVivaSession(slot(beta, '2040-04-12T09:30:00.000Z'), actor);
    assert.equal(draftAppend.success, true, draftAppend.error);
    assert.equal(draftAppend.schedule.vivaEndsAt, '2040-04-12T10:00:00.000Z');
    const duplicate = await appendVivaSession(slot(beta, '2040-04-12T10:00:00.000Z'), actor);
    assert.equal(duplicate.success, false);
    assert.match(duplicate.error, /already has a Viva attempt/);
    const lateConfirmation = await confirmVivaRound(String(lateRound._id), actor);
    assert.equal(lateConfirmation.success, true, lateConfirmation.error);
    const started = await startVivaSession(lateDraft.schedules[0].id, {
      id: String(supervisorTwo._id), name: supervisorTwo.name, rollNo: supervisorTwo.rollNo,
    }, new Date('2040-04-12T09:00:00.000Z'));
    assert.equal(started.success, true, started.error);

    const lateStudent = await User.create({
      name: 'Late Viva student', email: 'late-viva@example.test', rollNo: 'F26-0113',
      password: 'not-a-real-password', role: 'student', program: 'BSCS',
    });
    const newProject = await Project.create({
      supervisorId: supervisorThree._id, members: [lateStudent._id], inviteCode: 'AUTOLT', title: 'Late project',
    });
    const earlierSlot = await appendVivaSession(slot(newProject, '2040-04-12T09:30:00.000Z'), actor);
    assert.equal(earlierSlot.success, false);
    assert.equal(earlierSlot.reason, 'concurrent-change');
    const finalSlot = slot(newProject, '2040-04-12T10:00:00.000Z');
    const previousSessions = await VivaSession.find({ roundId: lateRound._id }).sort('_id').lean();
    const attempts = await Promise.all([
      appendVivaSession(finalSlot, actor),
      appendVivaSession(finalSlot, actor),
    ]);
    assert.equal(attempts.filter(result => result.success).length, 1);
    const added = attempts.find(result => result.success);
    assert.equal(added.schedule.vivaEndsAt, '2040-04-12T10:30:00.000Z');
    assert.ok((await getConfirmedVivaSchedulesForStudent(String(lateStudent._id))).some(session => session.id === added.schedule.id));
    const overflow = await appendVivaSession(slot(delta, '2040-04-12T10:30:00.000Z'), actor);
    assert.equal(overflow.success, false);
    assert.match(overflow.error, /end time/);
    assert.deepEqual(await VivaSession.find({ _id: { $in: previousSessions.map(session => session._id) } }).sort('_id').lean(), previousSessions);
    assert.equal(await VivaSession.countDocuments({ roundId: lateRound._id }), 3);
    assert.equal(await VivaAuditEvent.countDocuments({ roundId: lateRound._id, event: 'session-scheduled' }), 3);
    assert.deepEqual((await VivaRound.findById(lateRound._id).lean()).projectIds.map(String), [alpha, beta, newProject].map(project => String(project._id)));

    await mongoose.connection.dropDatabase();
    await Promise.all([
      User.init(),
      Project.init(),
      VivaRound.init(),
      VivaPanel.init(),
      VivaSession.init(),
      VivaAuditEvent.init(),
    ]);
    const benchmark = await runLargeDraftBenchmark();

    console.log(JSON.stringify({
      database: testDatabase.pathname.slice(1),
      seededUsers: benchmark.seededUsers,
      seededTeams: benchmark.seededTeams,
      previewDurationMilliseconds: Math.round(benchmark.previewDurationMilliseconds),
      verified: ['balanced-random-draft', 'shared-room-concurrency', 'fixed-panel-rooms', 'constrained-teams', 'insufficient-capacity', 'panel-eligibility', 'existing-bookings', 'atomic-concurrent-apply', 'stale-draft-revalidation', 'large-round-preview', 'late-append', 'ongoing-round-append', 'duplicate-and-stale-append', 'original-end-cutoff', 'missing-legacy-window'],
    }));
  } finally {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  }
}
