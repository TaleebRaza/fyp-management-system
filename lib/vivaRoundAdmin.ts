import mongoose, { type ClientSession } from 'mongoose';

import VivaRound from '../models/VivaRound';
import VivaAuditEvent from '../models/VivaAuditEvent';
import VivaPanel from '../models/VivaPanel';
import VivaSession from '../models/VivaSession';
import Project from '../models/Project';
import User from '../models/User';
import { collectStorageDeletionTargets } from './storageDeletionTargets';
import { findSharedStorageKeys } from './storageReferenceSafety';
import {
  assertStorageLedgerReady,
  enqueueStorageDeletion,
  StorageProtocolError,
} from './storageProtocol';
import { normalizeStorageKey } from './storageValidation';
import { getVivaPanels, type VivaPanelDto, validateVivaPanelsForRound } from './vivaPanelAdmin';
import {
  getVivaSchedules,
  closeVivaGaps,
  saveAutomaticVivaSchedule,
  saveVivaSession,
  moveVivaSession,
  VivaAutomaticScheduleAbort,
  type VivaAutomaticScheduleSaveInput,
  type VivaScheduleDto,
  type VivaScheduleInput,
} from './vivaScheduling';
import {
  getVivaAppendStart,
  type VivaConfiguration,
  validateVivaConfiguration,
} from './viva';
import { recordVivaAuditEvent, withVivaTransaction } from './vivaPersistence';

export type VivaRoundInput = VivaConfiguration & {
  name: string;
  projectIds: string[];
  examinerIds: string[];
};

export type VivaRoundDto = VivaRoundInput & {
  id: string;
  panelRevision: number;
  scheduleRooms?: string[];
  scheduleWindow?: { startsAt: string; endsAt: string };
  heldProjectIds: string[];
  confirmedAt: string | null;
  frozenAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type VivaTeamOption = {
  id: string;
  title: string;
  program: string;
  members: Array<{ id: string; name: string; rollNo: string }>;
};

export type VivaExaminerOption = {
  id: string;
  name: string;
  rollNo: string;
};

export type VivaRoundAdminData = {
  rounds: VivaRoundDto[];
  teams: VivaTeamOption[];
  examiners: VivaExaminerOption[];
  panels: VivaPanelDto[];
  schedules: VivaScheduleDto[];
};

export type VivaRoundActor = {
  id: string;
  name: string;
  rollNo: string;
};

type VivaRoundRecord = {
  _id: unknown;
  name?: unknown;
  targetPanelSize?: unknown;
  minimumPanelSize?: unknown;
  vivaDurationMinutes?: unknown;
  projectIds?: unknown;
  examinerIds?: unknown;
  panelRevision?: unknown;
  scheduleRevision?: unknown;
  scheduleRooms?: unknown;
  scheduleWindow?: VivaAutomaticScheduleSaveInput['scheduleWindow'];
  heldProjectIds?: unknown;
  confirmedAt?: Date | null;
  frozenAt?: Date | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
};

type ProjectRecord = {
  _id: unknown;
  title?: unknown;
  description?: unknown;
  domains?: unknown;
  tools?: unknown;
  pdfUrl?: unknown;
  pdfSize?: unknown;
  members?: unknown[];
  supervisorId?: unknown;
};

type UserRecord = {
  _id: unknown;
  name?: unknown;
  rollNo?: unknown;
  program?: unknown;
};

type PanelRecord = {
  _id: unknown;
  examinerIds?: unknown[];
  panelAdminId?: unknown;
};

type ScheduledSessionRecord = {
  _id: unknown;
  projectId?: unknown;
  panelId?: unknown;
};

type ParsedVivaRoundInput =
  | { success: true; input: VivaRoundInput }
  | { success: false; error: string };

export type VivaRoundSaveResult =
  | { success: true; round: VivaRoundDto }
  | {
      success: false;
      reason: 'selection-unavailable' | 'not-found' | 'frozen';
      error: string;
    };

export type VivaRoundDeleteResult =
  | { success: true }
  | {
      success: false;
      reason: 'invalid' | 'not-found' | 'frozen';
      error: string;
    };

export type VivaRoundConfirmationResult =
  | { success: true; round: VivaRoundDto; schedules: VivaScheduleDto[] }
  | { success: false; reason: 'invalid' | 'not-found' | 'confirmed' | 'concurrent-change'; error: string };

function readRequiredText(value: unknown, maximumLength: number): string | null {
  if (typeof value !== 'string') return null;

  const text = value.trim();
  return text && text.length <= maximumLength ? text : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseObjectIdList(value: unknown, label: string):
  | { success: true; ids: string[] }
  | { success: false; error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { success: false, error: `Select at least one ${label}.` };
  }

  const ids = value.flatMap((candidate) =>
    typeof candidate === 'string' && mongoose.Types.ObjectId.isValid(candidate)
      ? [candidate]
      : []
  );

  if (ids.length !== value.length || new Set(ids).size !== ids.length) {
    return { success: false, error: `The selected ${label} are invalid.` };
  }

  return { success: true, ids };
}

function asDateString(value: unknown): string | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value.toISOString()
    : null;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function asPanelRevision(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function snapshotPerson(person: UserRecord) {
  return {
    userId: String(person._id),
    name: typeof person.name === 'string' ? person.name : '',
    rollNo: typeof person.rollNo === 'string' ? person.rollNo : '',
  };
}

async function snapshotConfirmedSessions(
  round: VivaRoundRecord,
  sessions: ScheduledSessionRecord[],
  databaseSession: ClientSession,
  panelOnly = false
): Promise<boolean> {
  if (sessions.length === 0) return true;

  const projectIds = [...new Set(sessions.map(({ projectId }) => String(projectId)))];
  const panelIds = [...new Set(sessions.map(({ panelId }) => String(panelId)))];
  const projects = await Project.find({ _id: { $in: projectIds } })
    .select('_id supervisorId members title description domains tools pdfUrl pdfSize')
    .session(databaseSession)
    .lean<ProjectRecord[]>();
  const panels = await VivaPanel.find({ _id: { $in: panelIds }, roundId: round._id })
    .select('_id examinerIds panelAdminId')
    .session(databaseSession)
    .lean<PanelRecord[]>();
  const projectsById = new Map(projects.map((project) => [String(project._id), project]));
  const panelsById = new Map(panels.map((panel) => [String(panel._id), panel]));
  const userIds = [...new Set([
    ...projects.flatMap((project) => [
      ...(project.members || []).map(String),
      String(project.supervisorId || ''),
    ]),
    ...panels.flatMap((panel) => [
      ...(panel.examinerIds || []).map(String),
      String(panel.panelAdminId || ''),
    ]),
  ].filter((id) => mongoose.Types.ObjectId.isValid(id)))];
  const users = await User.find({ _id: { $in: userIds } })
    .select('_id name rollNo')
    .session(databaseSession)
    .lean<UserRecord[]>();
  const usersById = new Map(users.map((user) => [String(user._id), user]));
  const writes = sessions.flatMap((vivaSession) => {
    const project = projectsById.get(String(vivaSession.projectId));
    const panel = panelsById.get(String(vivaSession.panelId));
    const members = (project?.members || []).map((id) => usersById.get(String(id)));
    const supervisor = usersById.get(String(project?.supervisorId || ''));
    const examiners = (panel?.examinerIds || []).map((id) => usersById.get(String(id)));
    const panelAdmin = usersById.get(String(panel?.panelAdminId || ''));
    if (!project || !panel || members.some((person) => !person) || examiners.some((person) => !person) || !panelAdmin) {
      return [];
    }

    return [{
      updateOne: {
        filter: { _id: vivaSession._id, roundId: round._id, startedAt: null, cancelledAt: null },
        update: {
          $set: {
            ...(!panelOnly && { roundSnapshot: {
              name: typeof round.name === 'string' ? round.name : '',
              targetPanelSize: Number(round.targetPanelSize),
              minimumPanelSize: Number(round.minimumPanelSize),
              vivaDurationMinutes: Number(round.vivaDurationMinutes),
            },
            projectSnapshot: {
              projectId: String(project._id),
              title: typeof project.title === 'string' ? project.title : '',
              description: typeof project.description === 'string' ? project.description : '',
              domains: Array.isArray(project.domains) ? project.domains : [],
              tools: typeof project.tools === 'string' ? project.tools : '',
              pdfUrl: typeof project.pdfUrl === 'string' ? project.pdfUrl : '',
              pdfSize: Math.max(Number(project.pdfSize) || 0, 0),
              members: members.map((person) => snapshotPerson(person!)),
              ...(supervisor ? { supervisor: snapshotPerson(supervisor) } : {}),
            },
            }),
            panelSnapshot: {
              panelId: String(panel._id),
              panelAdmin: snapshotPerson(panelAdmin),
              examiners: examiners.map((person) => snapshotPerson(person!)),
            },
          },
        },
      },
    }];
  });
  if (writes.length !== sessions.length) return false;

  const result = await VivaSession.bulkWrite(writes, { session: databaseSession, ordered: true });
  return result.matchedCount === sessions.length;
}

function serializeVivaRound(round: VivaRoundRecord): VivaRoundDto {
  const startsAt = asDateString(round.scheduleWindow?.startsAt);
  const endsAt = asDateString(round.scheduleWindow?.endsAt);
  return {
    id: String(round._id),
    name: typeof round.name === 'string' ? round.name : '',
    targetPanelSize: Number(round.targetPanelSize),
    minimumPanelSize: Number(round.minimumPanelSize),
    vivaDurationMinutes: Number(round.vivaDurationMinutes),
    projectIds: asStringList(round.projectIds),
    examinerIds: asStringList(round.examinerIds),
    panelRevision: asPanelRevision(round.panelRevision),
    scheduleRooms: asStringList(round.scheduleRooms),
    ...(startsAt && endsAt ? { scheduleWindow: { startsAt, endsAt } } : {}),
    heldProjectIds: asStringList(round.heldProjectIds),
    confirmedAt: asDateString(round.confirmedAt),
    frozenAt: asDateString(round.frozenAt),
    createdAt: asDateString(round.createdAt),
    updatedAt: asDateString(round.updatedAt),
  };
}

export function parseVivaRoundInput(value: unknown): ParsedVivaRoundInput {
  if (!isRecord(value)) {
    return { success: false, error: 'Invalid Viva round details.' };
  }

  const input = value;
  const name = readRequiredText(input.name, 120);
  if (!name) {
    return { success: false, error: 'Enter a round name up to 120 characters.' };
  }

  const configuration = validateVivaConfiguration({
    targetPanelSize: input.targetPanelSize,
    minimumPanelSize: input.minimumPanelSize,
    vivaDurationMinutes: input.vivaDurationMinutes,
  });
  if (!configuration.success) {
    return { success: false, error: 'Check the panel sizes and Viva duration.' };
  }

  const projects = parseObjectIdList(input.projectIds, 'team');
  if (!projects.success) return projects;

  const examiners = parseObjectIdList(input.examinerIds, 'active teacher');
  if (!examiners.success) return examiners;

  return {
    success: true,
    input: {
      name,
      ...configuration.configuration,
      projectIds: projects.ids,
      examinerIds: examiners.ids,
    },
  };
}

async function validateSelectedPeopleAndTeams(
  input: VivaRoundInput,
  session: ClientSession
): Promise<string | null> {
  const projects = await Project.find({ _id: { $in: input.projectIds } })
    .select('_id title members supervisorId')
    .session(session)
    .lean<ProjectRecord[]>();
  const examiners = await User.find({
    _id: { $in: input.examinerIds },
    role: 'supervisor',
    isActive: true,
  })
    .select('_id')
    .session(session)
    .lean<UserRecord[]>();

  if (projects.length !== input.projectIds.length) {
    return 'One or more selected teams no longer exist.';
  }
  if (projects.some((project) => (
    typeof project.title !== 'string'
    || !project.title.trim()
    || !mongoose.Types.ObjectId.isValid(String(project.supervisorId || ''))
  ))) {
    return 'Every selected team needs a title and assigned supervisor.';
  }
  if (examiners.length !== input.examinerIds.length) {
    return 'One or more selected teachers are no longer active supervisors.';
  }

  const studentIds = Array.from(
    new Set(projects.flatMap((project) => (project.members || []).map(String)))
  );
  const activeStudents = studentIds.length > 0
    ? await User.find({ _id: { $in: studentIds }, role: 'student', isActive: true })
        .select('_id')
        .session(session)
        .lean<UserRecord[]>()
    : [];
  const activeStudentIds = new Set(activeStudents.map((student) => String(student._id)));

  if (
    projects.some(
      (project) => !(project.members || []).some((memberId) => activeStudentIds.has(String(memberId)))
    )
  ) {
    return 'Every selected team needs at least one active student.';
  }

  return null;
}

function toRoundFields(input: VivaRoundInput) {
  return {
    name: input.name,
    targetPanelSize: input.targetPanelSize,
    minimumPanelSize: input.minimumPanelSize,
    vivaDurationMinutes: input.vivaDurationMinutes,
    projectIds: input.projectIds,
    examinerIds: input.examinerIds,
  };
}

export async function getVivaRoundAdminData(includeCatalogue = true): Promise<VivaRoundAdminData> {
  const rounds = await VivaRound.find()
    .select(
      'name targetPanelSize minimumPanelSize vivaDurationMinutes projectIds examinerIds panelRevision scheduleRooms scheduleWindow heldProjectIds confirmedAt frozenAt createdAt updatedAt'
    )
    .sort({ createdAt: -1 })
    .lean<VivaRoundRecord[]>();
  const projects = await Project.find({
    members: { $exists: true, $ne: [] },
    ...(!includeCatalogue ? { _id: { $in: rounds.flatMap((round) => round.projectIds || []) } } : {}),
  })
    .select('_id title members supervisorId')
    .sort({ title: 1, _id: 1 })
    .lean<ProjectRecord[]>();
  const studentIds = Array.from(
    new Set(projects.flatMap((project) => (project.members || []).map(String)))
  );

  const [students, examiners, panels, schedules] = await Promise.all([
    studentIds.length > 0
      ? User.find({ _id: { $in: studentIds }, role: 'student', isActive: true })
          .select('_id name rollNo program')
          .lean<UserRecord[]>()
      : Promise.resolve([]),
    User.find({
      role: 'supervisor', isActive: true,
      ...(!includeCatalogue ? { _id: { $in: rounds.flatMap((round) => round.examinerIds || []) } } : {}),
    })
      .select('_id name rollNo')
      .sort({ name: 1, _id: 1 })
      .lean<UserRecord[]>(),
    getVivaPanels(),
    getVivaSchedules(),
  ]);

  const studentsById = new Map(
    students.map((student) => [
      String(student._id),
      {
        id: String(student._id),
        name: typeof student.name === 'string' ? student.name : 'Unnamed student',
        rollNo: typeof student.rollNo === 'string' ? student.rollNo : '',
        program: typeof student.program === 'string' ? student.program : '',
      },
    ])
  );

  return {
    rounds: rounds.map(serializeVivaRound),
    teams: projects.flatMap((project) => {
      const members = (project.members || []).flatMap((memberId) => {
        const member = studentsById.get(String(memberId));
        return member ? [member] : [];
      });
      if (members.length === 0) return [];

      const title = typeof project.title === 'string' ? project.title.trim() : '';
      if (!title || !mongoose.Types.ObjectId.isValid(String(project.supervisorId || ''))) return [];

      return [{
        id: String(project._id),
        title,
        program: members.every((member) => member.program === members[0].program)
          ? members[0].program
          : '',
        members,
      }];
    }),
    examiners: examiners.map((examiner) => ({
      id: String(examiner._id),
      name: typeof examiner.name === 'string' ? examiner.name : 'Unnamed supervisor',
      rollNo: typeof examiner.rollNo === 'string' ? examiner.rollNo : '',
    })),
    panels,
    schedules,
  };
}

export async function createVivaRound(
  input: VivaRoundInput,
  actor: VivaRoundActor
): Promise<VivaRoundSaveResult> {
  return withVivaTransaction(async (session) => {
    const selectionError = await validateSelectedPeopleAndTeams(input, session);
    if (selectionError) {
      return { success: false, reason: 'selection-unavailable', error: selectionError };
    }

    const round = new VivaRound(toRoundFields(input));
    await round.save({ session });
    await recordVivaAuditEvent(
      {
        roundId: String(round._id),
        event: 'round-created',
        actorId: actor.id,
        actorRole: 'admin',
        actorName: actor.name,
        actorRollNo: actor.rollNo,
      },
      session
    );

    return { success: true, round: serializeVivaRound(round.toObject()) };
  });
}

export async function updateVivaRound(
  roundId: string,
  input: VivaRoundInput,
  actor: VivaRoundActor
): Promise<VivaRoundSaveResult> {
  return withVivaTransaction(async (session) => {
    const existing = await VivaRound.findById(roundId)
      .select('frozenAt confirmedAt')
      .session(session)
      .lean<{ frozenAt?: Date | null; confirmedAt?: Date | null }>();
    if (!existing) {
      return { success: false, reason: 'not-found', error: 'This Viva round no longer exists.' };
    }
    if (existing.frozenAt || existing.confirmedAt) {
      return { success: false, reason: 'frozen', error: 'This Viva round has started and can no longer be changed.' };
    }

    const selectionError = await validateSelectedPeopleAndTeams(input, session);
    if (selectionError) {
      return { success: false, reason: 'selection-unavailable', error: selectionError };
    }

    const panelError = await validateVivaPanelsForRound(input, roundId, session);
    if (panelError) {
      return { success: false, reason: 'selection-unavailable', error: panelError };
    }

    const updated = await VivaRound.findOneAndUpdate(
      { _id: roundId, frozenAt: null, confirmedAt: null },
      { $set: toRoundFields(input) },
      { returnDocument: 'after', runValidators: true, session }
    ).lean<VivaRoundRecord | null>();
    if (!updated) {
      return { success: false, reason: 'frozen', error: 'This Viva round has started and can no longer be changed.' };
    }

    await recordVivaAuditEvent(
      {
        roundId,
        event: 'round-updated',
        actorId: actor.id,
        actorRole: 'admin',
        actorName: actor.name,
        actorRollNo: actor.rollNo,
      },
      session
    );

    return { success: true, round: serializeVivaRound(updated) };
  });
}

export async function confirmVivaRound(
  roundId: string,
  actor: VivaRoundActor,
  confirmedAt = new Date(),
  draft?: VivaAutomaticScheduleSaveInput
): Promise<VivaRoundConfirmationResult> {
  if (!mongoose.Types.ObjectId.isValid(roundId) || (draft && draft.roundId !== roundId) || !(confirmedAt instanceof Date) || !Number.isFinite(confirmedAt.getTime())) {
    return { success: false, reason: 'invalid', error: 'Invalid Viva round confirmation.' };
  }

  try {
    return await withVivaTransaction(async (session): Promise<VivaRoundConfirmationResult> => {
      const round = await VivaRound.findById(roundId)
        .select('_id name targetPanelSize minimumPanelSize vivaDurationMinutes projectIds confirmedAt scheduleRevision scheduleRooms')
        .session(session)
        .lean<VivaRoundRecord | null>();
      if (!round) return { success: false, reason: 'not-found', error: 'This Viva round no longer exists.' };
      if (round.confirmedAt) return { success: false, reason: 'confirmed', error: 'This Viva round is already confirmed.' };

      const schedules = draft ? await saveAutomaticVivaSchedule(draft, actor, session, round) : [];
      const projectIds = asStringList(round.projectIds);
      const scheduledSessions = await VivaSession.find({
        roundId,
        projectId: { $in: projectIds },
        cancelledAt: null,
        scheduledAt: { $type: 'date' },
      })
        .select('_id projectId panelId')
        .session(session)
        .lean<ScheduledSessionRecord[]>();
      if (scheduledSessions.length === 0) {
        throw new VivaAutomaticScheduleAbort('invalid', 'Schedule at least one Viva session before confirming.');
      }
      const scheduledProjectIds = new Set(scheduledSessions.map((vivaSession) => String(vivaSession.projectId)));
      const heldProjectIds = projectIds.filter((projectId) => !scheduledProjectIds.has(projectId));
      const scheduleRevision = typeof round.scheduleRevision === 'number' && Number.isSafeInteger(round.scheduleRevision)
        ? round.scheduleRevision
        : 0;
      const revisionFilter = scheduleRevision === 0
        ? { $or: [{ scheduleRevision: 0 }, { scheduleRevision: { $exists: false } }] }
        : { scheduleRevision };
      if (!await snapshotConfirmedSessions(round, scheduledSessions, session)) {
        throw new VivaAutomaticScheduleAbort(
          'invalid',
          'One or more scheduled Viva teams or panels are incomplete. Fix them before confirming.'
        );
      }
      const confirmedRound = await VivaRound.findOneAndUpdate(
        { _id: roundId, confirmedAt: null, ...revisionFilter },
        { $set: { confirmedAt, heldProjectIds }, $inc: { scheduleRevision: 1 } },
        { returnDocument: 'after', runValidators: true, session }
      ).lean<VivaRoundRecord | null>();
      if (!confirmedRound) {
        throw new VivaAutomaticScheduleAbort(
          'concurrent-change',
          'Another administrator changed this schedule. Reload before confirming.'
        );
      }

      await recordVivaAuditEvent(
        {
          roundId,
          event: 'round-confirmed',
          actorId: actor.id,
          actorRole: 'admin',
          actorName: actor.name,
          actorRollNo: actor.rollNo,
          occurredAt: confirmedAt,
        },
        session
      );
      return { success: true, round: serializeVivaRound(confirmedRound), schedules };
    });
  } catch (error) {
    if (error instanceof VivaAutomaticScheduleAbort) {
      return { success: false, reason: error.reason, error: error.message };
    }
    throw error;
  }
}

export async function appendVivaSession(
  input: VivaScheduleInput,
  actor: VivaRoundActor,
  move?: { id: string; version: number }
): Promise<
  | { success: true; round: VivaRoundDto; schedule: VivaScheduleDto; schedules?: VivaScheduleDto[] }
  | { success: false; reason: 'invalid' | 'not-found' | 'concurrent-change' | 'not-reschedulable'; error: string }
> {
  try {
    return await withVivaTransaction(async (session) => {
      const round = await VivaRound.findById(input.roundId).session(session).lean<VivaRoundRecord | null>();
      if (!round) return { success: false, reason: 'not-found', error: 'This Viva round no longer exists.' };
      const window = round.scheduleWindow;
      if (!window || !asDateString(window.startsAt) || !asDateString(window.endsAt)) {
        return { success: false, reason: 'invalid', error: 'The original availability window was not saved for this round.' };
      }

      const panelSessions = await VivaSession.find({
        roundId: input.roundId, panelId: input.panelId, cancelledAt: null,
        scheduledAt: { $type: 'date' }, vivaEndsAt: { $type: 'date' },
      }).select('scheduledAt vivaEndsAt').session(session).lean<Array<{ scheduledAt: Date; vivaEndsAt: Date }>>();
      const duration = Number(round.vivaDurationMinutes);
      const startsAt = getVivaAppendStart(window.startsAt, duration, panelSessions, Date.now());
      if (startsAt + duration * 60_000 > window.endsAt.getTime()) {
        return { success: false, reason: 'invalid', error: 'The next session would run past the original end time.' };
      }
      if (input.scheduledAt.getTime() !== startsAt) {
        return { success: false, reason: 'concurrent-change', error: 'The next slot changed. Refresh the schedule and choose the panel again.' };
      }

      const result = move ? await moveVivaSession(move.id, move.version, input, actor, session) : await saveVivaSession(input, actor, session, {
        ...round, projectIds: [...asStringList(round.projectIds), input.projectId],
      });
      if (!result.success) return result;
      if (round.confirmedAt && !await snapshotConfirmedSessions(round, [{
        _id: result.schedule.id, panelId: input.panelId, projectId: input.projectId,
      }], session, Boolean(move))) {
        throw new VivaAutomaticScheduleAbort('invalid', 'The selected team or panel has incomplete Viva details.');
      }
      if (move) return { ...result, round: serializeVivaRound(round) };
      const updatedRound = await VivaRound.findByIdAndUpdate(input.roundId, {
        $addToSet: { projectIds: input.projectId },
        $pull: { heldProjectIds: input.projectId },
      }, { returnDocument: 'after', session }).lean<VivaRoundRecord | null>();
      if (!updatedRound) throw new Error('The Viva round disappeared while adding its session.');
      const schedules = await closeVivaGaps(updatedRound, [result.schedule], actor, session);
      return { ...result, schedule: schedules[0], schedules, round: serializeVivaRound(updatedRound) };
    });
  } catch (error) {
    if (error instanceof VivaAutomaticScheduleAbort) {
      return { success: false, reason: error.reason, error: error.message };
    }
    throw error;
  }
}

export async function deleteVivaRound(roundId: string): Promise<VivaRoundDeleteResult> {
  if (!mongoose.Types.ObjectId.isValid(roundId)) {
    return { success: false, reason: 'invalid', error: 'Invalid Viva round.' };
  }

  return withVivaTransaction(async (session) => {
    const existing = await VivaRound.findById(roundId)
      .select('frozenAt')
      .session(session)
      .lean<{ frozenAt?: Date | null }>();
    if (!existing) {
      return { success: false, reason: 'not-found', error: 'This Viva round no longer exists.' };
    }
    const hasStartedSession = await VivaSession.exists({
      roundId,
      startedAt: { $type: 'date' },
    }).session(session);
    if (existing.frozenAt || hasStartedSession) {
      return {
        success: false,
        reason: 'frozen',
        error: 'This Viva round has started and can no longer be changed.',
      };
    }

    const deletedRound = await VivaRound.findOneAndDelete({ _id: roundId, frozenAt: null }, { session });
    if (!deletedRound) {
      return {
        success: false,
        reason: 'frozen',
        error: 'This Viva round has started and can no longer be changed.',
      };
    }

    const vivaSessions = await VivaSession.find({ roundId })
      .select('_id projectSnapshot.pdfUrl projectSnapshot.pdfSize')
      .session(session)
      .lean<Array<{
        _id: unknown;
        projectSnapshot?: { pdfUrl?: unknown; pdfSize?: unknown };
      }>>();
    const snapshotFiles = vivaSessions.map(({ projectSnapshot }) => ({
      key: projectSnapshot?.pdfUrl,
      bytes: projectSnapshot?.pdfSize,
    }));
    const invalidSnapshotFile = snapshotFiles.some(({ key }) => (
      key !== null
      && key !== undefined
      && String(key).trim() !== ''
      && (typeof key !== 'string' || !normalizeStorageKey(key))
    ));
    if (invalidSnapshotFile) {
      throw new StorageProtocolError(
        'The Viva round has an invalid snapshot file reference. Run the storage integrity audit before deleting it.',
        409
      );
    }

    const storageTargets = collectStorageDeletionTargets(snapshotFiles);
    if (storageTargets.length > 0) {
      await assertStorageLedgerReady(session);
      const sharedKeys = await findSharedStorageKeys({
        keys: storageTargets.map(({ key }) => key),
        excludedVivaSessionIds: vivaSessions.map(({ _id }) => _id),
        session,
      });
      for (const storageTarget of storageTargets) {
        if (!sharedKeys.has(storageTarget.key)) {
          await enqueueStorageDeletion({ ...storageTarget, reason: 'viva-round-deleted' }, session);
        }
      }
    }

    await VivaSession.deleteMany({ roundId }, { session });
    await VivaPanel.deleteMany({ roundId }, { session });
    await VivaAuditEvent.deleteMany({ roundId }, { session });

    return { success: true };
  });
}
