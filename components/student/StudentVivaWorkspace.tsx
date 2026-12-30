import { useEffect, useState } from 'react';
import { CalendarClock, ClipboardCheck, MapPin, UsersRound } from 'lucide-react';

import type { VivaStudentResultDto } from '../../lib/vivaResults';
import type { VivaStudentSessionDto } from '../../lib/vivaScheduling';
import { Badge, DashboardPanel, EmptyState, SectionHeader } from '../ui';
import StudentVivaResults from './StudentVivaResults';

export default function StudentVivaWorkspace({
  results,
  sessions: initialSessions,
}: {
  results: VivaStudentResultDto[];
  sessions: VivaStudentSessionDto[];
}) {
  const [sessions, setSessions] = useState(initialSessions);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const response = await fetch('/api/dashboard/student?scope=viva', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) {
          if ([401, 403].includes(response.status)) setSessions([]);
          return;
        }
        const data = await response.json();
        if (!controller.signal.aborted) setSessions(data.vivaSessions ?? []);
      } catch {
        // Keep the last schedule during a network outage and retry on the next tick.
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  const formatLocal = (value: string) => {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date) : 'Unavailable';
  };
  const cancelled = sessions.filter(({ phase }) => phase === 'cancelled');
  const active = sessions.filter(({ phase }) => phase !== 'cancelled')
    .sort((a, b) => Number(a.phase === 'completed') - Number(b.phase === 'completed'));
  const renderSessions = (items: VivaStudentSessionDto[]) => (
    <div className="grid gap-4 lg:grid-cols-2">
      {items.map((session) => (
        <article key={session.id} className="rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface-muted)] p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-bold text-[var(--color-text)]">{session.roundName}</p>
              <p className="mt-1 text-sm text-[var(--color-text-muted)]">Panel host: {session.panel.admin.name}</p>
            </div>
            <Badge variant={session.phase === 'cancelled' ? 'warning' : session.phase === 'completed' ? 'success' : 'accent'}>{session.phase}</Badge>
          </div>
          <dl className="mt-5 space-y-3 text-sm">
            <div className="flex gap-3">
              <CalendarClock className="mt-0.5 shrink-0 text-[var(--color-accent)]" size={18} aria-hidden="true" />
              <div><dt className="font-semibold text-[var(--color-text)]">When</dt><dd className="mt-0.5 text-[var(--color-text-muted)]">{formatLocal(session.scheduledAt)} to {formatLocal(session.vivaEndsAt)}</dd></div>
            </div>
            <div className="flex gap-3">
              <MapPin className="mt-0.5 shrink-0 text-[var(--color-accent)]" size={18} aria-hidden="true" />
              <div><dt className="font-semibold text-[var(--color-text)]">Room</dt><dd className="mt-0.5 text-[var(--color-text-muted)]">{session.locationLabel}</dd></div>
            </div>
            <div className="flex gap-3">
              <UsersRound className="mt-0.5 shrink-0 text-[var(--color-accent)]" size={18} aria-hidden="true" />
              <div><dt className="font-semibold text-[var(--color-text)]">Panel</dt><dd className="mt-0.5 text-[var(--color-text-muted)]">{session.panel.members.map((member) => member.name).join(', ')}</dd></div>
            </div>
          </dl>
          {session.phase === 'cancelled' && <p className="mt-5 rounded-xl bg-[var(--color-danger-soft)] px-3 py-2 text-sm font-semibold text-[var(--color-danger)]">Cancelled: {session.cancellationReason || 'Contact administration for details.'}</p>}
        </article>
      ))}
    </div>
  );
  return (
    <div className="space-y-6">
      {sessions.length > 0 && (
        <DashboardPanel className="overflow-hidden">
          <SectionHeader
            title="Your Viva sessions"
            description="Your panel, room, and time are confirmed here. Arrive ready a few minutes early."
          />
          {renderSessions(active)}
          {cancelled.length > 0 && (
            <details className="mt-4">
              <summary className="mb-4 w-fit cursor-pointer rounded-full border border-[var(--color-border)] px-4 py-2 text-sm font-semibold text-[var(--color-text)]">
                Cancelled sessions ({cancelled.length})
              </summary>
              {renderSessions(cancelled)}
            </details>
          )}
        </DashboardPanel>
      )}
      {results.length === 0 && sessions.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck size={24} />}
          title="No Viva session yet"
          description="Your session details and final grade will appear here after your Viva is scheduled and completed."
        />
      ) : results.length > 0 ? (
        <StudentVivaResults results={results} />
      ) : null}
    </div>
  );
}
