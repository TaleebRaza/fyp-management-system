'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import Image from 'next/image';
import { signOut } from 'next-auth/react';
import { Button, Card, StyledInput } from '../ui';

const endpoint = '/api/auth/authenticator';

export function StudentAuthenticatorGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'setup' | 'error'>('loading');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const { required } = await response.json();
        if (!controller.signal.aborted) setStatus(required === false ? 'ready' : 'setup');
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('error');
      });
    return () => controller.abort();
  }, [retry]);

  if (status === 'ready') return children;
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-lg items-center px-4 py-8">
      <Card className="w-full space-y-4">
        {status === 'loading' ? <p role="status">Checking authenticator setup…</p> : null}
        {status === 'error' ? (
          <>
            <p role="alert">Unable to check authenticator setup. Try again or sign in again.</p>
            <Button onClick={() => { setStatus('loading'); setRetry(retry + 1); }}>Try again</Button>
          </>
        ) : null}
        {status === 'setup' ? (
          <AuthenticatorSetup onComplete={() => setStatus('ready')} />
        ) : null}
        {status !== 'loading' ? (
          <Button variant="ghost" onClick={() => void signOut({ callbackUrl: '/' })}>Sign out</Button>
        ) : null}
      </Card>
    </main>
  );
}

export default function AuthenticatorSetup({
  onComplete,
  replacing = false,
}: {
  onComplete: () => void;
  replacing?: boolean;
}) {
  const [setup, setSetup] = useState<{ setupKey: string; qrCode: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const formData = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: setup ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(setup ? { code: formData.get('code') } : { password: formData.get('password') }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || 'Unable to set up your authenticator.');
        return;
      }
      if (setup) onComplete();
      else setSetup(result);
    } catch {
      setError('Unable to reach the portal. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">{replacing ? 'Replace authenticator app' : 'Set up your authenticator app'}</h2>
      {!setup ? (
        <p className="text-sm text-[var(--color-text-muted)]">
          {replacing
            ? 'Enter your password to start setup on your new device.'
            : 'Set up an authenticator app before using the portal. Re-enter your password to begin.'}
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">Scan this QR code in your authenticator app, or copy the setup key into the app.</p>
          <Image src={setup.qrCode} width={240} height={240} unoptimized alt="Authenticator setup QR code" />
          <label className="block text-sm">
            Setup key
            <StyledInput value={setup.setupKey} readOnly onFocus={(event) => event.target.select()} />
          </label>
        </div>
      )}
      <form key={setup ? 'confirm' : 'begin'} onSubmit={submit} className="space-y-3">
        {setup ? (
          <label className="block text-sm">
            Six-digit authenticator code
            <StyledInput name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} />
          </label>
        ) : (
          <label className="block text-sm">
            Current password
            <StyledInput name="password" type="password" required autoComplete="current-password" maxLength={128} />
          </label>
        )}
        {error ? <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            {busy ? 'Please wait…' : setup ? 'Confirm authenticator' : 'Show setup code'}
          </Button>
          {setup ? (
            <Button variant="outline" disabled={busy} onClick={() => { setSetup(undefined); setError(''); }}>
              Start again
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
