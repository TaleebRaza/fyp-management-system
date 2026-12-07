'use client';

import { useEffect } from 'react';

type UseStudentFineRefreshOptions = {
  isFineRestricted: boolean;
  refreshFines: (signal: AbortSignal) => Promise<void>;
};

export function useStudentFineRefresh({
  isFineRestricted,
  refreshFines,
}: UseStudentFineRefreshOptions): void {
  useEffect(() => {
    if (!isFineRestricted) return;

    let request: AbortController | undefined;
    const refreshFineStatus = () => {
      if (document.visibilityState === 'visible') {
        request?.abort();
        request = new AbortController();
        void refreshFines(request.signal).catch(() => {});
      }
    };

    document.addEventListener('visibilitychange', refreshFineStatus);
    return () => {
      request?.abort();
      document.removeEventListener('visibilitychange', refreshFineStatus);
    };
  }, [isFineRestricted, refreshFines]);
}
