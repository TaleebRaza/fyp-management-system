'use client';

import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { CalendarCheck2, CalendarDays, Download, Loader2, XCircle } from 'lucide-react';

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

type BusyAction = 'preview' | 'apply' | 'confirm' | 'cancel' | 'swap' | 'append' | 'download' | null;

type VivaScheduleManagementProps = {
  round: VivaRoundDto;
  teams: VivaTeamOption[];
  panels: VivaPanelDto[];
  examiners: VivaExaminerOption[];
  schedules: VivaScheduleDto[];
  isRoundSaving: boolean;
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

function formatLocalTime(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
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
  const [busy, setBusy] = useState<BusyAction>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancellationReason, setCancellationReason] = useState('');
  const [showHeldProjects, setShowHeldProjects] = useState(false);
  const [openSwapId, setOpenSwapId] = useState<string | null>(null);
  const [appendProjectId, setAppendProjectId] = useState('');
  const [appendPanelId, setAppendPanelId] = useState('');
  const [appendTime, setAppendTime] = useState(Date.now);

  const roundTeams = useMemo(
    () => teams.filter((team) => round.projectIds.includes(team.id)),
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
  const { scheduleWindow } = round;
  const panelSessions = new Map<string, VivaScheduleDto[]>();
  for (const schedule of roundSchedules) {
    if (schedule.phase === 'cancelled') continue;
    const sessions = panelSessions.get(schedule.panelId) ?? [];
    sessions.push(schedule);
    panelSessions.set(schedule.panelId, sessions);
  }
  const appendSlots = scheduleWindow ? panels.filter(({ locationLabel }) => locationLabel).map((panel) => {
    const startsAt = getVivaAppendStart(scheduleWindow.startsAt, round.vivaDurationMinutes, panelSessions.get(panel.id) ?? [], appendTime);
    const endsAt = startsAt + round.vivaDurationMinutes * 60_000;
    return { panel, startsAt, endsAt, fits: endsAt <= Date.parse(scheduleWindow.endsAt) };
  }) : [];
  const appendSlot = appendSlots.find(({ panel }) => panel.id === appendPanelId);
  const canAppend = Boolean(appendSlot?.fits && unscheduledTeams.some(({ id }) => id === appendProjectId));
  const swappableSchedules = roundSchedules.filter(({ phase }) => phase === 'scheduled');
  const swapTargetsByPanel = new Map<string, VivaScheduleDto[]>();
  for (const schedule of swappableSchedules) {
    if (schedule.id === openSwapId) continue;
    const targets = swapTargetsByPanel.get(schedule.panelId) ?? [];
    targets.push(schedule);
    swapTargetsByPanel.set(schedule.panelId, targets);
  }
  const disabled = Boolean(round.confirmedAt) || isRoundSaving || busy !== null;
  const rooms = roomList(availability.rooms);
  const programs = [...new Set(roundTeams.map((team) => team.program).filter((program) => Object.hasOwn(PROGRAM_MAP, program)))].sort();
  const draftRoomChanges = draft?.panelRooms.filter(({ panelId, locationLabel }) => (
    panels.find((panel) => panel.id === panelId)?.locationLabel !== locationLabel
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

      const cancelled = isRecord(body) ? readSchedule(body.schedule) : null;
      if (!cancelled) throw new Error('Viva cancellation response was invalid.');

      onSaved([cancelled]);
      setCancellingId(null);
      setCancellationReason('');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to cancel the Viva session.');
    } finally {
      setBusy(null);
    }
  };

  const swapPanels = async (sourceId: string, targetId: string) => {
    if (sourceId === targetId || busy) return;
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
      const swapped = isRecord(body) && Array.isArray(body.schedules)
        ? body.schedules.map(readSchedule)
        : [];
      if (swapped.length !== 2 || !swapped.every((schedule): schedule is VivaScheduleDto => Boolean(schedule))) {
        throw new Error('Viva panel swap response was invalid.');
      }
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

  const appendSession = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAppend || !appendSlot || busy || isRoundSaving) return;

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
          projectId: appendProjectId,
          panelId: appendSlot.panel.id,
          scheduledAt: new Date(appendSlot.startsAt).toISOString(),
          locationLabel: appendSlot.panel.locationLabel,
        }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, fallback));
      const added = isRecord(body) ? readSchedule(body.schedule) : null;
      if (!added || !isRecord(body) || !isRecord(body.round)) throw new Error('Viva session response was invalid.');

      onSaved([added]);
      onRoundSaved(body.round as VivaRoundDto);
      setAppendProjectId('');
      setAppendPanelId('');
      setDraft(null);
      setMessage('Viva session added.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : fallback);
    } finally {
      setAppendTime(Date.now());
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <DashboardPanel>
        <SectionHeader
          title="Automatic Team Scheduling"
          description={round.confirmedAt
            ? 'This round is confirmed. Sessions are visible to students; unstarted Viva slots can still be swapped below.'
            : 'Choose one time window and the rooms that panels will keep for this schedule.'}
        />

        {error && <p role="alert" className="mb-4 rounded-xl bg-[var(--color-danger-soft)] px-4 py-3 text-sm font-semibold text-[var(--color-danger)]">{error}</p>}
        {message && <p role="status" className="mb-4 rounded-xl bg-[var(--color-success-soft)] px-4 py-3 text-sm font-semibold text-[var(--color-success)]">{message}</p>}

        {!round.confirmedAt && (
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
        )}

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
            <div className="max-h-[38rem] overflow-auto rounded-xl border border-[var(--color-border)]">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-[var(--color-surface-muted)]">
                  <tr>
                    <th className="px-4 py-3">Team</th>
                    <th className="whitespace-nowrap px-4 py-3">Panel</th>
                    <th className="whitespace-nowrap px-4 py-3">Date & Time</th>
                    <th className="whitespace-nowrap px-4 py-3">Room</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.scheduled.map((session) => (
                    <tr key={session.projectId} className="border-t border-[var(--color-border)]">
                      <td className="px-4 py-3 font-semibold">
                        {teamsById.get(session.projectId)?.title || 'Unavailable team'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        Panel {panelNumberById.get(session.panelId) || '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        {formatLocalTime(session.scheduledAt)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        {session.locationLabel}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
          <div className="mt-5 rounded-xl border border-[var(--color-border)] p-4">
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

      {(hasSchedule || scheduleWindow) && (
        <DashboardPanel>
          <SectionHeader title="Add Sessions" description={scheduleWindow
            ? `Append an unscheduled project to a panel. The schedule ends ${formatLocalTime(scheduleWindow.endsAt)}.`
            : 'The original availability window was not saved for this round.'}
          />
          {scheduleWindow && (unscheduledTeams.length === 0 ? (
            <p className="text-sm text-[var(--color-text-muted)]">No unscheduled projects are available.</p>
          ) : (
            <form className="flex flex-wrap items-end gap-3" onSubmit={appendSession}>
              <label className="min-w-52 flex-1 text-sm font-semibold">
                Project
                <Select className="mt-1 w-full" value={appendProjectId} disabled={busy !== null || isRoundSaving}
                  onChange={(event) => {
                    setAppendProjectId(event.target.value);
                    setAppendTime(Date.now());
                  }}
                >
                  <option value="">Choose a project</option>
                  {unscheduledTeams.map((team) => <option key={team.id} value={team.id}>{team.title} ({team.members.map(({ rollNo }) => rollNo).join(', ')})</option>)}
                </Select>
              </label>
              <label className="min-w-64 flex-1 text-sm font-semibold">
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
          ))}
        </DashboardPanel>
      )}

      <DashboardPanel>
        <SectionHeader
          title="Scheduled sessions"
          description="Choose a panel, room, and time from a project’s dropdown to swap the two Viva slots."
          action={hasSchedule && (
            <Button variant="outline" onClick={() => void downloadMarkingPdf()} disabled={busy !== null}>
              {busy === 'download' ? <Loader2 className="animate-spin" size={16} /> : <Download size={16} />}
              {busy === 'download' ? 'Preparing PDF...' : 'Download marking PDF'}
            </Button>
          )}
        />
        <div className="max-h-[38rem] overflow-auto rounded-xl border border-[var(--color-border)]">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[var(--color-surface-muted)]">
              <tr>
                <th className="px-4 py-3">Team</th>
                <th className="whitespace-nowrap px-4 py-3">Panel</th>
                <th className="whitespace-nowrap px-4 py-3">Date & Time</th>
                <th className="whitespace-nowrap px-4 py-3">Room</th>
                <th className="whitespace-nowrap px-4 py-3">Status</th>
                <th className="whitespace-nowrap px-4 py-3">Action</th>
              </tr>
            </thead>

            <tbody>
              {roundSchedules.map((schedule) => (
                <tr key={schedule.id} className="border-t border-[var(--color-border)]">
                  <td className="px-4 py-3 font-semibold">
                    {teamsById.get(schedule.projectId)?.title || 'Unavailable team'}
                  </td>

                  <td className="whitespace-nowrap px-4 py-3">
                    {schedule.phase === 'scheduled' ? (
                      <Select
                        aria-label={`Swap panel for ${teamsById.get(schedule.projectId)?.title || 'this project'}`}
                        className="min-w-32"
                        value=""
                        onFocus={() => setOpenSwapId(schedule.id)}
                        onPointerDown={() => setOpenSwapId(schedule.id)}
                        onBlur={() => setOpenSwapId(null)}
                        onChange={(event) => {
                          if (event.target.value) void swapPanels(schedule.id, event.target.value);
                        }}
                        disabled={busy !== null || swappableSchedules.length < 2}
                      >
                        <option value="">Panel {panelNumberById.get(schedule.panelId) || '—'}</option>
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
                    ) : `Panel ${panelNumberById.get(schedule.panelId) || '—'}`}
                  </td>

                  <td className="whitespace-nowrap px-4 py-3">
                    {formatLocalTime(schedule.scheduledAt)} to{' '}
                    {formatLocalTime(schedule.vivaEndsAt)}
                  </td>

                  <td className="whitespace-nowrap px-4 py-3">
                    {schedule.locationLabel}
                  </td>

                  <td className="whitespace-nowrap px-4 py-3">
                    <Badge variant={schedule.phase === 'cancelled' ? 'warning' : 'success'}>
                      {schedule.phase}
                    </Badge>
                  </td>

                  <td className="px-4 py-3">
                    {schedule.phase === 'scheduled' && (
                      <div className="flex flex-wrap items-start gap-2">
                        <Button
                          variant="danger"
                          onClick={() => setCancellingId(schedule.id)}
                          disabled={busy !== null}
                        >
                          <XCircle size={16} />
                          Cancel
                        </Button>

                        {cancellingId === schedule.id && (
                          <div className="basis-full pt-1 min-w-72">
                            <TextArea
                              value={cancellationReason}
                              maxLength={1000}
                              onChange={(event) => setCancellationReason(event.target.value)}
                              placeholder="Cancellation reason"
                            />
                            <div className="mt-2 flex justify-end gap-2">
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
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </DashboardPanel>
    </div>
  );
}
