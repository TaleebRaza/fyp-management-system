'use client';

import { useState, type FormEvent } from 'react';
import { signIn } from 'next-auth/react';
import { ArrowRight, Loader2, Lock, LogIn, User } from 'lucide-react';
import { motion } from 'framer-motion';
import Image from 'next/image';
import { Card, StyledInput } from '../ui';
import type { ShowDialog } from '../../app/_components/PortalDialog';
import PasswordResetFlow from './PasswordResetFlow';
import { normalizeRollNo } from '../../lib/rollNo';
import { readLoginRetryDelay, useRetryCountdown } from './useRetryCountdown';

export default function LoginView({
  onRegister,
  showDialog,
  portalPaused = false,
  portalPauseReason,
  passwordChangesPaused,
  studentPasswordlessLoginEnabled = false,
  refreshPortalStatus,
}: {
  onRegister: () => void;
  showDialog: ShowDialog;
  portalPaused?: boolean;
  portalPauseReason?: string;
  passwordChangesPaused?: boolean;
  studentPasswordlessLoginEnabled?: boolean;
  refreshPortalStatus?: () => Promise<void>;
}) {
  const [isResetMode, setIsResetMode] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [rollNo, setRollNo] = useState('');
  const [blockedRollNo, setBlockedRollNo] = useState('');
  const [passwordLoginSelected, setPasswordLoginSelected] = useState(false);
  const studentModeAvailable = studentPasswordlessLoginEnabled && !portalPaused;
  const studentRollNoLogin = studentModeAvailable && !passwordLoginSelected;
  const cooldown = useRetryCountdown();
  const remaining = normalizeRollNo(rollNo) === blockedRollNo ? cooldown.remaining : '';
  const canResetPassword = !portalPaused && !studentRollNoLogin && passwordChangesPaused === false;

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const formData = new FormData(event.currentTarget);
    const loginRollNo = normalizeRollNo(formData.get('rollNo'));
    const password = String(formData.get('password') || '');

    if (isLoading || (loginRollNo === blockedRollNo && cooldown.isWaiting())) return;

    if (!loginRollNo || (!studentRollNoLogin && !password)) {
      showDialog({
        title: 'Missing information',
        message: studentRollNoLogin ? 'Enter your roll number to continue.' : 'Enter your roll number and password to continue.',
      });
      return;
    }

    setIsLoading(true);

    try {
      const result = await signIn('credentials', {
        redirect: false,
        rollNo: loginRollNo,
        password,
        loginMode: studentRollNoLogin ? 'student-rollno' : 'password',
      });

      if (result?.error) {
        if (result.error === 'STUDENT_LOGIN_MODE_ENDED') {
          setPasswordLoginSelected(true);
          void refreshPortalStatus?.();
          showDialog({ title: 'Password sign-in required', message: 'Student login without passwords has ended. Enter your password to continue.' });
          return;
        }
        const delay = readLoginRetryDelay(result.error);
        if (delay !== null && cooldown.start(delay)) {
          setBlockedRollNo(loginRollNo);
          if (delay === 0) {
            showDialog({ title: 'Too many login attempts', message: 'You can try signing in again now.' });
          }
          return;
        }
        showDialog({
          title: 'Login failed',
          message: result.error.trim().startsWith('LOGIN_RATE_LIMITED')
            ? 'Too many login attempts. Please try again shortly.'
            : result.error,
        });
      }
    } catch {
      showDialog({
        title: 'Connection error',
        message: 'Unable to sign in right now. Please check your connection and try again.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -12 }}
      transition={{ duration: 0.16 }}
      className="grid min-h-[calc(100vh-7rem)] items-center gap-6 py-6 lg:grid-cols-[1.05fr_0.95fr] lg:gap-10 lg:py-10"
    >
      <section className="hidden lg:block">
        <div className="flex max-w-xl flex-col items-start justify-center">
          <div className="mb-8 flex h-28 w-28 items-center justify-center overflow-hidden rounded-[1.75rem] border border-[var(--color-border)] bg-white shadow-[var(--shadow-card)]">
            <Image src="/logo.png" alt="University Of Haripur logo" width={112} height={112} className="h-full w-full object-contain p-3" />
          </div>

          <h1 className="max-w-lg text-5xl font-black leading-tight tracking-tight text-[var(--color-text)] xl:text-6xl">
            Final Year Project Management
          </h1>

          <p className="mt-5 text-2xl font-semibold tracking-tight text-[var(--color-accent)]">
            University Of Haripur
          </p>
        </div>
      </section>

      <section className="mx-auto w-full max-w-md">
        {canResetPassword && isResetMode ? (
          <PasswordResetFlow
            showDialog={showDialog}
            onBack={() => setIsResetMode(false)}
          />
        ) : (
          <Card className="w-full p-0">
            <div className="border-b border-[var(--color-border)] px-5 py-5 sm:px-6">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--color-primary)] text-white">
                  <LogIn size={22} />
                </div>

                <div>
                  <h2 className="text-xl font-bold tracking-tight text-[var(--color-text)]">
                    Sign in to FYP Portal
                  </h2>
                  <p className="mt-1 text-sm text-[var(--color-text-muted)]">
                    {portalPaused ? 'Administrator access only' : studentRollNoLogin ? 'Student sign-in · Roll number only' : 'Secure portal access'}
                  </p>
                </div>
              </div>

              <p className="mt-4 text-sm leading-6 text-[var(--color-text-muted)]">
                {portalPaused
                  ? portalPauseReason
                  : studentRollNoLogin ? 'Temporary student access is enabled. Enter your roll number; no password is needed.'
                    : 'Access your final year project workspace, submissions, reviews, and supervisor updates.'}
              </p>
            </div>

            <div className="px-5 py-5 sm:px-6">
              {studentModeAvailable && <div className="mb-5 grid grid-cols-2 gap-2" aria-label="Sign-in options">
                <button type="button" disabled={isLoading} aria-pressed={studentRollNoLogin}
                  onClick={() => { setPasswordLoginSelected(false); setIsResetMode(false); }}
                  className={`min-h-10 rounded-xl border px-3 py-2 text-sm font-semibold ${studentRollNoLogin ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-white' : 'border-[var(--color-border)]'}`}>
                  Student
                </button>
                <button type="button" disabled={isLoading} aria-pressed={!studentRollNoLogin}
                  onClick={() => { setPasswordLoginSelected(true); setIsResetMode(false); }}
                  className={`min-h-10 rounded-xl border px-3 py-2 text-sm font-semibold ${!studentRollNoLogin ? 'border-[var(--color-primary)] bg-[var(--color-primary)] text-white' : 'border-[var(--color-border)]'}`}>
                  Supervisor / Admin
                </button>
              </div>}
              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label htmlFor="login-roll-no" className="mb-2 block text-sm font-semibold text-[var(--color-text)]">
                    {studentRollNoLogin ? 'Roll number' : 'Roll No / Username'}
                  </label>
                  <StyledInput
                    icon={User}
                    id="login-roll-no"
                    name="rollNo"
                    value={rollNo}
                    onChange={(event) => setRollNo(event.target.value)}
                    type="text"
                    required
                    maxLength={40}
                    placeholder="Enter your ID"
                    autoComplete="username"
                  />
                </div>

                {!studentRollNoLogin && <div>
                  <label htmlFor="login-password" className="mb-2 block text-sm font-semibold text-[var(--color-text)]">
                    Password
                  </label>
                  <StyledInput
                    icon={Lock}
                    id="login-password"
                    name="password"
                    type="password"
                    required
                    placeholder="••••••••"
                    autoComplete="current-password"
                  />
                </div>}

                {canResetPassword && <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setIsResetMode(true)}
                    className="text-sm font-semibold text-[var(--color-text-strong)] underline-offset-4 transition-colors hover:text-[var(--color-accent)] hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>}

                <button
                  disabled={isLoading || Boolean(remaining)}
                  type="submit"
                  className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[var(--color-primary)] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-55"
                >
                  {isLoading ? <Loader2 className="animate-spin" size={18} /> : null}
                  {isLoading ? 'Signing in...' : remaining ? `Try again in ${remaining}` : 'Sign in'}
                  {!isLoading && !remaining ? <ArrowRight size={18} /> : null}
                </button>
                <p role="status" className="sr-only">
                  {remaining ? 'Sign-in is temporarily limited. The button shows when you can try again.' : ''}
                </p>
              </form>
            </div>

            {!portalPaused && <div className="border-t border-[var(--color-border)] bg-[var(--color-surface-muted)] px-5 py-4 text-center sm:px-6">
              <p className="text-sm text-[var(--color-text-muted)]">
                New student?{' '}
                <button
                  type="button"
                  onClick={onRegister}
                  className="font-semibold text-[var(--color-text-strong)] underline-offset-4 transition-colors hover:text-[var(--color-accent)] hover:underline"
                >
                  Create an account
                </button>
              </p>
            </div>}
          </Card>
        )}
      </section>
    </motion.div>
  );
}
