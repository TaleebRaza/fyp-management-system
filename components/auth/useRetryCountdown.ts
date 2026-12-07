import { useEffect, useState } from 'react';

export function readLoginRetryDelay(error: string) {
  const match = /^LOGIN_RATE_LIMITED:([0-9]{1,3})$/.exec(error.trim());
  return match ? Number(match[1]) : null;
}

export function useRetryCountdown() {
  const [deadline, setDeadline] = useState(0);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (!deadline) return;
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const remaining = Math.max(0, deadline - Date.now());
      setSeconds(Math.ceil(remaining / 1000));
      if (remaining > 0) timer = window.setTimeout(update, remaining % 1000 || 1000);
    };
    timer = window.setTimeout(update, 0);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [deadline]);

  return {
    remaining: seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '',
    isWaiting: () => deadline > Date.now(),
    start: (delay: unknown) => {
      if (typeof delay !== 'number' || !Number.isInteger(delay) || delay < 0 || delay > 900) return false;
      setDeadline(Date.now() + delay * 1000);
      setSeconds(delay);
      return true;
    },
  };
}
