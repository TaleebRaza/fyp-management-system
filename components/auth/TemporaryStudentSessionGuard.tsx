'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { signOut, useSession } from 'next-auth/react';

export default function TemporaryStudentSessionGuard({ children }: { children: ReactNode }) {
  const { data: session, status, update } = useSession();
  const [ended, setEnded] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const signingOut = useRef(false);
  const temporary = session?.authMethod === 'student-rollno';
  const revoked = temporary && session.studentLoginStatus === 'revoked';

  const endSession = useCallback(async () => {
    if (signingOut.current) return;
    signingOut.current = true;
    try {
      await signOut({ redirect: false });
      setEnded(true);
      setSignOutFailed(false);
    } catch {
      setSignOutFailed(true);
    } finally {
      signingOut.current = false;
    }
  }, []);

  useEffect(() => {
    if (!temporary || revoked) return;
    const check = () => {
      if (document.visibilityState === 'visible') void update().catch(() => {});
    };
    const timer = window.setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    // SessionProvider already refreshes sessions on window focus.
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [temporary, revoked, update]);

  useEffect(() => {
    if (!revoked) return;
    const timer = window.setTimeout(() => void endSession(), 0);
    return () => window.clearTimeout(timer);
  }, [revoked, endSession]);

  if (revoked) return (
    <div className="mx-auto max-w-lg p-6 text-center" role="status">
      <p>Temporary student access has ended. Returning to password sign-in...</p>
      {signOutFailed && <button type="button" className="mt-4 underline" onClick={() => void endSession()}>Retry sign out</button>}
    </div>
  );

  return <>
    {ended && status === 'unauthenticated' && <p role="status" className="border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-center text-sm text-[var(--color-text)]">
      Your temporary student session has ended. Sign in again using your password.
    </p>}
    {children}
  </>;
}
