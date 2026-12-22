'use client';

import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { CalendarCheck2, CalendarDays, Download, GripVertical, Loader2, XCircle } from 'lucide-react';

import { startAgendaDrag } from './vivaAgendaDrag';
import { PROGRAM_MAP } from '../../config/appSettings';
import { getVivaAppendStart } from '../../lib/viva';
import type { VivaPanelDto } from '../../lib/vivaPanelAdmin';
import type { VivaExaminerOption, VivaRoundDto, VivaTeamOption } from '../../lib/vivaRoundAdmin';
import type { VivaAutomaticSchedulePreview, VivaScheduleDto } from '../../lib/vivaScheduling';
import { Badge, Button, DashboardPanel, SectionHeader, Select, StyledInput, TextArea } from '../ui';
import { downloadBlob } from './reports/downloadTextFile';

type AvailabilityDraft = {
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  rooms: string;
};

type RoomPreferences = { panelCount?: string; programs?: string[] };
const SCHEDULE_TABS = [
  { id: 'availability', label: 'Availability' },
  { id: 'rooms', label: 'Room assignments' },
] as const;

type BusyAction = 'preview' | 'apply' | 'confirm' | 'cancel' | 'swap' | 'append' | 'download' | 'agenda' | null;

type VivaScheduleManagementProps = {
  round: VivaRoundDto;
  teams: VivaTeamOption[];
  panels: VivaPanelDto[];
  examiners: VivaExaminerOption[];
  schedules: VivaScheduleDto[];
  isRoundSaving: boolean;
  onAgendaChange: (room: string, panel: unknown) => void;
  onSaved: (schedules: VivaScheduleDto[], panelRooms?: VivaAutomaticSchedulePreview['panelRooms'], settings?: Pick<VivaRoundDto, 'scheduleRooms' | 'scheduleWindow'>) => void;
  onRoundSaved: (round: VivaRoundDto) => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readError(value: unknown, fallback: string): string {
  return isRecord(value) && typeof value.error === 'string' && value.error.trim()
    ? value.error
    : fallback;
}

function readSchedule(value: unknown): VivaScheduleDto | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== 'string'
    || typeof value.roundId !== 'string'
    || typeof value.panelId !== 'string'
    || typeof value.projectId !== 'string'
    || typeof value.scheduledAt !== 'string'
    || typeof value.vivaEndsAt !== 'string'
    || typeof value.locationLabel !== 'string'
    || typeof value.cancellationReason !== 'string'
    || typeof value.version !== 'number'
    || (value.phase !== 'scheduled' && value.phase !== 'running' && value.phase !== 'completed' && value.phase !== 'cancelled')
  ) {
    return null;
  }

  return {
    id: value.id,
    roundId: value.roundId,
    panelId: value.panelId,
    projectId: value.projectId,
    scheduledAt: value.scheduledAt,
    vivaEndsAt: value.vivaEndsAt,
    locationLabel: value.locationLabel,
    cancellationReason: value.cancellationReason,
    version: value.version,
    phase: value.phase,
  };
}

function readChangedSchedules(body: unknown): VivaScheduleDto[] {
  const changes = isRecord(body) && Array.isArray(body.schedules) ? body.schedules.map(readSchedule) : [];
  if (!changes.length || !changes.every((item): item is VivaScheduleDto => Boolean(item))) {
    throw new Error('Invalid Viva schedule update. Reload the agenda.');
  }
  return changes;
}

function readPreview(value: unknown): VivaAutomaticSchedulePreview | null {
  if (
    !isRecord(value)
    || !Array.isArray(value.panelRooms)
    || !Array.isArray(value.scheduled)
    || !Array.isArray(value.unplaced)
  ) {
    return null;
  }

  const panelRooms = value.panelRooms.filter((entry): entry is VivaAutomaticSchedulePreview['panelRooms'][number] => (
    isRecord(entry)
    && typeof entry.panelId === 'string'
    && typeof entry.locationLabel === 'string'
  ));

  const scheduled = value.scheduled.filter((entry): entry is VivaAutomaticSchedulePreview['scheduled'][number] => (
    isRecord(entry)
    && typeof entry.projectId === 'string'
    && typeof entry.panelId === 'string'
    && typeof entry.scheduledAt === 'string'
    && typeof entry.vivaEndsAt === 'string'
    && typeof entry.locationLabel === 'string'
  ));
  const unplaced = value.unplaced.filter((entry): entry is VivaAutomaticSchedulePreview['unplaced'][number] => (
    isRecord(entry)
    && typeof entry.projectId === 'string'
    && typeof entry.reason === 'string'
  ));
  const replaceRevision = value.replaceRevision;
  if (typeof replaceRevision !== 'number' || !Number.isSafeInteger(replaceRevision) || replaceRevision < 0) return null;

  const { scheduleWindow } = value;
  if (!isRecord(scheduleWindow) || typeof scheduleWindow.startsAt !== 'string' || typeof scheduleWindow.endsAt !== 'string') return null;

  return panelRooms.length === value.panelRooms.length
    && scheduled.length === value.scheduled.length
    && unplaced.length === value.unplaced.length
    ? { panelRooms, scheduled, unplaced, replaceRevision, scheduleWindow: {
      startsAt: scheduleWindow.startsAt, endsAt: scheduleWindow.endsAt,
    } }
    : null;
}

function dateInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function timeInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localDateTime(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const value = new Date(`${date}T${time}`);
  return Number.isFinite(value.getTime()) ? value : null;
}

function initialAvailability(): AvailabilityDraft {
  const startsAt = new Date();
  const endsAt = new Date(startsAt.getTime() + 4 * 60 * 60_000);
  return {
    startDate: dateInputValue(startsAt),
    startTime: timeInputValue(startsAt),
    endDate: dateInputValue(endsAt),
    endTime: timeInputValue(endsAt),
    rooms: '',
  };
}

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

function formatLocalTime(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? dateTime.format(date)
    : 'Invalid time';
}

function roomList(value: string): string[] {
  const rooms = value.split('\n').map((room) => room.trim()).filter(Boolean);
  return [...new Map(rooms.map((room) => [room.toLocaleLowerCase(), room])).values()];
}

function AvailabilityDateTimeField({
  label,
  dateId,
  timeId,
  date,
  time,
  disabled,
  onDateChange,
  onTimeChange,
}: {
  label: string;
  dateId: string;
  timeId: string;
  date: string;
  time: string;
  disabled: boolean;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
}) {
  return (
    <fieldset className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3">
      <legend className="px-1 text-sm font-bold text-[var(--color-text)]">{label}</legend>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <div>
          <label htmlFor={dateId} className="mb-1.5 block text-xs font-semibold text-[var(--color-text-muted)]">Date</label>
          <StyledInput id={dateId} type="date" required value={date} disabled={disabled} onChange={(event) => onDateChange(event.target.value)} />
        </div>
        <div>
          <label htmlFor={timeId} className="mb-1.5 block text-xs font-semibold text-[var(--color-text-muted)]">Time</label>
          <StyledInput id={timeId} type="time" required value={time} disabled={disabled} onChange={(event) => onTimeChange(event.target.value)} />
        </div>
      </div>
    </fieldset>
  );
}

export default function VivaScheduleManagement({
  round,
  teams,
  panels,
  examiners,
  schedules,
  isRoundSaving,
  onAgendaChange,
  onSaved,
  onRoundSaved,
}: VivaScheduleManagementProps) {
  const [availability, setAvailability] = useState<AvailabilityDraft>(() => ({
    ...initialAvailability(),
    rooms: [...new Set([...(round.scheduleRooms ?? []), ...panels.map(({ locationLabel }) => locationLabel).filter(Boolean)])].join('\n'),
  }));
  const [activeTab, setActiveTab] = useState<(typeof SCHEDULE_TABS)[number]['id']>('availability');
  const [roomPreferences, setRoomPreferences] = useState<Record<string, RoomPreferences>>({});
  const [panelRooms, setPanelRooms] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<VivaAutomaticSchedulePreview | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 3000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');
  const [showHeldProjects, setShowHeldProjects] = useState(false);
  const [openSwapId, setOpenSwapId] = useState<string | null>(null);
  const [appendProjectId, setAppendProjectId] = useState('');
  const [appendPanelId, setAppendPanelId] = useState('');
  const [appendTime, setAppendTime] = useState(Date.now);

  const [editor, setEditor] = useState('');
  const [teacherIds, setTeacherIds] = useState<string[]>([]);
  const [roomName, setRoomName] = useState('');
  const [adminId, setAdminId] = useState('');
  const roundTeams = useMemo(
    () => {
      const ids = new Set(round.projectIds);
      return teams.filter(team => ids.has(team.id));
    },
    [round.projectIds, teams]
  );
  const teamsById = useMemo(
    () => new Map(roundTeams.map((team) => [team.id, team])),
    [roundTeams]
  );
  const roundSchedules = useMemo(
    () => schedules.filter((schedule) => schedule.roundId === round.id),
    [round.id, schedules]
  );
  const panelNumberById = useMemo(
    () => new Map(panels.map((panel, index) => [panel.id, index + 1])),
    [panels]
  );
  const scheduledProjectIds = new Set(roundSchedules.filter(({ phase }) => phase !== 'cancelled').map(({ projectId }) => projectId));
  const hasSchedule = scheduledProjectIds.size > 0;
  const unscheduledTeams = teams.filter((team) => !scheduledProjectIds.has(team.id));
  const pendingTeams = roundTeams.filter(team => !scheduledProjectIds.has(team.id));
  const { scheduleWindow } = round;
  const locked = Boolean(round.frozenAt || roundSchedules.some(s => s.phase === 'running' || s.phase === 'completed'));
  const waiting = busy !== null || isRoundSaving;
  const agenda: VivaScheduleDto[] = draft ? draft.scheduled.map(session => ({
    ...session, id: session.projectId, roundId: round.id, phase: 'scheduled', cancellationReason: '', version: 0,
  })) : roundSchedules;
  const panelLocations = new Map(draft?.panelRooms.map(p => [p.panelId, p.locationLabel]));
  const names = new Map(examiners.map(person => [person.id, person.name]));
  const assigned = new Set(panels.flatMap(panel => panel.examinerIds));
  const groups = new Map<string, VivaPanelDto[]>((draft ? [] : round.scheduleRooms ?? []).map(room => [room, []]));
  for (const panel of panels) {
    const room = panelLocations.get(panel.id) ?? panel.locationLabel;
    if (!groups.has(room)) groups.set(room, []);
    groups.get(room)!.push(panel);
  }
  const panelSessions = new Map<string, VivaScheduleDto[]>();
  for (const schedule of agenda) {
    if (schedule.phase === 'cancelled') continue;
    const sessions = panelSessions.get(schedule.panelId) ?? [];
    sessions.push(schedule);
    panelSessions.set(schedule.panelId, sessions);
  }
  const appendSlots = !draft && scheduleWindow ? panels.filter(panel => panel.locationLabel && panel.examinerIds.length >= round.minimumPanelSize).map((panel) => {
    const startsAt = getVivaAppendStart(scheduleWindow.startsAt, round.vivaDurationMinutes, panelSessions.get(panel.id) ?? [], appendTime);
    const endsAt = startsAt + round.vivaDurationMinutes * 60_000;
    return { panel, startsAt, endsAt, fits: endsAt <= Date.parse(scheduleWindow.endsAt) };
  }) : [];
  const nextSlots = new Map(appendSlots.map(slot => [slot.panel.id, slot]));
  const appendSlot = nextSlots.get(appendPanelId);
  const canAppend = Boolean(appendSlot?.fits && unscheduledTeams.some(({ id }) => id === appendProjectId));
  const swappableSchedules = agenda.filter(({ phase }) => phase === 'scheduled');
  const swapTargetsByPanel = new Map<string, VivaScheduleDto[]>();
  for (const schedule of openSwapId ? swappableSchedules : []) {
    if (schedule.id === openSwapId) continue;
    const targets = swapTargetsByPanel.get(schedule.panelId) ?? [];
    targets.push(schedule);
    swapTargetsByPanel.set(schedule.panelId, targets);
  }
  const disabled = Boolean(round.confirmedAt) || isRoundSaving || busy !== null;
  const rooms = roomList(availability.rooms);
  const programs = [...new Set(roundTeams.map((team) => team.program).filter((program) => Object.hasOwn(PROGRAM_MAP, program)))].sort();
  const savedLocations = new Map(panels.map(panel => [panel.id, panel.locationLabel]));
  const draftRoomChanges = draft?.panelRooms.filter(({ panelId, locationLabel }) => (
    savedLocations.get(panelId) !== locationLabel
  )) ?? [];
  const canSaveDraft = Boolean(draft?.scheduled.length);
  const unplacedTeams = draft?.unplaced ?? [];

  const updateAvailability = (field: keyof AvailabilityDraft, value: string) => {
    setAvailability((current) => ({ ...current, [field]: value }));
    setDraft(null);
  };

  const updateRoomPreferences = (room: string, preferences: RoomPreferences) => {
    setRoomPreferences((current) => ({ ...current, [room]: { ...current[room], ...preferences } }));
    setDraft(null);
  };

  const preview = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const startsAt = localDateTime(availability.startDate, availability.startTime);
    const endsAt = localDateTime(availability.endDate, availability.endTime);
    if (!startsAt || !endsAt || startsAt >= endsAt || rooms.length === 0 || rooms.length > 32) {
      setError('Choose a valid local time window and between 1 and 32 rooms.');
      return;
    }

    setEditor('');
    setBusy('preview');
    setError('');
    setDraft(null);
    try {
      const response = await fetch('/api/admin/viva', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview-automatic-schedule',
          roundId: round.id,
          replaceSaved: true,
          availability: rooms.map((locationLabel) => {
            const key = locationLabel.toLocaleLowerCase();
            const preferences = roomPreferences[key];
            return {
              startsAt: startsAt.toISOString(),
              endsAt: endsAt.toISOString(),
              locationLabel,
              panelCount: preferences?.panelCount ? Number(preferences.panelCount) : undefined,
              panelIds: panels.filter((panel) => (panelRooms[panel.id] ?? panel.locationLabel.toLocaleLowerCase()) === key).map((panel) => panel.id),
              programs: preferences?.programs?.filter((program) => programs.includes(program)),
            };
          }),
        }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, 'Unable to generate the Viva schedule draft.'));

      const nextDraft = isRecord(body) ? readPreview(body.draft) : null;
      if (!nextDraft) throw new Error('Viva automatic schedule response was invalid.');
      nextDraft.scheduled.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
      setDraft(nextDraft);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to generate the Viva schedule draft.');
    } finally {
      setBusy(null);
    }
  };

  const save = async (confirm: boolean) => {
    const pendingDraft = canSaveDraft ? draft : null;
    if (!pendingDraft && !confirm) return;

    setBusy(confirm ? 'confirm' : 'apply');
    setError('');
    setMessage('');
    const fallback = confirm ? 'Unable to confirm this Viva round.' : 'Unable to save the Viva schedule draft.';
    try {
      const response = await fetch('/api/admin/viva', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: confirm ? 'confirm-round' : 'apply-automatic-schedule',
          roundId: round.id,
          panelRooms: pendingDraft?.panelRooms,
          schedules: pendingDraft?.scheduled,
          replaceRevision: pendingDraft?.replaceRevision,
          scheduleRooms: pendingDraft ? rooms : undefined,
          scheduleWindow: pendingDraft?.scheduleWindow,
        }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, fallback));

      if (!isRecord(body) || !Array.isArray(body.schedules) || (confirm && !isRecord(body.round))) {
        throw new Error('Viva schedule response was invalid.');
      }
      const saved = body.schedules.map(readSchedule);
      if (!saved.every((schedule): schedule is VivaScheduleDto => Boolean(schedule))) {
        throw new Error('Viva schedule response was invalid.');
      }

      if (saved.length || pendingDraft) onSaved(saved, pendingDraft?.panelRooms, pendingDraft ? {
        scheduleRooms: rooms, scheduleWindow: pendingDraft.scheduleWindow,
      } : undefined);
      if (confirm) onRoundSaved(body.round as VivaRoundDto);
      setDraft(null);
      setMessage(confirm ? 'Viva schedule confirmed.' : 'Viva schedule draft saved.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : fallback);
    } finally {
      setBusy(null);
    }
  };

  const downloadMarkingPdf = async () => {
    setBusy('download');
    setError('');
    try {
      const { createVivaMarkingPdf } = await import('./reports/vivaMarkingPdf');
      const pdf = await createVivaMarkingPdf(round.name, roundSchedules, panels, examiners, teamsById);
      downloadBlob(pdf, 'viva-marking-sheets.pdf');
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : 'Unable to download the Viva marking sheets.');
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (schedule: VivaScheduleDto) => {
    if (!cancellationReason.trim()) return;

    setMessage('');
    setBusy('cancel');
    setError('');
    try {
      const response = await fetch('/api/admin/viva', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'cancel-session',
          sessionId: schedule.id,
          version: schedule.version,
          cancellationReason,
        }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, 'Unable to cancel the Viva session.'));

      onSaved(readChangedSchedules(body));
      setAppendTime(Date.now());
      setMessage('Session cancelled.');
      setCancellingId(null);
      setCancellationReason('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to cancel the Viva session.');
    } finally {
      setBusy(null);
    }
  };

  const swapPanels = async (sourceId: string, targetId: string) => {
    if (sourceId === targetId || waiting) return;
    if (draft) {
      setDraft({ ...draft, scheduled: draft.scheduled.map(session => {
        if (session.projectId === sourceId) return { ...session, projectId: targetId };
        if (session.projectId === targetId) return { ...session, projectId: sourceId };
        return session;
      }) });
      setOpenSwapId(null);
      return;
    }
    const source = roundSchedules.find((schedule) => schedule.id === sourceId);
    const target = roundSchedules.find((schedule) => schedule.id === targetId);
    if (!source || !target || source.phase !== 'scheduled' || target.phase !== 'scheduled') {
      setError('Only two unstarted scheduled sessions can swap panels.');
      setOpenSwapId(null);
      return;
    }

    setBusy('swap');
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/viva', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'swap-session-panels',
          first: { sessionId: source.id, version: source.version },
          second: { sessionId: target.id, version: target.version },
        }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, 'Unable to swap the Viva panels.'));
      const swapped = readChangedSchedules(body);
      if (swapped.length < 2) throw new Error('Viva panel swap response was invalid.');
      onSaved(swapped);
      setDraft(null);
      setMessage('Viva slots swapped.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to swap the Viva panels.');
    } finally {
      setOpenSwapId(null);
      setBusy(null);
    }
  };

  const appendSession = async (projectId: string, panelId: string, move?: VivaScheduleDto) => {
    const slot = nextSlots.get(panelId);
    if (!slot?.fits || waiting || !projectId) return;

    setBusy('append');
    setError('');
    setMessage('');
    const fallback = 'Unable to add the Viva session.';
    try {
      const response = await fetch('/api/admin/viva', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'append-session',
          roundId: round.id,
          projectId,
          move: move && { id: move.id, version: move.version },
          panelId: slot.panel.id,
          scheduledAt: new Date(slot.startsAt).toISOString(),
          locationLabel: slot.panel.locationLabel,
        }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, fallback));
      const added = isRecord(body) ? readSchedule(body.schedule) : null;
      if (!added || !isRecord(body) || !isRecord(body.round)) throw new Error('Viva session response was invalid.');

      onSaved(readChangedSchedules(body));
      onRoundSaved(body.round as VivaRoundDto);
      setAppendProjectId('');
      setAppendPanelId('');
      setDraft(null);
      setMessage(move ? 'Viva session moved.' : 'Viva session added.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : fallback);
    } finally {
      setAppendTime(Date.now());
      setBusy(null);
    }
  };

  const saveAgenda = async (event: FormEvent) => {
    event.preventDefault();
    if (waiting || locked || draft) return;
    const panel = panels.find(item => item.id === editor);
    setBusy('agenda');
    setError('');
    setMessage('');
    try {
      const response = await fetch('/api/admin/viva', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: panel ? 'move-panel' : editor, roundId: round.id, panelRevision: round.panelRevision,
          panelId: panel?.id, previousRoom: panel?.locationLabel, locationLabel: roomName,
          examinerIds: teacherIds, panelAdminId: adminId,
        }),
      });
      const body: unknown = await response.json();
      if (!response.ok || !isRecord(body) || typeof body.locationLabel !== 'string') {
        throw new Error(readError(body, 'Unable to save the room agenda.'));
      }
      onAgendaChange(body.locationLabel, body.panel);
      setAvailability(current => ({ ...current, rooms: roomList(current.rooms + '\n' + body.locationLabel).join('\n') }));
      if (panel) setPanelRooms(current => ({ ...current, [panel.id]: String(body.locationLabel).toLowerCase() }));
      setEditor('');
      setAppendTime(Date.now());
      setMessage('Room agenda updated.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save the room agenda.');
    } finally {
      setBusy(null);
    }
  };

  const edit = (action: string, room = '') => {
    setEditor(action);
    document.getElementById('agenda-heading')?.scrollIntoView({ block: 'nearest' });
    setRoomName(room);
    setTeacherIds([]);
    setAdminId('');
  };

  return (
    <div className="space-y-6">
      <DashboardPanel>
        {(error || message) && (
          <div className={`fixed right-4 bottom-4 z-50 flex max-w-[min(26rem,90vw)] items-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold shadow-lg ${error
            ? 'bg-[var(--color-danger-soft)] text-[var(--color-danger)]'
            : 'pointer-events-none bg-[var(--color-success-soft)] text-[var(--color-success)]'}`}>
            <p role={error ? 'alert' : 'status'}>{error || message}</p>
            {error && <button aria-label="Dismiss error" onClick={() => { setError(''); setMessage(''); }}><XCircle size={18} /></button>}
          </div>
        )}
        {!round.confirmedAt && <details open={!hasSchedule} className="space-y-4">
          <summary className="cursor-pointer font-bold">Automatic Team Scheduling</summary>
          <form onSubmit={preview} noValidate className="space-y-4">
            <div role="tablist" aria-label="Schedule settings" className="flex flex-wrap gap-2">
              {SCHEDULE_TABS.map(({ id, label }, index) => (
                <Button
                  key={id}
                  id={`viva-schedule-tab-${id}`}
                  role="tab"
                  aria-selected={activeTab === id}
                  aria-controls={`viva-schedule-settings-${id}`}
                  tabIndex={activeTab === id ? 0 : -1}
                  variant={activeTab === id ? 'primary' : 'outline'}
                  onClick={() => setActiveTab(id)}
                  onKeyDown={(event) => {
                    const next = event.key === 'Home' ? SCHEDULE_TABS[0]
                      : event.key === 'End' ? SCHEDULE_TABS[1]
                      : event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? SCHEDULE_TABS[1 - index]
                      : null;
                    if (!next) return;
                    event.preventDefault();
                    setActiveTab(next.id);
                    document.getElementById(`viva-schedule-tab-${next.id}`)?.focus();
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            <div role="tabpanel" id="viva-schedule-settings-availability" aria-labelledby="viva-schedule-tab-availability" hidden={activeTab !== 'availability'}>
              <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(14rem,0.8fr)]">
                <AvailabilityDateTimeField
                  label="Available from (your local time)"
                  dateId="viva-availability-start-date"
                  timeId="viva-availability-start-time"
                  date={availability.startDate}
                  time={availability.startTime}
                  disabled={disabled}
                  onDateChange={(value) => updateAvailability('startDate', value)}
                  onTimeChange={(value) => updateAvailability('startTime', value)}
                />
                <AvailabilityDateTimeField
                  label="Available until (your local time)"
                  dateId="viva-availability-end-date"
                  timeId="viva-availability-end-time"
                  date={availability.endDate}
                  time={availability.endTime}
                  disabled={disabled}
                  onDateChange={(value) => updateAvailability('endDate', value)}
                  onTimeChange={(value) => updateAvailability('endTime', value)}
                />
                <div>
                  <label htmlFor="viva-availability-rooms" className="mb-2 block text-sm font-bold text-[var(--color-text)]">Rooms, one per line</label>
                  <TextArea id="viva-availability-rooms" required value={availability.rooms} placeholder={'Lab 3\nLab 4'} disabled={disabled} onChange={(event) => updateAvailability('rooms', event.target.value)} />
                  <p className="mt-2 text-xs leading-5 text-[var(--color-text-muted)]">Panels are assigned rooms automatically unless you set room assignments. Multiple panels can run in a room at the same time.</p>
                </div>
              </div>
            </div>
            <div role="tabpanel" id="viva-schedule-settings-rooms" aria-labelledby="viva-schedule-tab-rooms" hidden={activeTab !== 'rooms'} tabIndex={rooms.length ? undefined : 0}>
              {rooms.length === 0 ? (
                <p className="text-sm text-[var(--color-text-muted)]">Add rooms in Availability to configure their panels and programs.</p>
              ) : (
                <fieldset disabled={disabled} className="space-y-4">
                  <p className="text-sm text-[var(--color-text-muted)]">Leave a panel count blank for automatic assignment. Rooms with no programs selected take any team, including overflow.</p>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {rooms.map((room) => {
                      const key = room.toLocaleLowerCase();
                      const preferences = roomPreferences[key];
                      const selectedPrograms = preferences?.programs || [];
                      return (
                        <fieldset key={key} className="min-w-0 space-y-3 rounded-xl border border-[var(--color-border)] p-3">
                          <legend className="max-w-full break-words px-1 text-sm font-bold">{room}</legend>
                          <label className="grid gap-1 text-sm font-semibold">
                            Panel count
                            <StyledInput
                              type="number"
                              min={0}
                              max={panels.length}
                              step={1}
                              placeholder="Automatic"
                              value={preferences?.panelCount ?? ''}
                              onChange={(event) => updateRoomPreferences(key, { panelCount: event.target.value })}
                            />
                          </label>
                          {programs.length > 0 && (
                            <fieldset>
                              <legend className="text-sm font-semibold">Programs</legend>
                              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-2">
                                {programs.map((program) => (
                                  <label key={program} className="inline-flex items-center gap-2 text-sm">
                                    <input
                                      type="checkbox"
                                      className="size-4 accent-[var(--color-primary)]"
                                      checked={selectedPrograms.includes(program)}
                                      onChange={(event) => updateRoomPreferences(key, {
                                        programs: event.target.checked
                                          ? [...selectedPrograms, program]
                                          : selectedPrograms.filter((selected) => selected !== program),
                                      })}
                                    />
                                    {program}
                                  </label>
                                ))}
                              </div>
                            </fieldset>
                          )}
                        </fieldset>
                      );
                    })}
                  </div>
                  {panels.length > 0 && (
                    <fieldset>
                      <legend className="text-sm font-bold">Panel rooms</legend>
                      <div className="mt-2 grid max-h-80 gap-3 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
                        {panels.map((panel) => (
                          <label key={panel.id} className="grid min-w-0 gap-1 break-words text-sm font-semibold">
                            Panel {panelNumberById.get(panel.id)} · {examiners.find((examiner) => examiner.id === panel.panelAdminId)?.name || 'Panel admin'}
                            <Select
                              value={rooms.find((room) => room.toLocaleLowerCase() === (panelRooms[panel.id] ?? panel.locationLabel.toLocaleLowerCase()))?.toLocaleLowerCase() || ''}
                              onChange={(event) => {
                                setPanelRooms((current) => ({ ...current, [panel.id]: event.target.value }));
                                setDraft(null);
                              }}
                            >
                              <option value="">Automatic</option>
                              {rooms.map((room) => <option key={room} value={room.toLocaleLowerCase()}>{room}</option>)}
                            </Select>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                </fieldset>
              )}
            </div>
            <div className="flex justify-end">
              <Button type="submit" disabled={disabled || roundTeams.length === 0 || panels.length === 0}>
                {busy === 'preview' ? <Loader2 className="animate-spin" size={16} /> : <CalendarDays size={16} />}
                {busy === 'preview' ? 'Generating...' : 'Generate automatic draft'}
              </Button>
            </div>
          </form>
        </details>}

        {draft && (
          <div className="mt-6 space-y-4">
            <p className="text-sm text-[var(--color-text-muted)]">
              {canSaveDraft
                ? `${draft.scheduled.length} sessions in this draft. Saving or confirming it will replace the saved schedule.`
                : 'No sessions fit this draft. The saved schedule is still in place.'}
            </p>
            {draftRoomChanges.length > 0 && (
              <ul className="list-inside list-disc text-sm text-[var(--color-text-muted)]">
                {draftRoomChanges.map(({ panelId, locationLabel }) => (
                  <li key={panelId}>Panel {panelNumberById.get(panelId)} · {locationLabel}</li>
                ))}
              </ul>
            )}
            {unplacedTeams.length > 0 && (
              <div className="rounded-xl border border-[var(--color-border)] p-4">
                <p className="font-bold">Will be held if this round is confirmed</p>
                {unplacedTeams.map((entry) => (
                  <p key={entry.projectId} className="text-sm text-[var(--color-text-muted)]">
                    {teamsById.get(entry.projectId)?.title || 'Unavailable team'}: {entry.reason}
                  </p>
                ))}
              </div>
            )}
            <div className="flex justify-end">
              <Button variant="ghost" disabled={waiting} onClick={() => setDraft(null)}>Discard preview</Button>
              <Button onClick={() => void save(false)} disabled={disabled || !canSaveDraft}>
                {busy === 'apply' ? <Loader2 className="animate-spin" size={16} /> : <CalendarDays size={16} />}
                {busy === 'apply' ? 'Saving...' : 'Save schedule'}
              </Button>
            </div>
          </div>
        )}

        {!round.confirmedAt && (
          <div className="mt-6 flex justify-end">
            <Button variant="success" onClick={() => void save(true)} disabled={disabled || (draft ? !canSaveDraft : !hasSchedule)}>
              {busy === 'confirm' ? <Loader2 className="animate-spin" size={16} /> : <CalendarCheck2 size={16} />}
              {busy === 'confirm' ? 'Confirming...' : 'Confirm schedule'}
            </Button>
          </div>
        )}

        {round.confirmedAt && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold">Confirmed · Students can see this schedule.</p>
            <Button variant="ghost" onClick={() => setShowHeldProjects((current) => !current)}>
              {showHeldProjects ? 'Hide held teams' : 'View held teams'}
            </Button>
            {showHeldProjects && (
              <p className="mt-3 text-sm text-[var(--color-text-muted)]">
                {round.heldProjectIds.length ? round.heldProjectIds.map((id) => teamsById.get(id)?.title || id).join(', ') : 'No teams are on hold.'}
              </p>
            )}
          </div>
        )}
      </DashboardPanel>

      <DashboardPanel>
        <div id="agenda-heading" />
        <SectionHeader title={draft ? 'Room agenda · Preview' : 'Room agenda'}
          description={draft ? 'Drag projects to swap. Changes are validated when saved.' : 'Drag between projects to swap, or onto a free slot to assign. Changes save immediately.'}
          action={<div className="flex flex-wrap gap-2">
            {!draft && !locked && <>
              <Button variant="outline" disabled={waiting} onClick={() => edit('add-room')}>+ Room</Button>
              <Button disabled={waiting} onClick={() => edit('add-panel')}>+ Add panel</Button>
            </>}
            {hasSchedule && !draft && (
              <Button variant="outline" onClick={() => void downloadMarkingPdf()} disabled={waiting}>
                {busy === 'download' ? <Loader2 className="animate-spin" size={16} /> : <Download size={16} />}
                Download marking PDF
              </Button>
            )}
          </div>}
        />
        {editor && !draft && !locked && (
          <form onSubmit={saveAgenda} className="mb-4 space-y-3 rounded-xl border border-[var(--color-border)] p-4 text-sm">
            <h3 className="font-bold">{editor === 'add-panel' ? 'New panel' : editor === 'add-room' ? 'New room' : `Move Panel ${panelNumberById.get(editor)} and its sessions`}</h3>
            {editor === 'add-panel' && <>
              <p>Choose {round.minimumPanelSize}–{round.targetPanelSize} available teachers. New teachers will join this round.</p>
              <div className="grid max-h-48 gap-2 overflow-auto sm:grid-cols-2 xl:grid-cols-3">
                {examiners.filter(person => !assigned.has(person.id)).map(person => (
                  <label key={person.id} className="flex items-center gap-2">
                    <input type="checkbox" className="accent-[var(--color-primary)]" checked={teacherIds.includes(person.id)}
                      disabled={teacherIds.length >= round.targetPanelSize && !teacherIds.includes(person.id)}
                      onChange={event => {
                        const ids = event.target.checked ? [...teacherIds, person.id] : teacherIds.filter(id => id !== person.id);
                        setTeacherIds(ids);
                        if (!ids.includes(adminId)) setAdminId(ids[0] || '');
                      }} />
                    {person.name} · {person.rollNo}
                  </label>
                ))}
              </div>
              <label className="grid gap-1">Panel admin
                <Select required value={adminId} onChange={event => setAdminId(event.target.value)}>
                  {teacherIds.map(id => <option key={id} value={id}>{names.get(id)}</option>)}
                </Select>
              </label>
            </>}
            <label className="grid gap-1">Room
              <StyledInput required maxLength={160} list={editor === 'add-room' ? undefined : 'agenda-rooms'}
                placeholder="Choose or type a room" value={roomName} onChange={event => setRoomName(event.target.value)} />
              <datalist id="agenda-rooms">{rooms.map(room => <option key={room} value={room} />)}</datalist>
            </label>
            <div className="flex gap-2">
              <Button type="submit" disabled={waiting || !roomName.trim() || (editor === 'add-panel' && teacherIds.length < round.minimumPanelSize)}>Save</Button>
              <Button variant="ghost" disabled={waiting} onClick={() => setEditor('')}>Cancel</Button>
            </div>
          </form>
        )}
        <div className="grid items-start gap-4 xl:grid-cols-[15rem_minmax(0,1fr)]">
          <aside className="min-w-0 space-y-3 rounded-xl bg-[var(--color-surface-muted)] p-3 xl:sticky xl:top-4">
            <h3 className="text-sm font-bold">Unscheduled · {draft ? unplacedTeams.length : pendingTeams.length}</h3>
            {draft ? <p className="text-sm">Save the draft to add sessions.</p> : !scheduleWindow ? (
              <p className="text-sm">Save an automatic schedule to enable assignment.</p>
            ) : <>
              <div className="max-h-64 space-y-2 overflow-auto">
                {pendingTeams.map(team => (
                  <div key={team.id} data-title={team.title} className="cursor-grab touch-none select-none break-words rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-sm font-semibold"
                    onPointerDown={event => !waiting && startAgendaDrag(event, target => {
                      if (target.dataset.next) void appendSession(team.id, target.dataset.next);
                    })}>{team.title}</div>
                ))}
              </div>
              <p className="text-xs text-[var(--color-text-muted)]">Add Sessions · Ends {formatLocalTime(scheduleWindow.endsAt)}</p>
              <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void appendSession(appendProjectId, appendPanelId); }}>
                <label className="min-w-0 w-full text-sm font-semibold">
                  Project
                  <Select id="agenda-project" className="mt-1 w-full" value={appendProjectId} disabled={busy !== null || isRoundSaving}
                    onChange={(event) => {
                      setAppendProjectId(event.target.value);
                      setAppendTime(Date.now());
                    }}
                  >
                    <option value="">Choose a project</option>
                    {unscheduledTeams.map((team) => <option key={team.id} value={team.id}>{team.title} ({team.members.map(({ rollNo }) => rollNo).join(', ')})</option>)}
                  </Select>
                </label>
                <label className="min-w-0 w-full text-sm font-semibold">
                  Panel and time
                  <Select className="mt-1 w-full" value={appendPanelId} disabled={busy !== null || isRoundSaving}
                    onFocus={() => setAppendTime(Date.now())}
                    onChange={(event) => setAppendPanelId(event.target.value)}
                  >
                    <option value="">Choose a panel</option>
                    {appendSlots.map(({ panel, startsAt, endsAt, fits }) => (
                      <optgroup key={panel.id} label={`Panel ${panelNumberById.get(panel.id)} - ${panel.locationLabel}`}>
                        <option value={panel.id} disabled={!fits}>
                          {fits ? `${formatLocalTime(new Date(startsAt).toISOString())} to ${formatLocalTime(new Date(endsAt).toISOString())}` : 'Full (past schedule end)'}
                        </option>
                      </optgroup>
                    ))}
                  </Select>
                </label>
                <Button type="submit" disabled={!canAppend || busy !== null || isRoundSaving}>
                  {busy === 'append' ? 'Adding...' : 'Add session'}
                </Button>
              </form>
            </>}
          </aside>
          <div className="min-w-0 space-y-3">
            {!groups.size && <p>Add a room or panel to start planning.</p>}
            {[...groups].map(([room, members]) => (
              <details open key={room} className="rounded-xl border border-[var(--color-border)]">
                <summary className="cursor-pointer break-words bg-[var(--color-surface-muted)] px-4 py-3 font-bold">
                  {room || 'Room pending'} <span className="ml-2 text-xs font-medium text-[var(--color-text-muted)]">{members.length} {members.length === 1 ? 'panel' : 'panels'}</span>
                </summary>
                {!members.length && !locked && <Button variant="ghost" disabled={waiting} onClick={() => edit('add-panel', room)}>+ Add panel</Button>}
                {members.map(panel => {
                  const slot = nextSlots.get(panel.id);
                  return (
                    <section key={panel.id} className="border-t border-[var(--color-border)] p-4">
                      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                        <strong>Panel {panelNumberById.get(panel.id)}</strong>
                        <span className="text-[var(--color-text-muted)]">{panel.examinerIds.map(id => names.get(id)).join(' · ')}</span>
                        {!draft && !locked && <Button className="ml-auto" variant="ghost" disabled={waiting} onClick={() => edit(panel.id, room)}>Change room</Button>}
                      </div>
                      <div data-lane className="flex items-stretch gap-3 overflow-x-auto pb-2">
                        {panelSessions.get(panel.id)?.map(schedule => (
                          <article key={schedule.id} data-slot={schedule.phase === 'scheduled' ? schedule.id : undefined}
                            data-title={teamsById.get(schedule.projectId)?.title}
                            onPointerDown={event => {
                              if (waiting || schedule.phase !== 'scheduled') return;
                              startAgendaDrag(event, target => {
                                if (target.dataset.slot) void swapPanels(schedule.id, target.dataset.slot);
                                if (target.dataset.next) void appendSession(schedule.projectId, target.dataset.next, schedule);
                              });
                            }}
                            className={`w-60 shrink-0 space-y-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-3 text-sm data-[over]:border-[var(--color-primary)] data-[over]:bg-[var(--color-primary-soft)] ${schedule.phase === 'scheduled' ? 'cursor-grab touch-none select-none hover:border-[var(--color-accent)]' : ''}`}>
                            <p className="flex items-center justify-between gap-1 text-xs font-semibold text-[var(--color-text-muted)]">
                              {formatLocalTime(schedule.scheduledAt)} – {clock.format(new Date(schedule.vivaEndsAt))}
                              {schedule.phase === 'scheduled' && <GripVertical aria-hidden size={16} />}
                            </p>
                            <p className="break-words font-bold">{teamsById.get(schedule.projectId)?.title || 'Unavailable team'}</p>
                            {schedule.phase === 'scheduled' ? <>
                              <div className="flex items-center gap-1">
                                <Select
                                  aria-label={`Swap panel for ${teamsById.get(schedule.projectId)?.title || 'this project'}`}
                                  className="w-full min-w-0 text-xs"
                                  value=""
                                  onFocus={() => setOpenSwapId(schedule.id)}
                                  onPointerDown={() => setOpenSwapId(schedule.id)}
                                  onBlur={() => setOpenSwapId(null)}
                                  onChange={(event) => {
                                    const value = event.target.value;
                                    if (value.startsWith('next:')) void appendSession(schedule.projectId, value.slice(5), schedule);
                                    else if (value) void swapPanels(schedule.id, value);
                                  }}
                                  disabled={waiting || (swappableSchedules.length < 2 && !nextSlots.size)}
                                >
                                  <option value="">Move or swap…</option>
                                  {openSwapId === schedule.id && appendSlots.map(({ panel, startsAt, fits }) => fits && (
                                    <option key={panel.id} value={`next:${panel.id}`}>Move · Panel {panelNumberById.get(panel.id)} · {formatLocalTime(new Date(startsAt).toISOString())}</option>
                                  ))}
                                  {openSwapId === schedule.id && [...swapTargetsByPanel]
                                    .map(([panelId, targets]) => (
                                      <optgroup key={panelId} label={`Panel ${panelNumberById.get(panelId) || '—'} - ${targets[0].locationLabel}`}>
                                        {targets.map((target) => (
                                          <option key={target.id} value={target.id}>
                                            {formatLocalTime(target.scheduledAt)}
                                          </option>
                                        ))}
                                      </optgroup>
                                    ))}
                                </Select>

                                {!draft && (
                                  <Button
                                    variant="ghost" className="px-2" title="Cancel session"
                                    aria-label={`Cancel session for ${teamsById.get(schedule.projectId)?.title || 'this project'}`}
                                    onClick={() => { setCancellingId(schedule.id); setCancellationReason(''); }}
                                    disabled={waiting}
                                  >
                                    <XCircle size={16} />
                                  </Button>
                                )}
                              </div>
                              {!draft && cancellingId === schedule.id && (
                                <div className="basis-full pt-1 min-w-0">
                                  <TextArea
                                    value={cancellationReason}
                                    maxLength={1000}
                                    onChange={(event) => setCancellationReason(event.target.value)}
                                    placeholder="Cancellation reason"
                                  />
                                  <div className="mt-2 flex flex-wrap justify-end gap-2">
                                    <Button variant="ghost" onClick={() => setCancellingId(null)}>
                                      Keep session
                                    </Button>
                                    <Button
                                      variant="danger"
                                      onClick={() => void cancel(schedule)}
                                      disabled={busy !== null || !cancellationReason.trim()}
                                    >
                                      Confirm cancellation
                                    </Button>
                                  </div>
                                </div>
                              )}
                            </> : <Badge variant="success">{schedule.phase}</Badge>}
                          </article>
                        ))}
                        {slot?.fits && (
                          <button type="button" data-next={panel.id} disabled={waiting}
                            className="w-48 shrink-0 rounded-xl border border-dashed border-[var(--color-border)] p-4 text-sm font-semibold text-[var(--color-primary)] hover:bg-[var(--color-surface-muted)] data-[over]:border-[var(--color-primary)] data-[over]:bg-[var(--color-primary-soft)]"
                            onClick={() => {
                              setAppendPanelId(panel.id);
                              document.getElementById('agenda-project')?.focus();
                            }}>
                            + Assign project<br />{formatLocalTime(new Date(slot.startsAt).toISOString())}
                          </button>
                        )}
                      </div>
                    </section>
                  );
                })}
              </details>
            ))}
            {roundSchedules.some(item => item.phase === 'cancelled') && <details>
              <summary className="cursor-pointer font-semibold">Cancelled sessions</summary>
              {roundSchedules.filter(item => item.phase === 'cancelled').map(item => (
                <p key={item.id} className="py-2 text-sm">{teamsById.get(item.projectId)?.title} · Panel {panelNumberById.get(item.panelId)} · {item.locationLabel} · {formatLocalTime(item.scheduledAt)} · {item.cancellationReason}</p>
              ))}
            </details>}
          </div>
        </div>
      </DashboardPanel>
    </div>
  );
}
