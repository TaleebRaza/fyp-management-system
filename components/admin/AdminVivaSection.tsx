'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Loader2, Plus, RotateCcw, Trash2 } from 'lucide-react';

import { PROGRAM_MAP } from '../../config/appSettings';
import type {
  VivaExaminerOption,
  VivaRoundDto,
  VivaTeamOption,
} from '../../lib/vivaRoundAdmin';
import type { VivaPanelDto } from '../../lib/vivaPanelAdmin';
import type { VivaScheduleDto } from '../../lib/vivaScheduling';
import { selectTeamsByProgramQuota } from '../../lib/vivaTeamSelection';
import { Button, DashboardPanel, Dialog, SectionHeader, Select, StyledInput } from '../ui';
import VivaPanelManagement from './VivaPanelManagement';
import VivaScheduleManagement from './VivaScheduleManagement';

type VivaRoundDraft = {
  name: string;
  targetPanelSize: number;
  minimumPanelSize: number;
  vivaDurationMinutes: number;
  projectIds: string[];
  examinerIds: string[];
};

type VivaWorkspaceSection = 'setup' | 'panels' | 'schedule';

const VIVA_WORKSPACE_SECTIONS: Array<{
  id: VivaWorkspaceSection;
  label: string;
  requiresRound: boolean;
}> = [
  { id: 'setup', label: 'Round setup', requiresRound: false },
  { id: 'panels', label: 'Panels', requiresRound: true },
  { id: 'schedule', label: 'Schedule', requiresRound: true },
];

type VivaConfigurationResponse = {
  rounds: VivaRoundDto[];
  teams: VivaTeamOption[];
  examiners: VivaExaminerOption[];
  panels: VivaPanelDto[];
  schedules: VivaScheduleDto[];
};

const EMPTY_DRAFT: VivaRoundDraft = {
  name: '',
  targetPanelSize: 3,
  minimumPanelSize: 2,
  vivaDurationMinutes: 30,
  projectIds: [],
  examinerIds: [],
};

const PROGRAM_CODES = Object.keys(PROGRAM_MAP);
const EMPTY_PROGRAM_QUOTAS = Object.fromEntries(PROGRAM_CODES.map((program) => [program, 0]));

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readPanelRevision(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readRound(value: unknown): VivaRoundDto | null {
  if (!isRecord(value)) return null;

  const projectIds = stringList(value.projectIds);
  const examinerIds = stringList(value.examinerIds);
  const targetPanelSize = readNumber(value.targetPanelSize);
  const minimumPanelSize = readNumber(value.minimumPanelSize);
  const vivaDurationMinutes = readNumber(value.vivaDurationMinutes);
  const panelRevision = readPanelRevision(value.panelRevision);

  if (
    typeof value.id !== 'string'
    || typeof value.name !== 'string'
    || panelRevision === null
    || !projectIds
    || !examinerIds
    || targetPanelSize === null
    || minimumPanelSize === null
    || vivaDurationMinutes === null
    || !Array.isArray(value.heldProjectIds) || !value.heldProjectIds.every((id) => typeof id === 'string')
    || (value.confirmedAt !== null && typeof value.confirmedAt !== 'string')
    || (value.frozenAt !== null && typeof value.frozenAt !== 'string')
    || (value.createdAt !== null && typeof value.createdAt !== 'string')
    || (value.updatedAt !== null && typeof value.updatedAt !== 'string')
  ) {
    return null;
  }

  return {
    id: value.id,
    name: value.name,
    targetPanelSize,
    minimumPanelSize,
    vivaDurationMinutes,
    projectIds,
    examinerIds,
    panelRevision,
    scheduleRooms: stringList(value.scheduleRooms) ?? undefined,
    scheduleWindow: isRecord(value.scheduleWindow)
      && typeof value.scheduleWindow.startsAt === 'string' && typeof value.scheduleWindow.endsAt === 'string'
      ? { startsAt: value.scheduleWindow.startsAt, endsAt: value.scheduleWindow.endsAt }
      : undefined,
    heldProjectIds: value.heldProjectIds,
    confirmedAt: value.confirmedAt,
    frozenAt: value.frozenAt,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function readTeam(value: unknown): VivaTeamOption | null {
  if (
    !isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.title !== 'string'
    || typeof value.program !== 'string'
    || !Array.isArray(value.members)
  ) {
    return null;
  }

  const members = value.members.flatMap((member) => {
    if (
      !isRecord(member)
      || typeof member.id !== 'string'
      || typeof member.name !== 'string'
      || typeof member.rollNo !== 'string'
    ) {
      return [];
    }
    return [{ id: member.id, name: member.name, rollNo: member.rollNo }];
  });

  return members.length === value.members.length
    ? { id: value.id, title: value.title, program: value.program, members }
    : null;
}

function readExaminer(value: unknown): VivaExaminerOption | null {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && typeof value.rollNo === 'string'
    ? { id: value.id, name: value.name, rollNo: value.rollNo }
    : null;
}

function readPanel(value: unknown): VivaPanelDto | null {
  if (!isRecord(value) || !Array.isArray(value.examinerIds)) return null;

  if (
    typeof value.id !== 'string'
    || typeof value.roundId !== 'string'
    || typeof value.panelAdminId !== 'string'
    || typeof value.locationLabel !== 'string'
    || !value.examinerIds.every((examinerId) => typeof examinerId === 'string')
  ) {
    return null;
  }

  return {
    id: value.id,
    roundId: value.roundId,
    examinerIds: value.examinerIds,
    panelAdminId: value.panelAdminId,
    locationLabel: value.locationLabel,
  };
}

function readSchedule(value: unknown): VivaScheduleDto | null {
  if (!isRecord(value)) return null;

  const version = typeof value.version === 'number' && Number.isSafeInteger(value.version) && value.version >= 0
    ? value.version
    : null;

  if (
    typeof value.id !== 'string'
    || typeof value.roundId !== 'string'
    || typeof value.panelId !== 'string'
    || typeof value.projectId !== 'string'
    || typeof value.scheduledAt !== 'string'
    || typeof value.vivaEndsAt !== 'string'
    || typeof value.locationLabel !== 'string'
    || (value.phase !== 'scheduled' && value.phase !== 'running' && value.phase !== 'completed' && value.phase !== 'cancelled')
    || typeof value.cancellationReason !== 'string'
    || version === null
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
    version,
    phase: value.phase,
    cancellationReason: value.cancellationReason,
  };
}

function readList<T>(value: unknown, readItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;

  const items: T[] = [];
  for (const item of value) {
    const parsed = readItem(item);
    if (!parsed) return null;
    items.push(parsed);
  }
  return items;
}

function readConfiguration(value: unknown): VivaConfigurationResponse | null {
  if (!isRecord(value)) {
    return null;
  }

  const rounds = readList(value.rounds, readRound);
  const teams = readList(value.teams, readTeam);
  const examiners = readList(value.examiners, readExaminer);
  const panels = readList(value.panels, readPanel);
  const schedules = readList(value.schedules, readSchedule);
  return rounds && teams && examiners && panels && schedules
    ? { rounds, teams, examiners, panels, schedules }
    : null;
}

function readError(value: unknown, fallback: string) {
  return isRecord(value) && typeof value.error === 'string' && value.error.trim()
    ? value.error
    : fallback;
}

function toDraft(round: VivaRoundDto): VivaRoundDraft {
  return {
    name: round.name,
    targetPanelSize: round.targetPanelSize,
    minimumPanelSize: round.minimumPanelSize,
    vivaDurationMinutes: round.vivaDurationMinutes,
    projectIds: round.projectIds,
    examinerIds: round.examinerIds,
  };
}

function toggleSelection(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((selectedId) => selectedId !== id) : [...ids, id];
}

export default function AdminVivaSection() {
  const [rounds, setRounds] = useState<VivaRoundDto[]>([]);
  const [teams, setTeams] = useState<VivaTeamOption[]>([]);
  const [examiners, setExaminers] = useState<VivaExaminerOption[]>([]);
  const [panels, setPanels] = useState<VivaPanelDto[]>([]);
  const [schedules, setSchedules] = useState<VivaScheduleDto[]>([]);
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(null);
  const [activeWorkspaceSection, setActiveWorkspaceSection] = useState<VivaWorkspaceSection>('setup');
  const [draft, setDraft] = useState<VivaRoundDraft>(EMPTY_DRAFT);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isResetDialogOpen, setIsResetDialogOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [error, setError] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const [teamProgramFilter, setTeamProgramFilter] = useState('all');
  const [programQuotas, setProgramQuotas] = useState<Record<string, number>>(EMPTY_PROGRAM_QUOTAS);
  const [quotaShortages, setQuotaShortages] = useState<Array<{ program: string; requested: number; selected: number; missing: number }>>([]);

  const selectedRound = useMemo(
    () => rounds.find((round) => round.id === selectedRoundId) || null,
    [rounds, selectedRoundId]
  );
  const isFrozen = Boolean(selectedRound?.frozenAt || selectedRound?.confirmedAt);
  const filteredTeams = useMemo(
    () => teamProgramFilter === 'all'
      ? teams
      : teams.filter((team) => team.program === (teamProgramFilter === 'unknown' ? '' : teamProgramFilter)),
    [teamProgramFilter, teams]
  );

  const loadConfiguration = useCallback(async (signal?: AbortSignal, includeCatalogue = false, reconcileRoundId?: string) => {
    setIsLoading(true);
    setError('');

    try {
      const response = reconcileRoundId
        ? await fetch('/api/admin/viva', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'reconcile-missing-projects', roundId: reconcileRoundId }),
          signal,
        })
        : await fetch(`/api/admin/viva?catalogue=${includeCatalogue ? '1' : '0'}`, { cache: 'no-store', signal });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, 'Unable to load Viva configuration.'));

      const data = readConfiguration(body);
      if (!data) throw new Error('Viva configuration response was invalid.');
      if (signal?.aborted) return;

      setRounds(data.rounds);
      // Retain the setup catalogue while replacing any refreshed operational records.
      setTeams((current) => includeCatalogue ? data.teams : [
        ...new Map([...current, ...data.teams].map((team) => [team.id, team])).values(),
      ]);
      setExaminers((current) => includeCatalogue ? data.examiners : [
        ...new Map([...current, ...data.examiners].map((examiner) => [examiner.id, examiner])).values(),
      ]);
      setPanels(data.panels);
      setSchedules(data.schedules);
    } catch (requestError) {
      if (signal?.aborted) return;
      setError(requestError instanceof Error ? requestError.message : 'Unable to load Viva configuration.');
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadConfiguration(controller.signal, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadConfiguration]);

  const startNewRound = () => {
    setSelectedRoundId(null);
    setActiveWorkspaceSection('setup');
    setDraft(EMPTY_DRAFT);
    setIsDeleteDialogOpen(false);
    setError('');
    setSavedMessage('');
    setQuotaShortages([]);
  };

  const openRound = (round: VivaRoundDto) => {
    setSelectedRoundId(round.id);
    setActiveWorkspaceSection('setup');
    setDraft({ ...toDraft(round), projectIds: round.projectIds.filter((id) => teams.some((team) => team.id === id)) });
    setIsDeleteDialogOpen(false);
    setError('');
    setSavedMessage('');
    setQuotaShortages([]);
  };

  const applyProgramQuotas = () => {
    const result = selectTeamsByProgramQuota(teams, programQuotas);
    setDraft((current) => ({ ...current, projectIds: result.selectedIds }));
    setQuotaShortages(result.shortages);
  };

  const saveRound = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isFrozen || isSaving) return;

    setIsSaving(true);
    setError('');
    setSavedMessage('');

    try {
      const response = await fetch('/api/admin/viva', {
        method: selectedRoundId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, ...(selectedRoundId ? { roundId: selectedRoundId } : {}) }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, 'Unable to save the Viva round.'));
      if (!isRecord(body)) throw new Error('Viva round response was invalid.');

      const savedRound = readRound(body.round);
      if (!savedRound) throw new Error('Viva round response was invalid.');

      setRounds((current) => {
        return selectedRoundId
          ? current.map((round) => round.id === savedRound.id ? savedRound : round)
          : [savedRound, ...current];
      });
      setSelectedRoundId(savedRound.id);
      setDraft(toDraft(savedRound));
      setSavedMessage(selectedRoundId ? 'Viva round updated.' : 'Viva round created.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to save the Viva round.');
    } finally {
      setIsSaving(false);
    }
  };

  const resetProjects = async () => {
    if (!selectedRound || isSaving) return;
    setIsSaving(true);
    setError('');
    try {
      const response = await fetch('/api/admin/viva', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset-projects', roundId: selectedRound.id }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, 'Unable to reset projects.'));
      setIsResetDialogOpen(false);
      setDraft((current) => ({ ...current, projectIds: [] }));
      await loadConfiguration(undefined, true);
      setSavedMessage('Projects reset to proposal stage. Viva records and documents removed.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to reset projects.');
    } finally {
      setIsSaving(false);
    }
  };

  const deleteRound = async () => {
    if (!selectedRound || selectedRound.frozenAt || isSaving) return;

    setIsSaving(true);
    setError('');
    setSavedMessage('');
    try {
      const response = await fetch(`/api/admin/viva?roundId=${encodeURIComponent(selectedRound.id)}`, {
        method: 'DELETE',
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(readError(body, 'Unable to delete the Viva round.'));

      setRounds((current) => current.filter((round) => round.id !== selectedRound.id));
      setPanels((current) => current.filter((panel) => panel.roundId !== selectedRound.id));
      setSchedules((current) => current.filter((schedule) => schedule.roundId !== selectedRound.id));
      setSelectedRoundId(null);
      setActiveWorkspaceSection('setup');
      setDraft(EMPTY_DRAFT);
      setIsDeleteDialogOpen(false);
      setSavedMessage('Viva round deleted.');
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to delete the Viva round.');
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-[24rem] items-center justify-center text-sm font-bold text-[var(--color-text-muted)]">
        Loading Viva configuration...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <DashboardPanel className="p-3 sm:p-4">
        <nav className="flex gap-2 overflow-x-auto" aria-label="Viva management sections">
          <label className="sr-only" htmlFor="viva-round-selector">Selected Viva round</label>
          <select
            id="viva-round-selector"
            value={selectedRoundId || ''}
            disabled={isSaving}
            onChange={(event) => {
              const nextRound = rounds.find((round) => round.id === event.target.value);
              if (nextRound) openRound(nextRound);
              else startNewRound();
            }}
            className="min-h-10 max-w-56 shrink-0 cursor-pointer rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm font-bold text-[var(--color-text)] outline-none transition-colors focus:border-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-55"
          >
            <option value="">New Viva Round</option>
            {rounds.map((round) => (
              <option key={round.id} value={round.id}>{round.name}</option>
            ))}
          </select>
          <Button variant="outline" className="min-h-10 shrink-0 px-3" onClick={() => void loadConfiguration(
            undefined, activeWorkspaceSection !== 'panels', activeWorkspaceSection === 'schedule' ? selectedRound?.id : undefined
          )} disabled={isSaving}><RotateCcw size={16} />Refresh</Button>
          <Button variant="outline" className="min-h-10 shrink-0 px-3" onClick={startNewRound} disabled={isSaving}>
            <Plus size={16} />New
          </Button>
          {selectedRound && <Button variant="danger" disabled={isSaving || selectedRound.projectIds.length === 0} onClick={() => setIsResetDialogOpen(true)}>Reset Projects</Button>}
          {VIVA_WORKSPACE_SECTIONS.map((section) => {
            const isActive = activeWorkspaceSection === section.id;
            const isAvailable = !section.requiresRound || Boolean(selectedRound);

            return (
              <button
                key={section.id}
                type="button"
                onClick={() => {
                  setActiveWorkspaceSection(section.id);
                  if (!isActive && section.id === 'schedule' && selectedRound) void loadConfiguration(undefined, true, selectedRound.id);
                }}
                disabled={!isAvailable}
                aria-current={isActive ? 'page' : undefined}
                className={`min-h-10 shrink-0 rounded-xl px-3 py-2 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                  isActive
                    ? 'bg-[var(--color-primary)] text-white'
                    : 'bg-[var(--color-surface-muted)] text-[var(--color-text-muted)] hover:bg-[var(--color-accent-soft)] hover:text-[var(--color-text)]'
                }`}
              >
                {section.label}
              </button>
            );
          })}
        </nav>
      </DashboardPanel>

      {error && <p role="alert" className="mb-4 rounded-xl bg-[var(--color-danger-soft)] px-4 py-3 text-sm font-semibold text-[var(--color-danger)]">{error}</p>}

      {activeWorkspaceSection === 'setup' && (
      <form onSubmit={saveRound} className="space-y-6" aria-busy={isSaving}>
        <DashboardPanel className="p-4 sm:p-5">
          <SectionHeader
            title={selectedRound ? `Configure ${selectedRound.name}` : 'New Viva Round'}
            description={
              isFrozen
                ? 'This round has started, so its setup is now locked.'
                : 'Choose the teams and active teachers who will take part in this round.'
            }
            action={
              selectedRound ? (
                <span className="flex flex-wrap gap-2">
                  <Button variant="danger" onClick={() => setIsDeleteDialogOpen(true)} disabled={Boolean(selectedRound.frozenAt) || isSaving}>
                    <Trash2 size={16} />Delete Round
                  </Button>
                  <Button variant="ghost" onClick={startNewRound} disabled={isSaving}>
                    <RotateCcw size={16} />Start New
                  </Button>
                </span>
              ) : undefined
            }
          />

          {savedMessage && <p role="status" className="mb-4 rounded-xl bg-[var(--color-success-soft)] px-4 py-3 text-sm font-semibold text-[var(--color-success)]">{savedMessage}</p>}

          <fieldset disabled={isFrozen || isSaving} className="grid gap-4 md:grid-cols-[minmax(0,2fr)_repeat(3,minmax(7rem,1fr))] disabled:opacity-65">
            <div className="md:col-span-1">
              <label htmlFor="viva-round-name" className="mb-2 block text-sm font-bold text-[var(--color-text)]">Round name</label>
              <StyledInput id="viva-round-name" value={draft.name} maxLength={120} required placeholder="For example, Fall 2026 Viva" onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} />
            </div>

            {([
              ['targetPanelSize', 'Target panel size', 2],
              ['minimumPanelSize', 'Minimum panel size', 2],
              ['vivaDurationMinutes', 'Viva minutes', 1],
            ] as const).map(([field, label, minimum]) => (
              <div key={field}>
                <label htmlFor={`viva-${field}`} className="mb-2 block text-sm font-bold text-[var(--color-text)]">{label}</label>
                <StyledInput id={`viva-${field}`} type="number" min={minimum} step={1} required value={draft[field]} onChange={(event) => setDraft((current) => ({ ...current, [field]: Number(event.target.value) }))} />
              </div>
            ))}
          </fieldset>
        </DashboardPanel>

        <div className="grid gap-6 xl:grid-cols-2">
          <SelectionPanel
            title="Participating Teams"
            description="Choose the project teams included in this Viva round."
            items={filteredTeams}
            selectedIds={draft.projectIds}
            disabled={isFrozen || isSaving}
            onToggle={(id) => setDraft((current) => ({ ...current, projectIds: toggleSelection(current.projectIds, id) }))}
            onSelectAll={() => setDraft((current) => ({
              ...current,
              projectIds: [...new Set([...current.projectIds, ...filteredTeams.map((team) => team.id)])],
            }))}
            onClear={() => setDraft((current) => ({
              ...current,
              projectIds: current.projectIds.filter((id) => !filteredTeams.some((team) => team.id === id)),
            }))}
            controls={(
              <div className="mb-4 space-y-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-4">
                <label className="grid gap-2 text-sm font-bold text-[var(--color-text)]">
                  Filter teams by program
                  <Select value={teamProgramFilter} onChange={(event) => setTeamProgramFilter(event.target.value)} disabled={isFrozen || isSaving}>
                    <option value="all">All programs</option>
                    {PROGRAM_CODES.map((program) => <option key={program} value={program}>{program}</option>)}
                    <option value="unknown">Unknown program</option>
                  </Select>
                </label>
                <fieldset disabled={isFrozen || isSaving}>
                  <legend className="text-sm font-bold text-[var(--color-text)]">Random team requirements</legend>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {PROGRAM_CODES.map((program) => (
                      <label key={program} className="grid gap-1 text-xs font-semibold text-[var(--color-text-muted)]">
                        {program}
                        <StyledInput
                          type="number"
                          min={0}
                          step={1}
                          value={programQuotas[program] || 0}
                          onChange={(event) => setProgramQuotas((current) => ({
                            ...current,
                            [program]: Math.max(0, Math.floor(Number(event.target.value) || 0)),
                          }))}
                        />
                      </label>
                    ))}
                  </div>
                  <Button className="mt-3" variant="outline" onClick={applyProgramQuotas}>Apply requirements</Button>
                </fieldset>
                {quotaShortages.length > 0 && (
                  <div role="status" className="rounded-lg bg-[var(--color-warning-soft)] p-3 text-xs font-semibold text-[var(--color-text)]">
                    {quotaShortages.map((shortage) => (
                      <p key={shortage.program}>{shortage.program}: requested {shortage.requested}, selected {shortage.selected}, missing {shortage.missing}.</p>
                    ))}
                  </div>
                )}
              </div>
            )}
            renderItem={(team) => (
              <>
                <span className="block font-bold text-[var(--color-text)]">{team.title}</span>
                <span className="mt-1 block text-xs leading-5 text-[var(--color-text-muted)]">{team.program || 'Unknown'} · {team.members.map((member) => `${member.name}${member.rollNo ? ` (${member.rollNo})` : ''}`).join(', ')}</span>
              </>
            )}
          />
          <SelectionPanel
            title="Active Teachers"
            description="Choose the supervisors available to examine teams in this round."
            fillList
            items={examiners}
            selectedIds={draft.examinerIds}
            disabled={isFrozen || isSaving}
            onToggle={(id) => setDraft((current) => ({ ...current, examinerIds: toggleSelection(current.examinerIds, id) }))}
            onSelectAll={() => setDraft((current) => ({ ...current, examinerIds: examiners.map((examiner) => examiner.id) }))}
            onClear={() => setDraft((current) => ({ ...current, examinerIds: [] }))}
            renderItem={(examiner) => (
              <>
                <span className="block font-bold text-[var(--color-text)]">{examiner.name}</span>
                {examiner.rollNo && <span className="mt-1 block text-xs text-[var(--color-text-muted)]">{examiner.rollNo}</span>}
              </>
            )}
          />
        </div>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <Button variant="outline" disabled={isSaving} onClick={() => void loadConfiguration(undefined, true)}>Reload</Button>
          {!isFrozen && <Button type="submit" disabled={isSaving}>{isSaving ? <Loader2 className="animate-spin" size={16} /> : null}{isSaving ? 'Saving...' : selectedRound ? 'Save Changes' : 'Create Viva Round'}</Button>}
        </div>
      </form>
      )}

      {selectedRound && activeWorkspaceSection === 'panels' && (
        <VivaPanelManagement
          key={`${selectedRound.id}:${selectedRound.panelRevision}`}
          round={selectedRound}
          examiners={examiners}
          panels={panels.filter((panel) => panel.roundId === selectedRound.id)}
          hasScheduledSessions={schedules.some((schedule) => schedule.roundId === selectedRound.id)}
          isRoundSaving={isSaving}
          onSaved={(savedPanels, panelRevision) => {
            setPanels((current) => [
              ...current.filter((panel) => panel.roundId !== selectedRound.id),
              ...savedPanels,
            ]);
            setRounds((current) => current.map((round) => (
              round.id === selectedRound.id ? { ...round, panelRevision } : round
            )));
          }}
          onReload={loadConfiguration}
        />
      )}
      {selectedRound && activeWorkspaceSection === 'schedule' && (
        <VivaScheduleManagement
          key={selectedRound.id}
          round={selectedRound}
          teams={teams}
          panels={panels.filter((panel) => panel.roundId === selectedRound.id)}
          examiners={examiners}
          schedules={schedules}
          isRoundSaving={isSaving}
          onAgendaChange={(locationLabel, value) => {
            const panel = readPanel(value);
            const scheduleRooms = [...new Set([...(selectedRound.scheduleRooms ?? []), locationLabel])];
            const examinerIds = [...new Set([...selectedRound.examinerIds, ...(panel?.examinerIds ?? [])])];
            const updated = { ...selectedRound, scheduleRooms, examinerIds, panelRevision: selectedRound.panelRevision + 1 };
            setRounds(current => current.map(round => round.id === updated.id ? updated : round));
            setDraft(toDraft(updated));
            if (!panel) return;
            setPanels(current => current.some(item => item.id === panel.id)
              ? current.map(item => item.id === panel.id ? panel : item) : [...current, panel]);
            setSchedules(current => current.map(item => item.panelId === panel.id && item.phase === 'scheduled'
              ? { ...item, locationLabel, version: item.version + 1 } : item));
          }}
          onSaved={(savedSchedules, panelRooms, settings) => {
            if (settings) {
              setRounds((current) => current.map((round) => round.id === selectedRound.id ? { ...round, ...settings } : round));
            }
            const savedIds = new Set(savedSchedules.map(({ id }) => id));
            setSchedules((current) => [
              ...current.filter((schedule) => !savedIds.has(schedule.id)),
              ...savedSchedules,
            ].sort((first, second) => first.scheduledAt.localeCompare(second.scheduledAt)));
            if (panelRooms) {
              const roomsByPanelId = new Map(panelRooms.map(({ panelId, locationLabel }) => [panelId, locationLabel]));
              setPanels((current) => current.map((panel) => {
                const locationLabel = roomsByPanelId.get(panel.id);
                return locationLabel ? { ...panel, locationLabel } : panel;
              }));
            }
          }}
          onRoundSaved={(savedRound) => {
            setRounds((current) => current.map((round) => round.id === savedRound.id ? savedRound : round));
            setDraft(toDraft(savedRound));
          }}
        />
      )}
      <Dialog open={isResetDialogOpen} onClose={() => setIsResetDialogOpen(false)} closeDisabled={isSaving}
        title="Reset this round's projects?" size="sm"
        description={`${selectedRound?.projectIds.length || 0} teams in ${selectedRound?.name || 'this round'}`}
        footer={<><Button variant="outline" disabled={isSaving} onClick={() => setIsResetDialogOpen(false)}>Cancel</Button><Button variant="danger" disabled={isSaving} onClick={() => void resetProjects()}>{isSaving ? 'Resetting...' : 'Reset Projects'}</Button></>}
      >
        <p className="text-sm leading-6">This returns every participating team to proposal stage and permanently removes their Viva marks, sessions and session history across all rounds, project ratings, and uploaded project documents. Team membership, supervisors, project details, messages and voice notes are kept. Teams are removed from existing Viva rounds. This cannot be undone.</p>
      </Dialog>
      <Dialog
        open={isDeleteDialogOpen}
        onClose={() => setIsDeleteDialogOpen(false)}
        closeDisabled={isSaving}
        title="Delete Viva round?"
        description={selectedRound ? `Delete “${selectedRound.name}” permanently.` : undefined}
        size="sm"
        footer={(
          <>
            <Button variant="outline" onClick={() => setIsDeleteDialogOpen(false)} disabled={isSaving}>Keep Round</Button>
            <Button variant="danger" onClick={() => void deleteRound()} disabled={isSaving}>
              {isSaving ? <Loader2 className="animate-spin" size={16} /> : <Trash2 size={16} />}
              {isSaving ? 'Deleting...' : 'Delete Round'}
            </Button>
          </>
        )}
      >
        <p className="rounded-xl border border-[var(--color-danger)]/25 bg-[var(--color-danger-soft)] p-4 text-sm leading-6 text-[var(--color-text)]">
          This removes the round, its panels, scheduled sessions, and Viva audit records. This cannot be undone.
        </p>
      </Dialog>
    </div>
  );
}

function SelectionPanel<T extends { id: string }>({
  title,
  description,
  items,
  selectedIds,
  disabled,
  onToggle,
  onSelectAll,
  onClear,
  additionalAction,
  controls,
  fillList,
  renderItem,
}: {
  title: string;
  description: string;
  items: T[];
  selectedIds: string[];
  disabled: boolean;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
  additionalAction?: ReactNode;
  controls?: ReactNode;
  fillList?: boolean;
  renderItem: (item: T) => ReactNode;
}) {
  return (
    <DashboardPanel className={fillList ? 'xl:flex xl:flex-col xl:[contain:size]' : undefined}>
      <SectionHeader
        title={title}
        description={`${description} ${selectedIds.length} selected.`}
        action={
          <span className="flex gap-2">
            <Button variant="ghost" disabled={disabled || items.length === 0} onClick={onSelectAll}>All</Button>
            <Button variant="ghost" disabled={disabled || selectedIds.length === 0} onClick={onClear}>Clear</Button>
            {additionalAction}
          </span>
        }
      />
      {controls}
      {items.length === 0 ? (
        <p className="text-sm leading-6 text-[var(--color-text-muted)]">No eligible {title.toLowerCase()} are available.</p>
      ) : (
        <div className={`max-h-80 space-y-2 overflow-y-auto pr-1 ${fillList ? 'xl:min-h-0 xl:max-h-none xl:flex-1' : ''}`}>
          {items.map((item) => {
            const inputId = `${title.toLowerCase().replaceAll(' ', '-')}-${item.id}`;
            return (
              <label key={item.id} htmlFor={inputId} className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3 transition-colors hover:bg-[var(--color-surface-muted)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--color-accent)]">
                <input id={inputId} type="checkbox" className="mt-1 h-4 w-4 accent-[var(--color-primary)]" checked={selectedIds.includes(item.id)} disabled={disabled} onChange={() => onToggle(item.id)} />
                <span className="min-w-0 flex-1">{renderItem(item)}</span>
              </label>
            );
          })}
        </div>
      )}
    </DashboardPanel>
  );
}
