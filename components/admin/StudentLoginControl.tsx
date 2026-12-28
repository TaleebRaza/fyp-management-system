'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { StudentLoginPolicy } from '../../lib/studentLoginPolicy';
import { Button } from '../ui';

function readPolicy(value: unknown): StudentLoginPolicy {
  const policy = value as Partial<StudentLoginPolicy> | null;
  if (typeof policy?.enabled !== 'boolean' || typeof policy.version !== 'number'
    || !Number.isSafeInteger(policy.version) || policy.version < 0) {
    throw new Error('Unable to verify the saved student login setting.');
  }
  return { enabled: policy.enabled, version: policy.version };
}

export default function StudentLoginControl({ onChange }: { onChange?: (enabled: boolean) => void }) {
  const [policy, setPolicy] = useState<StudentLoginPolicy | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(0);
  const saveInProgress = useRef(false);

  const load = useCallback(async () => {
    if (saveInProgress.current) return;
    const id = ++requestId.current;
    setLoading(true);
    try {
      const response = await fetch('/api/admin/portal-status', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to load the student login setting.');
      const next = readPolicy(result);
      if (id !== requestId.current) return;
      setPolicy(next);
      setError('');
      onChange?.(next.enabled);
    } catch (failure) {
      if (id === requestId.current) setError(failure instanceof Error ? failure.message : 'Unable to load the setting.');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [onChange]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      requestId.current += 1;
    };
  }, [load]);

  const toggle = async () => {
    if (!policy || loading || error || saveInProgress.current) return;
    saveInProgress.current = true;
    const id = ++requestId.current;
    setSaving(true);
    try {
      const response = await fetch('/api/admin/portal-status', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentPasswordlessLoginEnabled: !policy.enabled, expectedVersion: policy.version }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'The student login setting could not be saved.');
      const next = readPolicy(result);
      if (id !== requestId.current) return;
      setPolicy(next);
      onChange?.(next.enabled);
    } catch (failure) {
      if (id === requestId.current) setError(failure instanceof Error ? failure.message : 'Unable to save the setting. Reload to check its current state.');
    } finally {
      saveInProgress.current = false;
      if (id === requestId.current) setSaving(false);
    }
  };

  return (
    <div className="mt-6 border-t border-[var(--color-border)] pt-5">
      <div className="flex items-center justify-between gap-4">
        <h3 id="student-login-label" className="font-semibold">Student login without password</h3>
        <button
          type="button"
          role="switch"
          aria-checked={policy?.enabled === true}
          aria-labelledby="student-login-label"
          aria-describedby="student-login-description"
          disabled={loading || saving || !policy || Boolean(error)}
          onClick={() => void toggle()}
          className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-full border px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-55 ${policy?.enabled ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-white' : 'border-[var(--color-border)] bg-[var(--color-surface-muted)] text-[var(--color-text)]'}`}
        >
          <span aria-hidden="true" className="h-4 w-4 rounded-full bg-current" />
          {saving ? 'Saving...' : loading ? 'Checking...' : !policy ? 'Unavailable' : policy.enabled ? 'ON' : 'OFF'}
        </button>
      </div>
      <p id="student-login-description" className="mt-2 text-sm leading-6 text-[var(--color-text-muted)]">
        When enabled, existing active students can sign in using only their roll number.
        Anyone who knows a student&apos;s roll number can access that account while this is enabled.
      </p>
      <p role="status" className="mt-2 text-sm text-[var(--color-text-muted)]">
        {policy?.enabled
          ? 'Roll-number login is enabled. Turning it off ends those temporary sessions. Staff still need their passwords.'
          : 'Students use their existing passwords. Enable this only when needed for an exceptional day.'}
      </p>
      {error && <div className="mt-3 space-y-2">
        <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>
        <Button variant="outline" disabled={loading || saving} onClick={() => void load()}>Reload setting</Button>
      </div>}
    </div>
  );
}
