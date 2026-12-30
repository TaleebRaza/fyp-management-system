import mongoose, { type ClientSession } from 'mongoose';

import { PROGRAM_MAP } from '../config/appSettings';
import Project from '../models/Project';
import User from '../models/User';
import VivaAuditEvent from '../models/VivaAuditEvent';
import VivaPanel from '../models/VivaPanel';
import VivaParticipantLock from '../models/VivaParticipantLock';
import VivaRound from '../models/VivaRound';
import VivaSession from '../models/VivaSession';
import { calculateVivaPhase, isVivaPanelAdmin, type VivaPhase } from './viva';
import { recordVivaAuditEvent, withVivaTransaction } from './vivaPersistence';

export type VivaScheduleDto = {
  id: string;
  roundId: string;
  panelId: string;
  projectId: string;
  scheduledAt: string;
  vivaEndsAt: string;
  locationLabel: string;
  version: number;
  phase: VivaPhase;
  cancellationReason: string;
};

export type VivaStudentSessionDto = VivaScheduleDto & {
  roundName: string;
  panel: {
    id: string;
    admin: { id: string; name: string; rollNo: string };
    members: Array<{ id: string; name: string; rollNo: string }>;
  };
};

export type VivaScheduleInput = {
  roundId: string;
  panelId: string;
  projectId: string;
  scheduledAt: Date;
  locationLabel: string;
};

export type VivaScheduleActor = {
  id: string;
  name: string;
  rollNo: string;
};

export type VivaSessionCancellationInput = {
  sessionId: string;
  version: number;
  cancellationReason: string;
};

export type VivaPanelSwapInput = {
  first: { sessionId: string; version: number };
  second: { sessionId: string; version: number };
};

export type VivaPanelSwapResult =
  | { success: true; schedules: VivaScheduleDto[] }
  | {
      success: false;
      reason: 'invalid' | 'not-found' | 'not-swappable' | 'concurrent-change';
      error: string;
    };

export type VivaScheduleAvailabilityInput = {
  startsAt: Date;
  endsAt: Date;
  locationLabel: string;
  panelCount?: number;
  panelIds?: string[];
  programs?: string[];
};

export type VivaAutomaticScheduleInput = {
  roundId: string;
  availability: VivaScheduleAvailabilityInput[];
  replaceSaved?: boolean;
};

export type VivaAutomaticScheduleDraft = {
  projectId: string;
  panelId: string;
  scheduledAt: string;
  vivaEndsAt: string;
  locationLabel: string;
};

export type VivaAutomaticSchedulePreview = {
  scheduleWindow: { startsAt: string; endsAt: string };
  panelRooms: Array<{ panelId: string; locationLabel: string }>;
  scheduled: VivaAutomaticScheduleDraft[];
  unplaced: Array<{ projectId: string; reason: string }>;
  replaceRevision?: number;
};

export type VivaAutomaticScheduleSaveInput = {
  roundId: string;
  panelRooms: Array<{ panelId: string; locationLabel: string }>;
  schedules: VivaScheduleInput[];
  scheduleRooms?: string[];
  scheduleWindow?: Pick<VivaScheduleAvailabilityInput, 'startsAt' | 'endsAt'>;
  replaceRevision?: number;
};

export type VivaScheduleSaveResult =
  | { success: true; schedule: VivaScheduleDto; schedules?: VivaScheduleDto[] }
  | {
      success: false;
      reason: 'invalid' | 'not-found' | 'not-reschedulable' | 'concurrent-change';
      error: string;
    };

export type VivaSessionCancellationResult =
  | { success: true; schedule: VivaScheduleDto; schedules?: VivaScheduleDto[] }
  | {
      success: false;
      reason: 'invalid' | 'not-found' | 'not-cancellable' | 'concurrent-change';
      error: string;
    };

export type VivaAutomaticSchedulePreviewResult =
  | { success: true; draft: VivaAutomaticSchedulePreview }
  | { success: false; reason: 'invalid' | 'not-found'; error: string };

export type VivaAutomaticScheduleSaveResult =
  | { success: true; schedules: VivaScheduleDto[] }
  | {
      success: false;
      reason: 'invalid' | 'not-found' | 'concurrent-change';
      error: string;
    };

type VivaRoundRecord = {
  _id: unknown;
  projectIds?: unknown;
  targetPanelSize?: unknown;
  minimumPanelSize?: unknown;
  vivaDurationMinutes?: unknown;
  scheduleRevision?: unknown;
  scheduleWindow?: VivaAutomaticScheduleSaveInput['scheduleWindow'];
  confirmedAt?: Date | null;
};

type VivaPanelRecord = {
  _id: unknown;
  roundId?: unknown;
  examinerIds?: unknown;
  panelAdminId?: unknown;
  locationLabel?: unknown;
};

type ProjectRecord = {
  _id: unknown;
  title?: unknown;
  supervisorId?: unknown;
  members?: unknown;
};

type UserRecord = { _id: unknown; role?: unknown; name?: unknown; rollNo?: unknown; program?: unknown };

type VivaSessionRecord = {
  _id: unknown;
  roundId?: unknown;
  panelId?: unknown;
  projectId?: unknown;
  scheduledAt?: Date | null;
  vivaEndsAt?: Date | null;
  startedAt?: Date | null;
  completedAt?: Date | null;
  cancelledAt?: Date | null;
  cancellationReason?: unknown;
  locationLabel?: unknown;
  version?: unknown;
  roundSnapshot?: { name?: unknown };
  projectSnapshot?: { members?: unknown };
  panelSnapshot?: {
    panelId?: unknown;
    panelAdmin?: unknown;
    examiners?: unknown;
  };
};

type ScheduleContext = {
  round: VivaRoundRecord;
  panel: VivaPanelRecord;
  project: ProjectRecord;
  panelExaminerIds: string[];
  projectMemberIds: string[];
  vivaEndsAt: Date;
};

type ScheduleReservation = {
  scheduledAt: Date;
  vivaEndsAt: Date;
  panelExaminerIds: string[];
  projectMemberIds: string[];
};

type AutomaticSchedulePanel = {
  id: string;
  examinerIds: string[];
};

type AutomaticScheduleProject = {
  id: string;
  memberIds: string[];
  program: string;
};

type AutomaticScheduleSlot = {
  id: number;
  scheduledAt: Date;
  vivaEndsAt: Date;
};

type AutomaticScheduleOption = {
  panel: AutomaticSchedulePanel;
  slot: AutomaticScheduleSlot;
};

type AutomaticScheduleOccupancy = {
  blockedSlotsByTeacher: Map<string, Uint32Array>;
  blockedSlotsByStudent: Map<string, Uint32Array>;
  overlappingSlotIds: number[][];
  orderedSlotIds: number[];
  validSlotBits: Uint32Array;
};

const MAX_AUTOMATIC_SCHEDULE_AVAILABILITY_WINDOWS = 32;
const MAX_AUTOMATIC_SCHEDULE_SLOTS = 1_000;
const MAX_AUTOMATIC_SCHEDULE_ENTRIES = 1_000;
const MISSING_PROJECT_CANCELLATION = 'Automatically cancelled because the project no longer exists.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asObjectId(value: unknown): string | null {
  return typeof value === 'string' && mongoose.Types.ObjectId.isValid(value) ? value : null;
}

function asVersion(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function asLocationLabel(value: unknown): string | null {
  if (value === undefined) return '';
  if (typeof value !== 'string') return null;

  const label = value.trim();
  return label.length <= 160 ? label : null;
}

function roomKey(value: string): string {
  return value.trim().toLocaleLowerCase();
}

function asCancellationReason(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const reason = value.trim();
  return reason.length > 0 && reason.length <= 1_000 ? reason : null;
}

function asScheduledAt(value: unknown): Date | null {
  if (
    typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  ) {
    return null;
  }

  const scheduledAt = new Date(value);
  return Number.isFinite(scheduledAt.getTime()) ? scheduledAt : null;
}

function asIdList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function hasOverlap(first: readonly string[], second: readonly string[]): boolean {
  const firstIds = new Set(first);
  return second.some((id) => firstIds.has(id));
}

function toIsoString(value: unknown): string | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
}

function toScheduleDto(session: VivaSessionRecord): VivaScheduleDto | null {
  const scheduledAt = toIsoString(session.scheduledAt);
  const vivaEndsAt = toIsoString(session.vivaEndsAt);
  const version = asVersion(session.version);
  if (!scheduledAt || !vivaEndsAt || version === null) return null;

  return {
    id: String(session._id),
    roundId: String(session.roundId),
    panelId: String(session.panelId),
    projectId: String(session.projectId),
    scheduledAt,
    vivaEndsAt,
    locationLabel: typeof session.locationLabel === 'string' ? session.locationLabel : '',
    version,
    phase: calculateVivaPhase({
      startedAt: session.startedAt instanceof Date ? session.startedAt : null,
      completedAt: session.completedAt instanceof Date ? session.completedAt : null,
      cancelledAt: session.cancelledAt instanceof Date ? session.cancelledAt : null,
    }),
    cancellationReason: typeof session.cancellationReason === 'string' ? session.cancellationReason : '',
  };
}

function snapshotPerson(value: unknown): { id: string; name: string; rollNo: string } | null {
  if (!isRecord(value)) return null;

  const id = typeof value.userId === 'string' ? value.userId : '';
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const rollNo = typeof value.rollNo === 'string' ? value.rollNo.trim() : '';
  return id && name && rollNo ? { id, name, rollNo } : null;
}

function toSnapshotStudentSession(session: VivaSessionRecord): VivaStudentSessionDto | null {
  const schedule = toScheduleDto(session);
  const roundName = typeof session.roundSnapshot?.name === 'string'
    ? session.roundSnapshot.name.trim()
    : '';
  const panelId = typeof session.panelSnapshot?.panelId === 'string'
    ? session.panelSnapshot.panelId
    : '';
  const admin = snapshotPerson(session.panelSnapshot?.panelAdmin);
  const members = Array.isArray(session.panelSnapshot?.examiners)
    ? session.panelSnapshot.examiners.map(snapshotPerson)
    : [];
  if (!schedule || !roundName || !panelId || !admin || members.some((member) => !member)) return null;

  return {
    ...schedule,
    roundName,
    panel: {
      id: panelId,
      admin,
      members: members.filter((member): member is NonNullable<typeof member> => Boolean(member)),
    },
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return isRecord(error) && error.code === 11_000;
}

function isTerminal(session: VivaSessionRecord): boolean {
  return Boolean(session.startedAt || session.completedAt || session.cancelledAt);
}

export function parseVivaScheduleInput(value: unknown):
  | { success: true; input: VivaScheduleInput }
  | { success: false; error: string } {
  if (!isRecord(value)) return { success: false, error: 'Invalid Viva schedule details.' };

  const roundId = asObjectId(value.roundId);
  const panelId = asObjectId(value.panelId);
  const projectId = asObjectId(value.projectId);
  const scheduledAt = asScheduledAt(value.scheduledAt);
  const locationLabel = asLocationLabel(value.locationLabel);
  if (!roundId || !panelId || !projectId || !scheduledAt || !locationLabel) {
    return { success: false, error: 'Choose a valid team, panel, date, time, and location.' };
  }

  return { success: true, input: { roundId, panelId, projectId, scheduledAt, locationLabel } };
}

export function parseVivaAutomaticScheduleInput(value: unknown):
  | { success: true; input: VivaAutomaticScheduleInput }
  | { success: false; error: string } {
  if (!isRecord(value) || !Array.isArray(value.availability)) {
    return { success: false, error: 'Provide at least one Viva availability window.' };
  }

  const roundId = asObjectId(value.roundId);
  if (!roundId) return { success: false, error: 'Choose a valid Viva round.' };
  if (value.availability.length === 0 || value.availability.length > MAX_AUTOMATIC_SCHEDULE_AVAILABILITY_WINDOWS) {
    return { success: false, error: 'Provide between 1 and 32 Viva availability windows.' };
  }

  const assignedPanelIds = new Set<string>();
  const availability: VivaScheduleAvailabilityInput[] = [];
  for (const window of value.availability) {
    if (!isRecord(window)) return { success: false, error: 'Invalid Viva room details.' };
    const startsAt = asScheduledAt(window.startsAt);
    const endsAt = asScheduledAt(window.endsAt);
    const locationLabel = asLocationLabel(window.locationLabel);
    if (!startsAt || !endsAt || startsAt >= endsAt || !locationLabel) {
      return { success: false, error: 'Each Viva availability window needs valid start and end times.' };
    }
    const { panelCount, panelIds = [], programs = [] } = window;
    if (
      (panelCount !== undefined && (typeof panelCount !== 'number' || !Number.isSafeInteger(panelCount) || panelCount < 0))
      || !Array.isArray(panelIds)
      || panelIds.length > MAX_AUTOMATIC_SCHEDULE_ENTRIES
      || (panelCount !== undefined && panelIds.length > panelCount)
      || !Array.isArray(programs)
      || programs.length > Object.keys(PROGRAM_MAP).length
      || !programs.every((program) => typeof program === 'string' && Object.hasOwn(PROGRAM_MAP, program))
    ) {
      return { success: false, error: 'Each Viva room needs a valid panel count and program selection.' };
    }
    const selectedPanelIds: string[] = [];
    for (const id of panelIds) {
      const panelId = asObjectId(id)?.toLowerCase();
      if (!panelId || assignedPanelIds.has(panelId)) {
        return { success: false, error: 'Each selected Viva panel must be valid and assigned to only one room.' };
      }
      assignedPanelIds.add(panelId);
      selectedPanelIds.push(panelId);
    }
    availability.push({
      startsAt,
      endsAt,
      locationLabel,
      panelCount,
      panelIds: selectedPanelIds,
      programs: [...new Set<string>(programs)],
    });
  }

  if (new Set(availability.map((window) => roomKey(window.locationLabel))).size !== availability.length) {
    return { success: false, error: 'Each Viva room must be listed once.' };
  }
  const firstWindow = availability[0];
  if (!availability.every((window) => (
    window.startsAt.getTime() === firstWindow.startsAt.getTime()
    && window.endsAt.getTime() === firstWindow.endsAt.getTime()
  ))) {
    return { success: false, error: 'All Viva rooms must use the same availability window.' };
  }

  return { success: true, input: { roundId, availability, ...(value.replaceSaved === true ? { replaceSaved: true } : {}) } };
}

export function parseVivaAutomaticScheduleSaveInput(value: unknown):
  | { success: true; input: VivaAutomaticScheduleSaveInput }
  | { success: false; error: string } {
  if (!isRecord(value) || !Array.isArray(value.schedules) || !Array.isArray(value.panelRooms)) {
    return { success: false, error: 'Provide an automatic Viva schedule draft to save.' };
  }

  const roundId = asObjectId(value.roundId);
  if (!roundId) return { success: false, error: 'Choose a valid Viva round.' };
  const replaceRevision = asVersion(value.replaceRevision);
  if (value.replaceRevision !== undefined && (replaceRevision === null || value.schedules.length === 0)) {
    return { success: false, error: 'Generate a replacement draft with at least one session before saving.' };
  }
  if (value.schedules.length > MAX_AUTOMATIC_SCHEDULE_ENTRIES) {
    return { success: false, error: 'Provide at most 1,000 Viva schedule entries.' };
  }

  const schedules = value.schedules.flatMap((candidate) => {
    if (!isRecord(candidate)) return [];

    const parsed = parseVivaScheduleInput({ ...candidate, roundId });
    return parsed.success ? [parsed.input] : [];
  });
  if (schedules.length !== value.schedules.length) {
    return { success: false, error: 'Every automatic Viva schedule entry must be valid.' };
  }
  if (new Set(schedules.map((schedule) => schedule.projectId)).size !== schedules.length) {
    return { success: false, error: 'A team can appear only once in an automatic Viva schedule draft.' };
  }
  const panelRooms = value.panelRooms.flatMap((candidate) => {
    if (!isRecord(candidate)) return [];

    const panelId = asObjectId(candidate.panelId);
    const locationLabel = asLocationLabel(candidate.locationLabel);
    return panelId && locationLabel ? [{ panelId, locationLabel }] : [];
  });
  if (
    panelRooms.length === 0
    || panelRooms.length !== value.panelRooms.length
    || new Set(panelRooms.map(({ panelId }) => panelId)).size !== panelRooms.length
    || !schedules.every((schedule) => panelRooms.some(({ panelId }) => panelId === schedule.panelId))
  ) {
    return { success: false, error: 'Every scheduled panel needs one valid room assignment.' };
  }

  let scheduleRooms: string[] | undefined;
  if (value.scheduleRooms !== undefined) {
    if (!Array.isArray(value.scheduleRooms) || value.scheduleRooms.length === 0 || value.scheduleRooms.length > MAX_AUTOMATIC_SCHEDULE_AVAILABILITY_WINDOWS) {
      return { success: false, error: 'Provide between 1 and 32 schedule rooms.' };
    }
    scheduleRooms = value.scheduleRooms.flatMap((room) => {
      const label = asLocationLabel(room);
      return label ? [label] : [];
    });
    const keys = new Set(scheduleRooms.map(roomKey));
    if (keys.size !== value.scheduleRooms.length || panelRooms.some(({ locationLabel }) => !keys.has(roomKey(locationLabel)))) {
      return { success: false, error: 'Provide unique schedule rooms including every assigned room.' };
    }
  }

  let scheduleWindow: VivaAutomaticScheduleSaveInput['scheduleWindow'];
  if (value.scheduleWindow !== undefined) {
    const startsAt = isRecord(value.scheduleWindow) ? asScheduledAt(value.scheduleWindow.startsAt) : null;
    const endsAt = isRecord(value.scheduleWindow) ? asScheduledAt(value.scheduleWindow.endsAt) : null;
    if (!startsAt || !endsAt || startsAt >= endsAt || schedules.length === 0) {
      return { success: false, error: 'Provide a valid availability window for the Viva schedule.' };
    }
    scheduleWindow = { startsAt, endsAt };
  }

  return { success: true, input: { roundId, panelRooms, schedules, ...(scheduleRooms ? { scheduleRooms } : {}), ...(scheduleWindow ? { scheduleWindow } : {}), ...(replaceRevision === null ? {} : { replaceRevision }) } };
}

export function parseVivaScheduleUpdateInput(value: unknown):
  | { success: true; sessionId: string; version: number; input: VivaScheduleInput }
  | { success: false; error: string } {
  const parsed = parseVivaScheduleInput(value);
  if (!parsed.success) return parsed;
  if (!isRecord(value)) return { success: false, error: 'Invalid Viva rescheduling details.' };

  const sessionId = asObjectId(value.sessionId);
  const version = asVersion(value.version);
  if (!sessionId || version === null) {
    return { success: false, error: 'Invalid Viva rescheduling details.' };
  }

  return { success: true, sessionId, version, input: parsed.input };
}

export function parseVivaSessionCancellationInput(value: unknown):
  | { success: true; input: VivaSessionCancellationInput }
  | { success: false; error: string } {
  if (!isRecord(value)) return { success: false, error: 'Invalid Viva cancellation request.' };

  const sessionId = asObjectId(value.sessionId);
  const version = asVersion(value.version);
  const cancellationReason = asCancellationReason(value.cancellationReason);
  if (!sessionId || version === null || !cancellationReason) {
    return { success: false, error: 'Provide a cancellation reason before cancelling this Viva session.' };
  }

  return { success: true, input: { sessionId, version, cancellationReason } };
}

export function parseVivaPanelSwapInput(value: unknown):
  | { success: true; input: VivaPanelSwapInput }
  | { success: false; error: string } {
  if (!isRecord(value) || !isRecord(value.first) || !isRecord(value.second)) {
    return { success: false, error: 'Choose two valid Viva sessions to swap.' };
  }

  const firstSessionId = asObjectId(value.first.sessionId);
  const secondSessionId = asObjectId(value.second.sessionId);
  const firstVersion = asVersion(value.first.version);
  const secondVersion = asVersion(value.second.version);
  if (
    !firstSessionId
    || !secondSessionId
    || firstSessionId === secondSessionId
    || firstVersion === null
    || secondVersion === null
  ) {
    return { success: false, error: 'Choose two different valid Viva sessions to swap.' };
  }

  return {
    success: true,
    input: {
      first: { sessionId: firstSessionId, version: firstVersion },
      second: { sessionId: secondSessionId, version: secondVersion },
    },
  };
}

function buildScheduleContext(
  input: VivaScheduleInput,
  round: VivaRoundRecord,
  panel: VivaPanelRecord,
  project: ProjectRecord
): { success: true; context: ScheduleContext } | { success: false; error: string } {
  if (!asIdList(round.projectIds).includes(input.projectId)) {
    return { success: false, error: 'This team is not selected for the Viva round.' };
  }
  if (String(panel.roundId) !== input.roundId) {
    return { success: false, error: 'The selected panel belongs to a different Viva round.' };
  }

  const targetPanelSize = Number(round.targetPanelSize);
  const minimumPanelSize = Number(round.minimumPanelSize);
  const vivaDurationMinutes = Number(round.vivaDurationMinutes);
  const panelExaminerIds = asIdList(panel.examinerIds);
  const panelLocation = asLocationLabel(panel.locationLabel);
  if (
    !Number.isSafeInteger(targetPanelSize)
    || !Number.isSafeInteger(minimumPanelSize)
    || !Number.isFinite(vivaDurationMinutes)
    || vivaDurationMinutes <= 0
    || panelExaminerIds.length < minimumPanelSize
    || panelExaminerIds.length > targetPanelSize
    || !isVivaPanelAdmin(panelExaminerIds, String(panel.panelAdminId || ''))
    || !panelLocation
    || roomKey(input.locationLabel) !== roomKey(panelLocation)
  ) {
    return { success: false, error: 'The selected panel cannot conduct this Viva session in the requested room.' };
  }

  return {
    success: true,
    context: {
      round,
      panel,
      project,
      panelExaminerIds,
      projectMemberIds: asIdList(project.members),
      vivaEndsAt: new Date(input.scheduledAt.getTime() + vivaDurationMinutes * 60_000),
    },
  };
}

function validateScheduleParticipants(
  context: ScheduleContext,
  activeParticipantsById: ReadonlyMap<string, unknown>
): string | null {
  if (!context.panelExaminerIds.every((examinerId) => activeParticipantsById.get(examinerId) === 'supervisor')) {
    return 'One or more selected panel teachers are no longer active.';
  }
  if (!context.projectMemberIds.some((memberId) => activeParticipantsById.get(memberId) === 'student')) {
    return 'The selected team has no active students.';
  }
  return null;
}

async function readScheduleContext(
  input: VivaScheduleInput,
  session: ClientSession,
  selectedRound?: VivaRoundRecord
): Promise<{ success: true; context: ScheduleContext } | { success: false; error: string }> {
  const round = selectedRound ?? await VivaRound.findById(input.roundId)
    .select('_id projectIds targetPanelSize minimumPanelSize vivaDurationMinutes scheduleRevision scheduleWindow')
    .session(session)
    .lean<VivaRoundRecord | null>();
  const panel = await VivaPanel.findById(input.panelId)
    .select('_id roundId examinerIds panelAdminId locationLabel')
    .session(session)
    .lean<VivaPanelRecord | null>();
  const project = await Project.findById(input.projectId)
    .select('_id title supervisorId members')
    .session(session)
    .lean<ProjectRecord | null>();

  if (!round || !panel || !project) {
    return { success: false, error: 'The selected Viva round, team, or panel no longer exists.' };
  }
  if (selectedRound && (
    typeof project.title !== 'string' || !project.title.trim() || !asObjectId(String(project.supervisorId || ''))
  )) {
    return { success: false, error: 'The selected team needs a title and assigned supervisor.' };
  }
  const context = buildScheduleContext(input, round, panel, project);
  if (!context.success) return context;

  const participantIds = [...new Set([
    ...context.context.panelExaminerIds,
    ...context.context.projectMemberIds,
  ])];
  const activeParticipants = participantIds.length > 0
    ? await User.find({ _id: { $in: participantIds }, isActive: true })
        .select('_id role')
        .session(session)
        .lean<UserRecord[]>()
    : [];
  const activeParticipantsById = new Map(
    activeParticipants.map((participant) => [String(participant._id), participant.role])
  );
  const participantError = validateScheduleParticipants(context.context, activeParticipantsById);
  return participantError ? { success: false, error: participantError } : context;
}

function reservationFromScheduleContext(input: VivaScheduleInput, context: ScheduleContext): ScheduleReservation {
  return {
    scheduledAt: input.scheduledAt,
    vivaEndsAt: context.vivaEndsAt,
    panelExaminerIds: context.panelExaminerIds,
    projectMemberIds: context.projectMemberIds,
  };
}

function findReservationConflict(
  candidate: ScheduleReservation,
  reservations: readonly ScheduleReservation[]
): string | null {
  for (const reservation of reservations) {
    if (reservation.scheduledAt >= candidate.vivaEndsAt || reservation.vivaEndsAt <= candidate.scheduledAt) {
      continue;
    }
    if (hasOverlap(candidate.panelExaminerIds, reservation.panelExaminerIds)) {
      return 'A selected panel teacher is already booked during this time.';
    }
    if (hasOverlap(candidate.projectMemberIds, reservation.projectMemberIds)) {
      return 'A selected team member is already booked during this time.';
    }
  }

  return null;
}

function reservationsForSchedule(
  input: VivaScheduleInput,
  context: ScheduleContext,
  candidates: readonly VivaSessionRecord[],
  panelsById: ReadonlyMap<string, VivaPanelRecord>,
  projectsById: ReadonlyMap<string, ProjectRecord>,
  incompleteResourcesError: string
): { success: true; reservations: ScheduleReservation[] } | { success: false; error: string } {
  const reservations: ScheduleReservation[] = [];

  for (const candidate of candidates) {
    const scheduledAt = candidate.startedAt ?? candidate.scheduledAt;
    const vivaEndsAt = candidate.vivaEndsAt;
    if (!(scheduledAt instanceof Date) || !(vivaEndsAt instanceof Date)) {
      return { success: false, error: incompleteResourcesError };
    }
    if (scheduledAt >= context.vivaEndsAt || vivaEndsAt <= input.scheduledAt) continue;

    const panel = panelsById.get(String(candidate.panelId));
    const project = projectsById.get(String(candidate.projectId));
    if (!panel || !project) return { success: false, error: incompleteResourcesError };

    reservations.push({
      scheduledAt,
      vivaEndsAt,
      panelExaminerIds: asIdList(panel.examinerIds),
      projectMemberIds: asIdList(project.members),
    });
  }

  return { success: true, reservations };
}

async function findScheduleConflict(
  input: VivaScheduleInput,
  context: ScheduleContext,
  session: ClientSession,
  excludedSessionId?: string | readonly string[]
): Promise<string | null> {
  const excludedSessionIds = typeof excludedSessionId === 'string'
    ? [excludedSessionId]
    : excludedSessionId;
  const candidates = await VivaSession.find({
    ...(excludedSessionIds?.length ? { _id: { $nin: excludedSessionIds } } : {}),
    cancelledAt: null,
    completedAt: null,
    $or: [
      { startedAt: null, scheduledAt: { $lt: context.vivaEndsAt } },
      { startedAt: { $type: 'date', $lt: context.vivaEndsAt } },
    ],
    vivaEndsAt: { $gt: input.scheduledAt },
  })
    .select('_id panelId projectId scheduledAt startedAt vivaEndsAt')
    .session(session)
    .lean<VivaSessionRecord[]>();
  if (candidates.length === 0) return null;

  const panels = await VivaPanel.find({ _id: { $in: candidates.map((candidate) => candidate.panelId) } })
    .select('_id examinerIds')
    .session(session)
    .lean<VivaPanelRecord[]>();
  const projects = await Project.find({ _id: { $in: candidates.map((candidate) => candidate.projectId) } })
    .select('_id members')
    .session(session)
    .lean<ProjectRecord[]>();
  const reservations = reservationsForSchedule(
    input,
    context,
    candidates,
    new Map(panels.map((panel) => [String(panel._id), panel])),
    new Map(projects.map((project) => [String(project._id), project])),
    'An existing Viva schedule has incomplete resources. Resolve it before scheduling another session.'
  );
  if (!reservations.success) return reservations.error;

  return findReservationConflict(reservationFromScheduleContext(input, context), reservations.reservations);
}

async function hasExistingAttempt(
  input: VivaScheduleInput,
  session: ClientSession,
  excludedSessionId?: string | readonly string[]
): Promise<boolean> {
  const excludedSessionIds = typeof excludedSessionId === 'string'
    ? [excludedSessionId]
    : excludedSessionId;
  return Boolean(await VivaSession.exists({
    roundId: input.roundId,
    projectId: input.projectId,
    cancelledAt: null,
    ...(excludedSessionIds?.length ? { _id: { $nin: excludedSessionIds } } : {}),
  }).session(session));
}

async function validateSchedule(
  input: VivaScheduleInput,
  session: ClientSession,
  excludedSessionId?: string | readonly string[],
  round?: VivaRoundRecord
): Promise<{ success: true; context: ScheduleContext } | { success: false; error: string }> {
  const existingAttempt = await hasExistingAttempt(input, session, excludedSessionId);
  const context = await readScheduleContext(input, session, round);
  if (existingAttempt) {
    return { success: false, error: 'This team already has a Viva attempt in the selected round.' };
  }
  if (!context.success) return context;

  const conflictError = await findScheduleConflict(input, context.context, session, excludedSessionId);
  return conflictError ? { success: false, error: conflictError } : context;
}

class VivaPanelSwapAbort extends Error {
  constructor(readonly result: Extract<VivaPanelSwapResult, { success: false }>) {
    super(result.error);
  }
}

export async function swapVivaSessionPanels(
  input: VivaPanelSwapInput,
  actor: VivaScheduleActor
): Promise<VivaPanelSwapResult> {
  if (!mongoose.Types.ObjectId.isValid(actor.id)) {
    return { success: false, reason: 'not-found', error: 'The selected Viva sessions no longer exist.' };
  }

  try {
    return await withVivaTransaction(async (session) => {
      const sessionIds = [input.first.sessionId, input.second.sessionId];
      const records = await VivaSession.find({ _id: { $in: sessionIds } })
        .select('_id roundId panelId projectId scheduledAt vivaEndsAt startedAt completedAt cancelledAt locationLabel version panelSnapshot')
        .session(session)
        .lean<VivaSessionRecord[]>();
      if (records.length !== 2) {
        return { success: false, reason: 'not-found', error: 'The selected Viva sessions no longer exist.' };
      }

      const recordsById = new Map(records.map((record) => [String(record._id), record]));
      const first = recordsById.get(input.first.sessionId);
      const second = recordsById.get(input.second.sessionId);
      if (!first || !second) {
        return { success: false, reason: 'not-found', error: 'The selected Viva sessions no longer exist.' };
      }
      if (String(first.roundId) !== String(second.roundId)) {
        return { success: false, reason: 'invalid', error: 'Panels can only be swapped within the same Viva round.' };
      }
      if (
        first.startedAt instanceof Date
        || second.startedAt instanceof Date
        || first.completedAt instanceof Date
        || second.completedAt instanceof Date
        || first.cancelledAt instanceof Date
        || second.cancelledAt instanceof Date
        || !(first.scheduledAt instanceof Date)
        || !(second.scheduledAt instanceof Date)
        || !(first.vivaEndsAt instanceof Date)
        || !(second.vivaEndsAt instanceof Date)
      ) {
        return { success: false, reason: 'not-swappable', error: 'Only two unstarted scheduled sessions can swap panels.' };
      }
      if (asVersion(first.version) !== input.first.version || asVersion(second.version) !== input.second.version) {
        return { success: false, reason: 'concurrent-change', error: 'Another user changed this schedule. Reload before swapping panels.' };
      }

      const firstLocation = asLocationLabel(second.locationLabel);
      const secondLocation = asLocationLabel(first.locationLabel);
      if (!firstLocation || !secondLocation) {
        return { success: false, reason: 'invalid', error: 'Both Viva slots need a room before they can be swapped.' };
      }

      const firstInput: VivaScheduleInput = {
        roundId: String(first.roundId),
        panelId: String(second.panelId),
        projectId: String(first.projectId),
        scheduledAt: second.scheduledAt,
        locationLabel: firstLocation,
      };
      const secondInput: VivaScheduleInput = {
        roundId: String(second.roundId),
        panelId: String(first.panelId),
        projectId: String(second.projectId),
        scheduledAt: first.scheduledAt,
        locationLabel: secondLocation,
      };
      const firstValidation = await readScheduleContext(firstInput, session);
      const secondValidation = await readScheduleContext(secondInput, session);
      if (!firstValidation.success) return { success: false, reason: 'invalid', error: firstValidation.error };
      if (!secondValidation.success) return { success: false, reason: 'invalid', error: secondValidation.error };

      const firstContext = { ...firstValidation.context, vivaEndsAt: second.vivaEndsAt };
      const secondContext = { ...secondValidation.context, vivaEndsAt: first.vivaEndsAt };
      const conflict = await findScheduleConflict(firstInput, firstContext, session, sessionIds)
        || await findScheduleConflict(secondInput, secondContext, session, sessionIds)
        || findReservationConflict(
          reservationFromScheduleContext(firstInput, firstContext),
          [reservationFromScheduleContext(secondInput, secondContext)]
        );
      if (conflict) return { success: false, reason: 'invalid', error: conflict };
      if (!await reserveScheduleChange(firstValidation.context.round, session)) {
        return { success: false, reason: 'concurrent-change', error: 'Another administrator changed this schedule. Reload before swapping panels.' };
      }

      const write = await VivaSession.bulkWrite(
        ([[first, second, firstLocation], [second, first, secondLocation]] as const).map(([source, target, locationLabel]) => {
          const panelSnapshot = target.panelSnapshot?.panelId === String(target.panelId) ? target.panelSnapshot : undefined;
          return {
            updateOne: {
              filter: { _id: source._id, version: source.version, startedAt: null, completedAt: null, cancelledAt: null },
              update: {
                $set: {
                  panelId: target.panelId,
                  locationLabel,
                  scheduledAt: target.scheduledAt,
                  vivaEndsAt: target.vivaEndsAt,
                  ...(panelSnapshot ? { panelSnapshot } : {}),
                },
                ...(!panelSnapshot ? { $unset: { panelSnapshot: 1 } } : {}),
                $inc: { version: 1 },
              },
            },
          };
        }),
        { session, ordered: true }
      );
      if (write.modifiedCount !== 2) {
        throw new VivaPanelSwapAbort({
          success: false,
          reason: 'concurrent-change',
          error: 'Another user changed this schedule. Reload before swapping panels.',
        });
      }

      await VivaAuditEvent.insertMany(sessionIds.map((sessionId) => ({
        roundId: first.roundId,
        sessionId,
        event: 'session-panel-swapped',
        actorId: actor.id,
        actorRole: 'admin',
        actorName: actor.name,
        actorRollNo: actor.rollNo,
      })), { session, ordered: true });

      const updated = await VivaSession.find({ _id: { $in: sessionIds } })
        .select('_id roundId panelId projectId scheduledAt vivaEndsAt startedAt completedAt cancelledAt cancellationReason locationLabel version')
        .session(session)
        .lean<VivaSessionRecord[]>();
      const updatedById = new Map(updated.map((record) => [String(record._id), record]));
      const firstRecord = updatedById.get(input.first.sessionId);
      const secondRecord = updatedById.get(input.second.sessionId);
      const firstSchedule = firstRecord ? toScheduleDto(firstRecord) : null;
      const secondSchedule = secondRecord ? toScheduleDto(secondRecord) : null;
      if (!firstSchedule || !secondSchedule) throw new Error('Swapped Viva sessions could not be serialized.');
      const schedules = await closeVivaGaps(firstContext.round, [firstSchedule, secondSchedule], actor, session);
      return { success: true, schedules };
    });
  } catch (error) {
    if (error instanceof VivaPanelSwapAbort) return error.result;
    throw error;
  }
}

async function reserveScheduleChange(round: VivaRoundRecord, session: ClientSession): Promise<boolean> {
  const revision = asVersion(round.scheduleRevision) || 0;
  const revisionFilter = revision === 0
    ? { $or: [{ scheduleRevision: 0 }, { scheduleRevision: { $exists: false } }] }
    : { scheduleRevision: revision };
  const reservedRound = await VivaRound.findOneAndUpdate(
    { _id: round._id, ...revisionFilter },
    { $inc: { scheduleRevision: 1 } },
    { session }
  ).lean<VivaRoundRecord | null>();

  return Boolean(reservedRound);
}

async function writeScheduleAudit(
  roundId: string,
  sessionId: unknown,
  actor: VivaScheduleActor,
  session: ClientSession
) {
  await recordVivaAuditEvent(
    {
      roundId,
      sessionId: String(sessionId),
      event: 'session-scheduled',
      actorId: actor.id,
      actorRole: 'admin',
      actorName: actor.name,
      actorRollNo: actor.rollNo,
    },
    session
  );
}

function availabilitySlots(
  window: Pick<VivaScheduleAvailabilityInput, 'startsAt' | 'endsAt'>,
  vivaDurationMinutes: number
): AutomaticScheduleSlot[] {
  const durationMilliseconds = vivaDurationMinutes * 60_000;
  const slots: AutomaticScheduleSlot[] = [];

  for (
    let startsAt = new Date(window.startsAt);
    startsAt.getTime() + durationMilliseconds <= window.endsAt.getTime();
    startsAt = new Date(startsAt.getTime() + durationMilliseconds)
  ) {
    slots.push({
      id: slots.length,
      scheduledAt: startsAt,
      vivaEndsAt: new Date(startsAt.getTime() + durationMilliseconds),
    });
    if (slots.length > MAX_AUTOMATIC_SCHEDULE_SLOTS) return [];
  }

  return slots;
}

function replaceableDraftSessions(roundId: string) {
  return { roundId, startedAt: null, completedAt: null, cancelledAt: null };
}

async function readExistingScheduleReservations(
  startsAt: Date,
  endsAt: Date,
  replacingRoundId?: string
): Promise<{ reservations: ScheduleReservation[] } | { error: string }> {
  const sessions = await VivaSession.find({
    cancelledAt: null,
    completedAt: null,
    scheduledAt: { $lt: endsAt },
    vivaEndsAt: { $gt: startsAt },
    ...(replacingRoundId ? { $nor: [replaceableDraftSessions(replacingRoundId)] } : {}),
  })
    .select('_id panelId projectId scheduledAt vivaEndsAt')
    .lean<VivaSessionRecord[]>();
  if (sessions.length === 0) return { reservations: [] };

  const [panels, projects] = await Promise.all([
    VivaPanel.find({ _id: { $in: sessions.map((scheduledSession) => scheduledSession.panelId) } })
      .select('_id examinerIds')
      .lean<VivaPanelRecord[]>(),
    Project.find({ _id: { $in: sessions.map((scheduledSession) => scheduledSession.projectId) } })
      .select('_id members')
      .lean<ProjectRecord[]>(),
  ]);
  const panelMembersById = new Map(
    panels.map((panel) => [String(panel._id), asIdList(panel.examinerIds)])
  );
  const projectMembersById = new Map(
    projects.map((project) => [String(project._id), asIdList(project.members)])
  );
  const reservations: ScheduleReservation[] = [];

  for (const scheduledSession of sessions) {
    const panelExaminerIds = panelMembersById.get(String(scheduledSession.panelId));
    const projectMemberIds = projectMembersById.get(String(scheduledSession.projectId));
    if (
      !panelExaminerIds
      || !projectMemberIds
      || !(scheduledSession.scheduledAt instanceof Date)
      || !(scheduledSession.vivaEndsAt instanceof Date)
    ) {
      return { error: 'An existing Viva schedule has incomplete resources. Resolve it before generating a draft.' };
    }
    reservations.push({
      scheduledAt: scheduledSession.scheduledAt,
      vivaEndsAt: scheduledSession.vivaEndsAt,
      panelExaminerIds,
      projectMemberIds,
    });
  }

  return { reservations };
}

function markOccupiedSlots(
  occupiedSlotsByResource: Map<string, Uint32Array>,
  resourceIds: readonly string[],
  slotIds: readonly number[],
  wordCount: number
) {
  for (const resourceId of resourceIds) {
    let occupiedSlotIds = occupiedSlotsByResource.get(resourceId);
    if (!occupiedSlotIds) {
      occupiedSlotIds = new Uint32Array(wordCount);
      occupiedSlotsByResource.set(resourceId, occupiedSlotIds);
    }
    for (const slotId of slotIds) {
      occupiedSlotIds[slotId >>> 5] |= 1 << (slotId & 31);
    }
  }
}

function hasOccupiedSlot(occupiedSlots: Uint32Array | undefined, slotId: number): boolean {
  const occupiedWord = occupiedSlots?.[slotId >>> 5];
  return occupiedWord !== undefined && Boolean(occupiedWord & (1 << (slotId & 31)));
}

function slotIdsOverlappingInterval(
  slots: readonly AutomaticScheduleSlot[],
  scheduledAt: Date,
  vivaEndsAt: Date
): number[] {
  const overlappingSlotIds: number[] = [];
  for (const slot of slots) {
    if (slot.scheduledAt < vivaEndsAt && slot.vivaEndsAt > scheduledAt) {
      overlappingSlotIds.push(slot.id);
    }
  }
  return overlappingSlotIds;
}

function createAutomaticScheduleOccupancy(
  slots: readonly AutomaticScheduleSlot[],
  reservations: readonly ScheduleReservation[]
): AutomaticScheduleOccupancy {
  const wordCount = Math.ceil(slots.length / 32);
  const blockedSlotsByTeacher = new Map<string, Uint32Array>();
  const blockedSlotsByStudent = new Map<string, Uint32Array>();
  const overlappingSlotIds = slots.map((slot) => (
    slotIdsOverlappingInterval(slots, slot.scheduledAt, slot.vivaEndsAt)
  ));
  const orderedSlotIds = [...slots]
    .sort((first, second) => first.scheduledAt.getTime() - second.scheduledAt.getTime() || first.id - second.id)
    .map((slot) => slot.id);
  const validSlotBits = new Uint32Array(wordCount);
  for (const slot of slots) validSlotBits[slot.id >>> 5] |= 1 << (slot.id & 31);

  for (const reservation of reservations) {
    const slotIds = slotIdsOverlappingInterval(slots, reservation.scheduledAt, reservation.vivaEndsAt);
    markOccupiedSlots(blockedSlotsByTeacher, reservation.panelExaminerIds, slotIds, wordCount);
    markOccupiedSlots(blockedSlotsByStudent, reservation.projectMemberIds, slotIds, wordCount);
  }

  return {
    blockedSlotsByTeacher,
    blockedSlotsByStudent,
    overlappingSlotIds,
    orderedSlotIds,
    validSlotBits,
  };
}

function resourceHasOccupiedSlot(
  occupiedSlotsByResource: ReadonlyMap<string, Uint32Array>,
  resourceIds: readonly string[],
  slotId: number
): boolean {
  return resourceIds.some((resourceId) => hasOccupiedSlot(occupiedSlotsByResource.get(resourceId), slotId));
}

function automaticScheduleOptionIsAvailable(
  project: AutomaticScheduleProject,
  panel: AutomaticSchedulePanel,
  slot: AutomaticScheduleSlot,
  occupancy: AutomaticScheduleOccupancy
): boolean {
  return !resourceHasOccupiedSlot(occupancy.blockedSlotsByTeacher, panel.examinerIds, slot.id)
    && !resourceHasOccupiedSlot(occupancy.blockedSlotsByStudent, project.memberIds, slot.id);
}

function reserveAutomaticScheduleOption(
  project: AutomaticScheduleProject,
  option: AutomaticScheduleOption,
  occupancy: AutomaticScheduleOccupancy
) {
  const overlappingSlotIds = occupancy.overlappingSlotIds[option.slot.id];
  const wordCount = occupancy.validSlotBits.length;
  markOccupiedSlots(occupancy.blockedSlotsByTeacher, option.panel.examinerIds, overlappingSlotIds, wordCount);
  markOccupiedSlots(occupancy.blockedSlotsByStudent, project.memberIds, overlappingSlotIds, wordCount);
}

function firstAutomaticScheduleOption(
  project: AutomaticScheduleProject,
  panels: readonly AutomaticSchedulePanel[],
  slots: readonly AutomaticScheduleSlot[],
  occupancy: AutomaticScheduleOccupancy,
  panelWorkloads: ReadonlyMap<string, number>
): AutomaticScheduleOption | null {
  let first: AutomaticScheduleOption | null = null;

  for (const panel of panels) {
    for (const slotId of occupancy.orderedSlotIds) {
      const slot = slots[slotId];
      if (!automaticScheduleOptionIsAvailable(project, panel, slot, occupancy)) continue;

      const option = { panel, slot };
      if (
        !first
        || (panelWorkloads.get(option.panel.id) || 0) < (panelWorkloads.get(first.panel.id) || 0)
        || (
          (panelWorkloads.get(option.panel.id) || 0) === (panelWorkloads.get(first.panel.id) || 0)
          && option.slot.scheduledAt.getTime() < first.slot.scheduledAt.getTime()
        )
      ) {
        first = option;
      }
      break;
    }
  }

  return first;
}

function shuffled<T>(values: readonly T[]): T[] {
  const next = [...values];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
}

function previewPanelRooms(
  panels: readonly AutomaticSchedulePanel[],
  rooms: readonly VivaScheduleAvailabilityInput[]
): { success: true; panelRooms: VivaAutomaticSchedulePreview['panelRooms'] } | { success: false; error: string } {
  const panelRooms = new Map<string, string>();
  const validPanelIds = new Set(panels.map((panel) => panel.id));
  for (const { locationLabel, panelIds = [] } of rooms) {
    for (const panelId of panelIds) {
      if (!validPanelIds.has(panelId)) {
        return { success: false, error: 'A selected panel is unavailable for this Viva round.' };
      }
      panelRooms.set(panelId, locationLabel);
    }
  }

  const remainingPanels = shuffled(panels.filter((panel) => !panelRooms.has(panel.id)));
  for (const { locationLabel, panelCount } of rooms) {
    if (panelCount === undefined) continue;
    const assigned = [...panelRooms.values()].filter((room) => roomKey(room) === roomKey(locationLabel)).length;
    const needed = panelCount - assigned;
    if (needed < 0 || needed > remainingPanels.length) {
      return { success: false, error: `${locationLabel} cannot fit that panel count. Check the selected and available panels.` };
    }
    for (const panel of remainingPanels.splice(0, needed)) panelRooms.set(panel.id, locationLabel);
  }

  const automaticRooms = shuffled(rooms.filter((room) => room.panelCount === undefined));
  if (automaticRooms.length > 0) {
    for (const [index, panel] of remainingPanels.entries()) {
      panelRooms.set(panel.id, automaticRooms[index % automaticRooms.length].locationLabel);
    }
  }

  return {
    success: true,
    panelRooms: panels.flatMap(({ id }) => {
      const locationLabel = panelRooms.get(id);
      return locationLabel ? [{ panelId: id, locationLabel }] : [];
    }),
  };
}

export async function previewAutomaticVivaSchedule(
  input: VivaAutomaticScheduleInput
): Promise<VivaAutomaticSchedulePreviewResult> {
  const round = await VivaRound.findById(input.roundId)
    .select('_id projectIds targetPanelSize minimumPanelSize vivaDurationMinutes confirmedAt scheduleRevision')
    .lean<VivaRoundRecord | null>();
  if (!round) {
    return { success: false, reason: 'not-found', error: 'This Viva round no longer exists.' };
  }
  if (round.confirmedAt) return { success: false, reason: 'invalid', error: 'This Viva round is confirmed and cannot be scheduled.' };

  const vivaDurationMinutes = Number(round.vivaDurationMinutes);
  if (!Number.isFinite(vivaDurationMinutes) || vivaDurationMinutes <= 0) {
    return { success: false, reason: 'invalid', error: 'This Viva round has an invalid session duration.' };
  }
  const slots = availabilitySlots(input.availability[0], vivaDurationMinutes);
  if (slots.length === 0) {
    return {
      success: false,
      reason: 'invalid',
      error: 'Availability must contain at least one complete Viva slot and no more than 1,000 slots.',
    };
  }

  const projectIds = asIdList(round.projectIds);
  const [projects, panels, scheduledAttempts, existingReservations] = await Promise.all([
    Project.find({ _id: { $in: projectIds } }).select('_id supervisorId members').lean<ProjectRecord[]>(),
    VivaPanel.find({ roundId: input.roundId }).select('_id examinerIds panelAdminId').lean<VivaPanelRecord[]>(),
    VivaSession.find({
      roundId: input.roundId, cancelledAt: null,
      ...(input.replaceSaved ? { $nor: [replaceableDraftSessions(input.roundId)] } : {}),
    }).select('projectId panelId').lean<VivaSessionRecord[]>(),
    readExistingScheduleReservations(slots[0].scheduledAt, slots[slots.length - 1].vivaEndsAt, input.replaceSaved ? input.roundId : undefined),
  ]);
  if ('error' in existingReservations) {
    return { success: false, reason: 'invalid', error: existingReservations.error };
  }

  const targetPanelSize = Number(round.targetPanelSize);
  const minimumPanelSize = Number(round.minimumPanelSize);
  const panelExaminerIds = panels.flatMap((panel) => asIdList(panel.examinerIds));
  const projectMemberIds = projects.flatMap((project) => asIdList(project.members));
  const users = await User.find({
    _id: { $in: [...new Set([...panelExaminerIds, ...projectMemberIds])] },
    isActive: true,
  })
    .select('_id role program')
    .lean<UserRecord[]>();
  const activeSupervisorIds = new Set(
    users.filter((user) => user.role === 'supervisor').map((user) => String(user._id))
  );
  const studentPrograms = new Map(
    users.filter((user) => user.role === 'student').map((user) => [
      String(user._id),
      typeof user.program === 'string' ? user.program : '',
    ])
  );
  const validPanels = panels.flatMap((panel) => {
    const examinerIds = asIdList(panel.examinerIds);
    const panelId = String(panel._id);
    if (
      !mongoose.Types.ObjectId.isValid(panelId)
      || examinerIds.length < minimumPanelSize
      || examinerIds.length > targetPanelSize
      || !isVivaPanelAdmin(examinerIds, String(panel.panelAdminId || ''))
      || !examinerIds.every((examinerId) => activeSupervisorIds.has(examinerId))
    ) {
      return [];
    }
    return [{
      id: panelId,
      examinerIds,
    }];
  });
  if (validPanels.length === 0) {
    return { success: false, reason: 'invalid', error: 'No valid Viva panel is available.' };
  }
  const panelRooms = previewPanelRooms(validPanels, input.availability);
  if (!panelRooms.success) return { success: false, reason: 'invalid', error: panelRooms.error };
  if (panelRooms.panelRooms.length === 0) {
    return { success: false, reason: 'invalid', error: 'Assign at least one Viva panel to a room.' };
  }
  const roomsByPanelId = new Map(panelRooms.panelRooms.map(({ panelId, locationLabel }) => [panelId, locationLabel]));
  const programsByRoom = new Map(input.availability.map(({ locationLabel, programs }) => [roomKey(locationLabel), programs || []]));
  const openPanels: AutomaticSchedulePanel[] = [];
  const panelsByProgram = new Map<string, AutomaticSchedulePanel[]>();
  for (const panel of validPanels) {
    const room = roomsByPanelId.get(panel.id);
    if (!room) continue;
    const programs = programsByRoom.get(roomKey(room));
    if (!programs?.length) openPanels.push(panel);
    for (const program of programs || []) {
      const matchingPanels = panelsByProgram.get(program) || [];
      matchingPanels.push(panel);
      panelsByProgram.set(program, matchingPanels);
    }
  }
  const projectsById = new Map(projects.map((project) => [String(project._id), project]));
  const attemptedProjectIds = new Set(scheduledAttempts.map((scheduledAttempt) => String(scheduledAttempt.projectId)));
  const panelWorkloads = new Map<string, number>();
  for (const scheduledAttempt of scheduledAttempts) {
    const panelId = String(scheduledAttempt.panelId);
    panelWorkloads.set(panelId, (panelWorkloads.get(panelId) || 0) + 1);
  }

  const schedulableProjects: AutomaticScheduleProject[] = [];
  const unplaced: VivaAutomaticSchedulePreview['unplaced'] = [];
  for (const projectId of projectIds) {
    if (attemptedProjectIds.has(projectId)) {
      unplaced.push({ projectId, reason: 'This team already has a Viva attempt in the selected round.' });
      continue;
    }

    const project = projectsById.get(projectId);
    const memberIds = project ? asIdList(project.members) : [];
    if (!project) {
      unplaced.push({ projectId, reason: 'This selected team is no longer available.' });
      continue;
    }
    const programs = new Set(memberIds.map((id) => studentPrograms.get(id)).filter((program) => program !== undefined));
    if (programs.size === 0) {
      unplaced.push({ projectId, reason: 'This team has no active students.' });
      continue;
    }
    schedulableProjects.push({ id: projectId, memberIds, program: programs.size === 1 ? [...programs][0] : '' });
  }

  const occupancy = createAutomaticScheduleOccupancy(slots, existingReservations.reservations);
  const scheduled: VivaAutomaticScheduleDraft[] = [];

  const placeProject = (project: AutomaticScheduleProject, eligiblePanels: readonly AutomaticSchedulePanel[]) => {
    if (scheduled.length >= MAX_AUTOMATIC_SCHEDULE_ENTRIES) return false;
    const option = firstAutomaticScheduleOption(
      project,
      shuffled(eligiblePanels),
      slots,
      occupancy,
      panelWorkloads
    );
    if (!option) return false;

    scheduled.push({
      projectId: project.id,
      panelId: option.panel.id,
      scheduledAt: option.slot.scheduledAt.toISOString(),
      vivaEndsAt: option.slot.vivaEndsAt.toISOString(),
      locationLabel: roomsByPanelId.get(option.panel.id) || '',
    });
    reserveAutomaticScheduleOption(project, option, occupancy);
    panelWorkloads.set(option.panel.id, (panelWorkloads.get(option.panel.id) || 0) + 1);
    return true;
  };

  // Fill program rooms before scheduling overflow with the other teams.
  const overflow = shuffled(schedulableProjects).filter((project) => {
    const matchingPanels = panelsByProgram.get(project.program);
    return !matchingPanels || !placeProject(project, matchingPanels);
  });
  for (const project of overflow) {
    if (placeProject(project, openPanels)) continue;
    unplaced.push({
      projectId: project.id,
      reason: scheduled.length >= MAX_AUTOMATIC_SCHEDULE_ENTRIES
        ? 'This automatic schedule is limited to 1,000 sessions at a time.'
        : 'No available Viva slot remains in an eligible room.',
    });
  }

  return { success: true, draft: {
    panelRooms: panelRooms.panelRooms, scheduled, unplaced,
    scheduleWindow: {
      startsAt: input.availability[0].startsAt.toISOString(),
      endsAt: input.availability[0].endsAt.toISOString(),
    },
    ...(input.replaceSaved ? { replaceRevision: asVersion(round.scheduleRevision) ?? 0 } : {}),
  } };
}

async function validateAutomaticScheduleBatch(
  input: VivaAutomaticScheduleSaveInput,
  session: ClientSession,
  round: VivaRoundRecord,
  movingIds?: string[]
): Promise<{ success: true; contexts: ScheduleContext[] } | { success: false; error: string }> {
  if (input.schedules.length === 0) return { success: true, contexts: [] };

  const targetPanelSize = Number(round.targetPanelSize);
  const minimumPanelSize = Number(round.minimumPanelSize);
  const vivaDurationMinutes = Number(round.vivaDurationMinutes);
  if (
    !Number.isSafeInteger(targetPanelSize)
    || !Number.isSafeInteger(minimumPanelSize)
    || !Number.isFinite(vivaDurationMinutes)
    || vivaDurationMinutes <= 0
  ) {
    return { success: false, error: 'The selected panel cannot conduct a Viva session.' };
  }

  const projectIds = [...new Set(input.schedules.map((schedule) => schedule.projectId))];
  const panelIds = [...new Set(input.schedules.map((schedule) => schedule.panelId))];
  const startsAt = new Date(Math.min(...input.schedules.map((schedule) => schedule.scheduledAt.getTime())));
  const endsAt = new Date(Math.max(...input.schedules.map((schedule) => (
    schedule.scheduledAt.getTime() + vivaDurationMinutes * 60_000
  ))));
  const sessions = await VivaSession.find({
    ...(movingIds ? { _id: { $nin: movingIds } } : {}),
    ...(input.replaceRevision === undefined ? {} : { $nor: [replaceableDraftSessions(input.roundId)] }),
    $or: [
      { roundId: input.roundId, projectId: { $in: projectIds }, cancelledAt: null },
      {
        cancelledAt: null,
        completedAt: null,
        $or: [
          { startedAt: null, scheduledAt: { $lt: endsAt } },
          { startedAt: { $type: 'date', $lt: endsAt } },
        ],
        vivaEndsAt: { $gt: startsAt },
      },
    ],
  })
    .select('_id roundId panelId projectId scheduledAt startedAt vivaEndsAt completedAt')
    .session(session)
    .lean<VivaSessionRecord[]>();
  const existingAttemptProjectIds = new Set(
    sessions
      .filter((scheduledSession) => (
        String(scheduledSession.roundId) === input.roundId
        && projectIds.includes(String(scheduledSession.projectId))
      ))
      .map((scheduledSession) => String(scheduledSession.projectId))
  );
  const overlappingSessions = sessions.filter((scheduledSession) => (
    !(scheduledSession.completedAt instanceof Date)
    && scheduledSession.scheduledAt instanceof Date
    && scheduledSession.vivaEndsAt instanceof Date
    && (scheduledSession.startedAt ?? scheduledSession.scheduledAt) < endsAt
    && scheduledSession.vivaEndsAt > startsAt
  ));
  const resourcePanelIds = [...new Set([
    ...panelIds,
    ...overlappingSessions.map((scheduledSession) => String(scheduledSession.panelId)),
  ])].filter((id) => mongoose.Types.ObjectId.isValid(id));
  const resourceProjectIds = [...new Set([
    ...projectIds,
    ...overlappingSessions.map((scheduledSession) => String(scheduledSession.projectId)),
  ])].filter((id) => mongoose.Types.ObjectId.isValid(id));
  const panels = await VivaPanel.find({ _id: { $in: resourcePanelIds } })
    .select('_id roundId examinerIds panelAdminId locationLabel')
    .session(session)
    .lean<VivaPanelRecord[]>();
  const projects = await Project.find({ _id: { $in: resourceProjectIds } })
    .select('_id supervisorId members')
    .session(session)
    .lean<ProjectRecord[]>();
  const panelsById = new Map(panels.map((panel) => [String(panel._id), panel]));
  const projectsById = new Map(projects.map((project) => [String(project._id), project]));
  const participantIds = [...new Set(input.schedules.flatMap((schedule) => {
    const panel = panelsById.get(schedule.panelId);
    const project = projectsById.get(schedule.projectId);
    return [
      ...asIdList(panel?.examinerIds),
      ...asIdList(project?.members),
    ];
  }))];
  const activeParticipants = participantIds.length > 0
    ? await User.find({ _id: { $in: participantIds }, isActive: true })
        .select('_id role')
        .session(session)
        .lean<UserRecord[]>()
    : [];
  const activeParticipantsById = new Map(
    activeParticipants.map((participant) => [String(participant._id), participant.role])
  );
  const contexts: ScheduleContext[] = [];
  const draftReservations: ScheduleReservation[] = [];

  for (const scheduleInput of input.schedules) {
    if (existingAttemptProjectIds.has(scheduleInput.projectId)) {
      return { success: false, error: 'This team already has a Viva attempt in the selected round.' };
    }

    const panel = panelsById.get(scheduleInput.panelId);
    const project = projectsById.get(scheduleInput.projectId);
    if (!panel || !project) {
      return { success: false, error: 'The selected Viva round, team, or panel no longer exists.' };
    }
    const context = buildScheduleContext(scheduleInput, round, panel, project);
    if (!context.success) return context;
    const participantError = validateScheduleParticipants(context.context, activeParticipantsById);
    if (participantError) return { success: false, error: participantError };

    const existingReservations = reservationsForSchedule(
      scheduleInput,
      context.context,
      overlappingSessions,
      panelsById,
      projectsById,
      'An existing Viva schedule has incomplete resources. Resolve it before scheduling another session.'
    );
    if (!existingReservations.success) return existingReservations;

    const reservation = reservationFromScheduleContext(scheduleInput, context.context);
    const existingConflict = findReservationConflict(reservation, existingReservations.reservations);
    if (existingConflict) return { success: false, error: existingConflict };

    const draftConflict = findReservationConflict(reservation, draftReservations);
    if (draftConflict) return { success: false, error: draftConflict };

    contexts.push(context.context);
    draftReservations.push(reservation);
  }

  return { success: true, contexts };
}

// Preserve the first booking unless that slot was just vacated. Never move a session into the past.
export async function closeVivaGaps(
  round: VivaRoundRecord, changed: VivaScheduleDto[], actor: VivaScheduleActor, session: ClientSession,
  vacated?: { panelId: string; scheduledAt: Date }
): Promise<VivaScheduleDto[]> {
  const window = round.scheduleWindow;
  if (!window?.startsAt || !window.endsAt) return changed;
  const roundId = String(round._id);
  const panelIds = new Set(changed.map(item => item.panelId));
  if (vacated) panelIds.add(vacated.panelId);
  const entries = await VivaSession.find({
    roundId, panelId: { $in: [...panelIds] }, cancelledAt: null,
    scheduledAt: { $gte: window.startsAt, $lt: window.endsAt },
  }).select('roundId panelId projectId scheduledAt vivaEndsAt startedAt completedAt locationLabel version')
    .sort({ scheduledAt: 1, _id: 1 }).session(session).lean<Array<VivaSessionRecord & { scheduledAt: Date }>>();
  const duration = Number(round.vivaDurationMinutes) * 60_000;
  const next = new Map<string, number>();
  const now = Date.now();
  if (vacated && +vacated.scheduledAt >= Math.max(now, +window.startsAt)) {
    next.set(vacated.panelId, +vacated.scheduledAt);
  }
  const shifts: Array<{ original: VivaScheduleDto; input: VivaScheduleInput }> = [];
  for (const entry of entries) {
    const panelId = String(entry.panelId);
    const start = +entry.scheduledAt;
    const end = entry.vivaEndsAt?.getTime() ?? start + duration;
    const cursor = next.get(panelId) ?? start;
    const original = toScheduleDto(entry);
    if (!original || isTerminal(entry) || cursor < now || cursor >= start || end - start !== duration) {
      next.set(panelId, end);
      continue;
    }
    shifts.push({ original, input: { roundId, panelId, projectId: original.projectId,
      locationLabel: original.locationLabel, scheduledAt: new Date(cursor) } });
    next.set(panelId, cursor + duration);
  }
  if (!shifts.length) return changed;
  const validation = await validateAutomaticScheduleBatch(
    { roundId, panelRooms: [], schedules: shifts.map(shift => shift.input) }, session, round,
    shifts.map(shift => shift.original.id)
  );
  // Keep the original reservations if an earlier time conflicts with another Viva.
  if (!validation.success) return changed;
  const updated = new Map(changed.map(item => [item.id, item]));
  const writes = shifts.map(({ original, input }, index) => {
    const scheduledAt = input.scheduledAt;
    const { vivaEndsAt } = validation.contexts[index];
    updated.set(original.id, { ...original, scheduledAt: scheduledAt.toISOString(),
      vivaEndsAt: vivaEndsAt.toISOString(), version: original.version + 1 });
    return { updateOne: {
      filter: { _id: original.id, version: original.version, startedAt: null, completedAt: null, cancelledAt: null },
      update: { $set: { scheduledAt, vivaEndsAt }, $inc: { version: 1 } },
    } };
  });
  const write = await VivaSession.bulkWrite(writes, { session, ordered: true });
  if (write.modifiedCount !== shifts.length) throw new Error('A Viva session changed while closing schedule gaps.');
  await VivaAuditEvent.insertMany(shifts.map(({ original }) => ({
    roundId, sessionId: original.id, event: 'session-rescheduled', actorRole: 'admin',
    actorId: actor.id, actorName: actor.name, actorRollNo: actor.rollNo,
  })), { session, ordered: true });
  return [...updated.values()];
}

async function persistAutomaticPanelRooms(
  input: VivaAutomaticScheduleSaveInput,
  session: ClientSession
): Promise<VivaScheduleDto[]> {
  const panels = await VivaPanel.find({
    _id: { $in: input.panelRooms.map(({ panelId }) => panelId) },
    roundId: input.roundId,
  }).select('_id locationLabel').session(session).lean<VivaPanelRecord[]>();
  if (panels.length !== input.panelRooms.length) {
    throw new VivaAutomaticScheduleAbort('invalid', 'One or more scheduled panels no longer belong to this Viva round.');
  }

  const roomsByPanelId = new Map(panels.map((panel) => [String(panel._id), panel.locationLabel]));
  const updatedSchedules: VivaScheduleDto[] = [];
  for (const { panelId, locationLabel } of input.panelRooms) {
    if (roomsByPanelId.get(panelId) === locationLabel) continue;

    const filter = { roundId: input.roundId, panelId, cancelledAt: null, scheduledAt: { $type: 'date' }, locationLabel: { $ne: locationLabel } };
    const sessions = await VivaSession.find(filter)
      .select('_id roundId panelId projectId scheduledAt vivaEndsAt startedAt completedAt locationLabel version')
      .session(session).lean<VivaSessionRecord[]>();
    if (sessions.some(({ startedAt, completedAt }) => startedAt || completedAt)) {
      throw new VivaAutomaticScheduleAbort('invalid', 'A panel room cannot change after one of its Viva sessions has started.');
    }
    await VivaPanel.updateOne({ _id: panelId }, { $set: { locationLabel } }, { session, runValidators: true });
    if (sessions.length === 0 || input.replaceRevision !== undefined) continue;

    await VivaSession.updateMany(filter, { $set: { locationLabel }, $inc: { version: 1 } }, { session, runValidators: true });
    for (const scheduledSession of sessions) {
      const schedule = toScheduleDto({
        ...scheduledSession, locationLabel, version: (asVersion(scheduledSession.version) ?? 0) + 1,
      });
      if (!schedule) throw new VivaAutomaticScheduleAbort('invalid', 'An existing Viva session has incomplete schedule details.');
      updatedSchedules.push(schedule);
    }
  }
  return updatedSchedules;
}

export class VivaAutomaticScheduleAbort extends Error {
  constructor(readonly reason: 'invalid' | 'concurrent-change', message: string) {
    super(message);
  }
}

export async function saveAutomaticVivaSchedule(
  input: VivaAutomaticScheduleSaveInput,
  actor: VivaScheduleActor,
  session: ClientSession,
  roundToConfirm?: VivaRoundRecord
): Promise<VivaScheduleDto[]> {
  const round = roundToConfirm ?? await VivaRound.findById(input.roundId)
    .select('_id projectIds targetPanelSize minimumPanelSize vivaDurationMinutes scheduleRevision confirmedAt')
    .session(session)
    .lean<VivaRoundRecord | null>();
  if (!round) throw new VivaAutomaticScheduleAbort('invalid', 'This Viva round no longer exists.');
  if (round.confirmedAt) {
    throw new VivaAutomaticScheduleAbort('invalid', 'This Viva round is confirmed and cannot be scheduled.');
  }

  if (input.replaceRevision !== undefined && input.replaceRevision !== (asVersion(round.scheduleRevision) ?? 0)) {
    throw new VivaAutomaticScheduleAbort('concurrent-change', 'The saved schedule changed. Generate a fresh draft before saving.');
  }
  if (input.replaceRevision !== undefined && input.schedules.length === 0) {
    throw new VivaAutomaticScheduleAbort('invalid', 'A replacement draft must schedule at least one session.');
  }

  const updatedSchedules = await persistAutomaticPanelRooms(input, session);
  const validation = await validateAutomaticScheduleBatch(input, session, round);
  if (!validation.success) throw new VivaAutomaticScheduleAbort('invalid', validation.error);
  const { scheduleWindow } = input;
  if (scheduleWindow && input.schedules.some(({ scheduledAt }, index) => (
    scheduledAt < scheduleWindow.startsAt || validation.contexts[index].vivaEndsAt > scheduleWindow.endsAt
  ))) {
    throw new VivaAutomaticScheduleAbort('invalid', 'Every Viva session must fit in the schedule window.');
  }

  // Draft confirmation updates the same schedule revision in this transaction.
  if (!roundToConfirm && !await reserveScheduleChange(round, session)) {
    throw new VivaAutomaticScheduleAbort(
      'concurrent-change',
      'Another administrator changed this schedule. Generate a fresh draft before saving.'
    );
  }

  if (input.scheduleRooms || scheduleWindow) {
    await VivaRound.updateOne({ _id: round._id }, { $set: {
      ...(input.scheduleRooms ? { scheduleRooms: input.scheduleRooms } : {}),
      ...(scheduleWindow ? { scheduleWindow } : {}),
    } }, { session });
  }

  if (input.schedules.length === 0) return updatedSchedules;

  const existing = input.replaceRevision === undefined ? [] : await VivaSession.find(replaceableDraftSessions(input.roundId))
    .session(session).lean<VivaSessionRecord[]>();
  const existingByProject = new Map(existing.map((entry) => [String(entry.projectId), entry]));
  const newSessions = [];
  const rescheduledSessions: VivaScheduleDto[] = [];
  for (const [index, scheduleInput] of input.schedules.entries()) {
    const fields = {
      roundId: input.roundId,
      panelId: scheduleInput.panelId,
      projectId: scheduleInput.projectId,
      scheduledAt: scheduleInput.scheduledAt,
      vivaEndsAt: validation.contexts[index].vivaEndsAt,
      locationLabel: scheduleInput.locationLabel,
    };
    const previous = existingByProject.get(scheduleInput.projectId);
    if (!previous) {
      newSessions.push(fields);
      continue;
    }
    existingByProject.delete(scheduleInput.projectId);
    await VivaSession.updateOne({ _id: previous._id }, { $set: fields, $inc: { version: 1 } }, { session, runValidators: true });
    const schedule = toScheduleDto({ ...previous, ...fields, version: (asVersion(previous.version) ?? 0) + 1 });
    if (!schedule) throw new Error('Replacement Viva schedule could not be serialized.');
    rescheduledSessions.push(schedule);
  }

  const removed = [...existingByProject.values()];
  const cancelledAt = new Date();
  const cancellationReason = 'Replaced by a new schedule draft.';
  if (removed.length > 0) {
    await VivaSession.updateMany(
      { _id: { $in: removed.map(({ _id }) => _id) } },
      { $set: { cancelledAt, cancellationReason }, $inc: { version: 1 } },
      { session, runValidators: true }
    );
    for (const previous of removed) {
      const schedule = toScheduleDto({ ...previous, cancelledAt, cancellationReason, version: (asVersion(previous.version) ?? 0) + 1 });
      if (!schedule) throw new Error('Superseded Viva schedule could not be serialized.');
      rescheduledSessions.push(schedule);
    }
  }

  const savedSessions = await VivaSession.insertMany(
    newSessions,
    { session, ordered: true }
  ).catch((error: unknown) => {
    if (isDuplicateKeyError(error)) {
      throw new VivaAutomaticScheduleAbort(
        'concurrent-change',
        'A team was scheduled by another administrator. Generate a fresh draft before saving.'
      );
    }
    throw error;
  });
  await VivaAuditEvent.insertMany(
    [...rescheduledSessions, ...savedSessions.map((entry) => ({ id: String(entry._id), phase: 'scheduled' }))].map(({ id, phase }) => ({
      roundId: input.roundId,
      sessionId: id,
      event: phase === 'cancelled' ? 'session-cancelled' : 'session-scheduled',
      actorId: actor.id,
      actorRole: 'admin',
      actorName: actor.name,
      actorRollNo: actor.rollNo,
    })),
    { session, ordered: true }
  );
  const schedules = savedSessions.map((vivaSession) => {
    const schedule = toScheduleDto(vivaSession.toObject());
    if (!schedule) throw new Error('Automatic Viva schedule could not be serialized.');
    return schedule;
  });

  return [...updatedSchedules, ...rescheduledSessions, ...schedules];
}

export async function applyAutomaticVivaSchedule(
  input: VivaAutomaticScheduleSaveInput,
  actor: VivaScheduleActor
): Promise<VivaAutomaticScheduleSaveResult> {
  try {
    const schedules = await withVivaTransaction((session) => saveAutomaticVivaSchedule(input, actor, session));
    return { success: true, schedules };
  } catch (error) {
    if (error instanceof VivaAutomaticScheduleAbort) {
      return { success: false, reason: error.reason, error: error.message };
    }
    throw error;
  }
}

export async function getVivaSchedules(): Promise<VivaScheduleDto[]> {
  const sessions = await VivaSession.find({
    scheduledAt: { $type: 'date' },
    cancellationReason: { $ne: MISSING_PROJECT_CANCELLATION },
  })
    .select('_id roundId panelId projectId scheduledAt vivaEndsAt startedAt completedAt cancelledAt cancellationReason locationLabel version')
    .sort({ scheduledAt: 1, _id: 1 })
    .lean<VivaSessionRecord[]>();

  return sessions.flatMap((session) => {
    const schedule = toScheduleDto(session);
    return schedule ? [schedule] : [];
  });
}

async function removeMissingVivaProjects(roundId: string, now: Date, session: ClientSession) {
  const upcoming = { roundId, cancelledAt: null, scheduledAt: { $gte: now } };
  const sessions = await VivaSession.find(upcoming)
    .select('panelId projectId scheduledAt vivaEndsAt startedAt completedAt locationLabel')
    .sort({ panelId: 1, scheduledAt: 1, _id: 1 })
    .session(session)
    .lean<Array<VivaSessionRecord & { scheduledAt: Date }>>();
  const movable = sessions.filter((entry) => !isTerminal(entry));
  if (!movable.length) return;

  const projects = await Project.find({ _id: { $in: movable.map(({ projectId }) => projectId) } })
    .select('_id').session(session).lean();
  const existingProjects = new Set(projects.map(({ _id }) => String(_id)));
  const missing = movable.filter(({ projectId }) => !existingProjects.has(String(projectId)));
  if (!missing.length) return;

  const missingIds = new Set(missing.map(({ _id }) => String(_id)));
  const affectedPanels = new Set(missing.map(({ panelId }) => String(panelId)));
  const pending = { ...upcoming, startedAt: null, completedAt: null };
  const round = await VivaRound.updateOne({ _id: roundId }, {
    $inc: { scheduleRevision: 1 },
    $pull: {
      projectIds: { $in: missing.map(({ projectId }) => projectId) },
      heldProjectIds: { $in: missing.map(({ projectId }) => projectId) },
    },
  }, { session });
  if (!round.matchedCount) return;

  const cancellation = await VivaSession.updateMany(
    { ...pending, _id: { $in: missing.map(({ _id }) => _id) } },
    { $set: { cancelledAt: now, cancellationReason: MISSING_PROJECT_CANCELLATION }, $inc: { version: 1 } },
    { session },
  );
  if (cancellation.modifiedCount !== missing.length) throw new Error('A Viva session changed during project cleanup.');

  const audit: Array<{ sessionId: string; event: 'session-cancelled' | 'session-rescheduled' }> =
    missing.map(({ _id }) => ({ sessionId: String(_id), event: 'session-cancelled' }));
  let previousPanelId = '';
  let vacancies: Array<{ startsAt: Date; endsAt: Date }> = [];
  sessions: for (const entry of sessions) {
    const panelId = String(entry.panelId);
    if (!affectedPanels.has(panelId)) continue;
    if (panelId !== previousPanelId || isTerminal(entry)) vacancies = [];
    previousPanelId = panelId;
    const { scheduledAt, vivaEndsAt } = entry;
    if (isTerminal(entry)) continue;
    const id = String(entry._id);
    if (missingIds.has(id)) {
      if (vivaEndsAt && vivaEndsAt > scheduledAt) vacancies.push({ startsAt: scheduledAt, endsAt: vivaEndsAt });
      continue;
    }
    if (!vacancies.length) continue;

    const input = { roundId, panelId, projectId: String(entry.projectId), scheduledAt, locationLabel: String(entry.locationLabel || '') };
    const validation = await readScheduleContext(input, session);
    if (validation.success && vivaEndsAt && vivaEndsAt > scheduledAt) {
      const duration = vivaEndsAt.getTime() - scheduledAt.getTime();
      for (const [index, { startsAt, endsAt }] of vacancies.entries()) {
        const nextEnd = new Date(startsAt.getTime() + duration);
        if (startsAt.getTime() < Date.now() || nextEnd > endsAt || nextEnd > scheduledAt) continue;
        const conflict = await findScheduleConflict(
          { ...input, scheduledAt: startsAt }, { ...validation.context, vivaEndsAt: nextEnd }, session, id
        );
        if (conflict || startsAt.getTime() < Date.now()) continue;

        const moved = await VivaSession.updateOne(
          { ...pending, _id: entry._id },
          { $set: { scheduledAt: startsAt, vivaEndsAt: nextEnd }, $inc: { version: 1 } },
          { session },
        );
        if (!moved.modifiedCount) throw new Error('A Viva session changed during project cleanup.');
        audit.push({ sessionId: id, event: 'session-rescheduled' });
        vacancies.splice(0, index + 1);
        if (nextEnd < endsAt) vacancies.unshift({ startsAt: nextEnd, endsAt });
        vacancies.push({ startsAt: scheduledAt, endsAt: vivaEndsAt });
        continue sessions;
      }
    }
    // A session that stays put anchors the sessions after it.
    vacancies = [];
  }

  await VivaAuditEvent.insertMany(audit.map((entry) => ({
    ...entry, roundId, actorId: 'system', actorRole: 'system',
    actorName: 'Viva scheduling', actorRollNo: 'system', occurredAt: now,
  })), { session });
}

export async function reconcileMissingVivaProjects(roundId: string) {
  await withVivaTransaction((session) => removeMissingVivaProjects(roundId, new Date(), session));
}

export async function deleteProjectAndUpdateVivas(projectId: mongoose.Types.ObjectId, session: ClientSession) {
  const deleted = await Project.findByIdAndDelete(projectId, { session });
  if (!deleted) return;

  const now = new Date();
  const rounds = await VivaSession.distinct('roundId', {
    projectId, cancelledAt: null, startedAt: null, completedAt: null, scheduledAt: { $gte: now },
  }).session(session);
  for (const roundId of rounds) await removeMissingVivaProjects(String(roundId), now, session);
}

export async function getConfirmedVivaSchedulesForStudent(
  studentId: string,
  projectQuery?: Promise<{ _id: unknown } | null>
): Promise<VivaStudentSessionDto[]> {
  if (!mongoose.Types.ObjectId.isValid(studentId)) return [];
  const project = await (projectQuery ?? Project.findOne({ members: studentId }).select('_id').lean<{ _id: unknown } | null>());
  // Live bookings follow current membership. Historical attempts belong to their original students.
  const candidates = await VivaSession.find({
    scheduledAt: { $type: 'date' },
    $or: [
      ...(project ? [{ projectId: project._id, $or: [
        { cancelledAt: null, completedAt: null },
        { 'projectSnapshot.members.0': { $exists: false } },
      ] }] : []),
      { 'projectSnapshot.members.userId': studentId, $or: [
        { cancelledAt: { $type: 'date' } }, { completedAt: { $type: 'date' } },
      ] },
    ],
  })
    .select('_id roundId panelId projectId scheduledAt vivaEndsAt startedAt completedAt cancelledAt cancellationReason locationLabel version roundSnapshot.name panelSnapshot.panelId panelSnapshot.panelAdmin panelSnapshot.examiners')
    .sort({ scheduledAt: 1, _id: 1 }).lean<VivaSessionRecord[]>();
  if (!candidates.length) return [];
  const rounds = await VivaRound.find({
    _id: { $in: candidates.map((session) => session.roundId) },
    confirmedAt: { $type: 'date' },
  }).select('_id name').lean<Array<{ _id: unknown; name?: unknown }>>();
  const names = new Map(rounds.map((round) => [String(round._id), typeof round.name === 'string' ? round.name : 'Viva round']));
  const sessions = candidates.filter((session) => names.has(String(session.roundId)));
  if (sessions.length === 0) return [];
  const snapshots = sessions.map(toSnapshotStudentSession);
  const missing = sessions.filter((_, index) => !snapshots[index]);
  if (!missing.length) return snapshots.filter((item): item is VivaStudentSessionDto => item !== null);
  const panels = await VivaPanel.find({ _id: { $in: missing.map((session) => session.panelId) } })
    .select('_id examinerIds panelAdminId')
    .lean<VivaPanelRecord[]>();
  const panelsById = new Map(panels.map((panel) => [String(panel._id), panel]));
  const participantIds = [...new Set(panels.flatMap((panel) => [
    ...asIdList(panel.examinerIds),
    String(panel.panelAdminId || ''),
  ]).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
  const people = participantIds.length > 0
    ? await User.find({ _id: { $in: participantIds } }).select('_id name rollNo').lean<UserRecord[]>()
    : [];
  const peopleById = new Map<string, { id: string; name: string; rollNo: string }>();
  for (const person of people) {
    const name = typeof person.name === 'string' ? person.name.trim() : '';
    const rollNo = typeof person.rollNo === 'string' ? person.rollNo.trim() : '';
    if (name && rollNo) {
      peopleById.set(String(person._id), { id: String(person._id), name, rollNo });
    }
  }

  return sessions.flatMap((session, index) => {
    if (snapshots[index]) return [snapshots[index]];
    const schedule = toScheduleDto(session);
    const panel = panelsById.get(String(session.panelId));
    const panelAdminId = panel ? String(panel.panelAdminId || '') : '';
    const members = panel ? asIdList(panel.examinerIds).map((id) => peopleById.get(id)) : [];
    const admin = peopleById.get(panelAdminId);
    if (!schedule || !panel || !admin || members.some((member) => !member)) return [];

    return [{
      ...schedule,
      roundName: names.get(schedule.roundId) || 'Viva round',
      panel: {
        id: String(panel._id),
        admin,
        members: members.filter((member): member is NonNullable<typeof member> => Boolean(member)),
      },
    }];
  });
}

export async function cancelVivaSession(
  input: VivaSessionCancellationInput,
  actor: VivaScheduleActor,
  cancelledAt = new Date()
): Promise<VivaSessionCancellationResult> {
  if (
    !mongoose.Types.ObjectId.isValid(input.sessionId)
    || !mongoose.Types.ObjectId.isValid(actor.id)
  ) {
    return { success: false, reason: 'not-found', error: 'This Viva session no longer exists.' };
  }
  if (
    asVersion(input.version) === null
    || !asCancellationReason(input.cancellationReason)
    || !(cancelledAt instanceof Date)
    || !Number.isFinite(cancelledAt.getTime())
  ) {
    return { success: false, reason: 'invalid', error: 'Provide a valid cancellation reason.' };
  }

  return withVivaTransaction(async (session) => {
    const existing = await VivaSession.findById(input.sessionId)
      .select('_id roundId scheduledAt startedAt completedAt cancelledAt version')
      .session(session)
      .lean<VivaSessionRecord | null>();
    if (!existing) {
      return { success: false, reason: 'not-found', error: 'This Viva session no longer exists.' };
    }
    if (existing.completedAt instanceof Date) {
      return { success: false, reason: 'not-cancellable', error: 'A completed Viva session cannot be cancelled.' };
    }
    if (existing.cancelledAt instanceof Date) {
      return { success: false, reason: 'not-cancellable', error: 'This Viva session is already cancelled.' };
    }
    if (!(existing.scheduledAt instanceof Date)) {
      return { success: false, reason: 'not-cancellable', error: 'Only scheduled or active Viva sessions can be cancelled.' };
    }
    if (asVersion(existing.version) !== input.version) {
      return {
        success: false,
        reason: 'concurrent-change',
        error: 'Another administrator changed this Viva session. Reload before cancelling it.',
      };
    }

    const cancelledSession = await VivaSession.findOneAndUpdate(
      {
        _id: input.sessionId,
        version: input.version,
        scheduledAt: { $type: 'date' },
        completedAt: null,
        cancelledAt: null,
      },
      {
        $set: { cancelledAt, cancellationReason: input.cancellationReason.trim() },
        $inc: { version: 1 },
      },
      { returnDocument: 'after', runValidators: true, session }
    ).lean<VivaSessionRecord | null>();
    if (!cancelledSession) {
      return {
        success: false,
        reason: 'concurrent-change',
        error: 'Another administrator changed this Viva session. Reload before cancelling it.',
      };
    }

    const round = await VivaRound.findOneAndUpdate(
      { _id: cancelledSession.roundId },
      { $inc: { scheduleRevision: 1 } },
      { session }
    ).select('projectIds targetPanelSize minimumPanelSize vivaDurationMinutes scheduleWindow').lean<VivaRoundRecord | null>();
    await VivaParticipantLock.deleteMany({ sessionId: input.sessionId }, { session });

    await recordVivaAuditEvent(
      {
        roundId: String(cancelledSession.roundId),
        sessionId: input.sessionId,
        event: 'session-cancelled',
        actorId: actor.id,
        actorRole: 'admin',
        actorName: actor.name,
        actorRollNo: actor.rollNo,
        occurredAt: cancelledAt,
      },
      session
    );

    const schedule = toScheduleDto(cancelledSession);
    if (!schedule) throw new Error('Cancelled Viva session could not be serialized.');
    const schedules = round && !existing.startedAt
      ? await closeVivaGaps(round, [schedule], actor, session, { panelId: schedule.panelId, scheduledAt: existing.scheduledAt })
      : [schedule];
    return { success: true, schedule, schedules };
  });
}

export async function saveVivaSession(
  input: VivaScheduleInput,
  actor: VivaScheduleActor,
  session: ClientSession,
  round?: VivaRoundRecord
): Promise<VivaScheduleSaveResult> {
  const validation = await validateSchedule(input, session, undefined, round);
  if (!validation.success) return { success: false, reason: 'invalid', error: validation.error };
  if (!await reserveScheduleChange(validation.context.round, session)) {
    return { success: false, reason: 'concurrent-change', error: 'Another administrator changed this schedule. Reload before saving.' };
  }

  const vivaSession = new VivaSession({
    roundId: input.roundId,
    panelId: input.panelId,
    projectId: input.projectId,
    scheduledAt: input.scheduledAt,
    vivaEndsAt: validation.context.vivaEndsAt,
    locationLabel: input.locationLabel,
  });
  await vivaSession.save({ session });
  await writeScheduleAudit(input.roundId, vivaSession._id, actor, session);

  const schedule = toScheduleDto(vivaSession.toObject());
  if (!schedule) throw new Error('Scheduled Viva session could not be serialized.');
  return { success: true, schedule };
}

export async function scheduleVivaSession(
  input: VivaScheduleInput,
  actor: VivaScheduleActor
): Promise<VivaScheduleSaveResult> {
  try {
    return await withVivaTransaction((session) => saveVivaSession(input, actor, session));
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return { success: false, reason: 'concurrent-change', error: 'This team was scheduled by another administrator. Reload and try again.' };
    }
    throw error;
  }
}

export async function rescheduleVivaSession(
  sessionId: string,
  version: number,
  input: VivaScheduleInput,
  actor: VivaScheduleActor
): Promise<VivaScheduleSaveResult> {
  try {
    return await withVivaTransaction((session) => moveVivaSession(sessionId, version, input, actor, session));
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return { success: false, reason: 'concurrent-change', error: 'This team was scheduled by another administrator. Reload and try again.' };
    }
    throw error;
  }
}

export async function moveVivaSession(
  sessionId: string, version: number, input: VivaScheduleInput, actor: VivaScheduleActor, session: ClientSession
): Promise<VivaScheduleSaveResult> {
  const existing = await VivaSession.findById(sessionId)
    .select('_id roundId projectId panelId scheduledAt startedAt completedAt cancelledAt version')
    .session(session)
    .lean<VivaSessionRecord | null>();
  if (!existing) {
    return { success: false, reason: 'not-found', error: 'This Viva session no longer exists.' };
  }
  if (String(existing.roundId) !== input.roundId || String(existing.projectId) !== input.projectId) {
    return { success: false, reason: 'invalid', error: 'A Viva session cannot be moved to a different round or project.' };
  }
  if (isTerminal(existing)) {
    return { success: false, reason: 'not-reschedulable', error: 'Only unstarted Viva sessions can be rescheduled.' };
  }
  if (asVersion(existing.version) !== version) {
    return { success: false, reason: 'concurrent-change', error: 'Another administrator changed this schedule. Reload before saving.' };
  }

  const validation = await validateSchedule(input, session, sessionId);
  if (!validation.success) return { success: false, reason: 'invalid', error: validation.error };
  if (!await reserveScheduleChange(validation.context.round, session)) {
    return { success: false, reason: 'concurrent-change', error: 'Another administrator changed this schedule. Reload before saving.' };
  }

  const write = await VivaSession.updateOne(
    { _id: sessionId, version, startedAt: null, completedAt: null, cancelledAt: null },
    {
      $set: {
        panelId: input.panelId,
        projectId: input.projectId,
        scheduledAt: input.scheduledAt,
        vivaEndsAt: validation.context.vivaEndsAt,
        locationLabel: input.locationLabel,
      },
      $inc: { version: 1 },
    },
    { session }
  );
  if (write.modifiedCount !== 1) {
    return { success: false, reason: 'concurrent-change', error: 'Another administrator changed this schedule. Reload before saving.' };
  }

  const updated = await VivaSession.findById(sessionId)
    .select('_id roundId panelId projectId scheduledAt vivaEndsAt locationLabel version')
    .session(session)
    .lean<VivaSessionRecord | null>();
  const schedule = updated ? toScheduleDto(updated) : null;
  if (!schedule) throw new Error('Rescheduled Viva session could not be serialized.');

  await writeScheduleAudit(input.roundId, sessionId, actor, session);
  const schedules = await closeVivaGaps(validation.context.round, [schedule], actor, session,
    existing.scheduledAt ? { panelId: String(existing.panelId), scheduledAt: existing.scheduledAt } : undefined);
  return { success: true, schedule: schedules[0], schedules };
}
