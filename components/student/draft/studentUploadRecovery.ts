// A tab-local marker only for an interrupted PDF picker/upload, never an upload token.
const PREFIX = 'fyp-portal:student-pdf-recovery:v1:';

export function hasStudentUploadRecovery(userId: string): boolean {
  if (!userId || typeof window === 'undefined') return false;
  try {
    return window.sessionStorage.getItem(PREFIX + userId) === 'project';
  } catch {
    return false;
  }
}

export function markStudentUploadRecovery(userId: string): void {
  if (!userId || typeof window === 'undefined') return;
  try { window.sessionStorage.setItem(PREFIX + userId, 'project'); } catch { /* Recovery is optional. */ }
}

export function clearStudentUploadRecovery(userId: string): void {
  if (!userId || typeof window === 'undefined') return;
  try { window.sessionStorage.removeItem(PREFIX + userId); } catch { /* Recovery is optional. */ }
}
