'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  clearBrowserDraft,
  clearBrowserFileDraft,
  cleanupBrowserDrafts,
  readBrowserDraft,
  readBrowserFileDraft,
  writeBrowserDraft,
  writeBrowserFileDraft,
} from '../../../lib/browserDraftStorage';
import {
  EMPTY_STUDENT_PROJECT_DRAFT,
  createStudentProjectDraft,
  getStudentProjectDraftKey,
  getStudentProjectFileDraftKey,
  hasStudentProjectDraftChanges,
  type StudentProjectDraft,
  MAX_STUDENT_PROJECT_FILE_BYTES,
} from '../draft/studentProjectDraft';

import { clearStudentUploadRecovery, markStudentUploadRecovery } from '../draft/studentUploadRecovery';

const DRAFT_SAVE_DELAY_MS = 300;

export function useStudentProjectDraft(userId: string) {
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
  const [legacyDomain, setLegacyDomain] = useState('');
  const [tools, setTools] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [baseline, setBaseline] = useState<StudentProjectDraft | null>(null);
  const [isReady, setIsReady] = useState(false);

  const draftKey = useMemo(
    () => (userId ? getStudentProjectDraftKey(userId) : ''),
    [userId]
  );
  const fileDraftKey = useMemo(
    () => (userId ? getStudentProjectFileDraftKey(userId) : ''),
    [userId]
  );

  const applyDraft = useCallback((draft: StudentProjectDraft) => {
    setTitle(draft.title);
    setDesc(draft.desc);
    setSelectedDomains(draft.selectedDomains);
    setLegacyDomain(draft.legacyDomain);
    setTools(draft.tools);
  }, []);

  const restoreProjectDraft = useCallback(
    async (serverDraft: StudentProjectDraft) => {
      if (!draftKey || !fileDraftKey) return;

      try {
        await cleanupBrowserDrafts();
      } catch {
        // Draft cleanup must never prevent a student from opening the dashboard.
      }
      const savedDraft = readBrowserDraft<StudentProjectDraft>(draftKey);
      setBaseline(serverDraft);
      applyDraft(savedDraft ? createStudentProjectDraft(savedDraft) : serverDraft);

      try {
        setFile(await readBrowserFileDraft(fileDraftKey));
      } catch (error) {
        console.warn('Unable to restore the selected project PDF:', error);
        setFile(null);
      }
      setIsReady(true);
    },
    [applyDraft, draftKey, fileDraftKey]
  );

  const flushProjectDraft = useCallback(() => {
    if (!draftKey || !isReady) return;

    const currentDraft = createStudentProjectDraft({
      title,
      desc,
      domains: selectedDomains,
      legacyDomain,
      tools,
    });
    if (!hasStudentProjectDraftChanges(currentDraft, baseline)) {
      clearBrowserDraft(draftKey);
      return;
    }
    writeBrowserDraft(draftKey, currentDraft);
  }, [baseline, desc, draftKey, isReady, legacyDomain, selectedDomains, title, tools]);

  useEffect(() => {
    const saveTimer = window.setTimeout(flushProjectDraft, DRAFT_SAVE_DELAY_MS);
    return () => window.clearTimeout(saveTimer);
  }, [flushProjectDraft]);

  const prepareProjectFileSelection = useCallback(() => {
    flushProjectDraft();
    markStudentUploadRecovery(userId);
  }, [flushProjectDraft, userId]);

  const handleDomainsChange = useCallback((domains: string[]) => {
    setSelectedDomains(domains);
    if (domains.length > 0) setLegacyDomain('');
  }, []);

  const handleProjectFileChange = useCallback(
    async (nextFile: File | null) => {
      setFile(nextFile);
      if (!fileDraftKey) return;

      try {
        if (nextFile && nextFile.size <= MAX_STUDENT_PROJECT_FILE_BYTES) {
          await writeBrowserFileDraft(fileDraftKey, nextFile);
        } else {
          await clearBrowserFileDraft(fileDraftKey);
        }
      } catch (error) {
        console.warn('Unable to save the selected project PDF in this browser:', error);
      }
    },
    [fileDraftKey]
  );

  const clearStoredProjectDraft = useCallback(async () => {
    clearStudentUploadRecovery(userId);
    if (draftKey) clearBrowserDraft(draftKey);
    if (fileDraftKey) await clearBrowserFileDraft(fileDraftKey);
    setFile(null);
  }, [draftKey, fileDraftKey, userId]);

  const resetProjectDraft = useCallback(async () => {
    await clearStoredProjectDraft();
    applyDraft(EMPTY_STUDENT_PROJECT_DRAFT);
    setBaseline(null);
    setIsReady(false);
  }, [applyDraft, clearStoredProjectDraft]);

  return {
    title,
    setTitle,
    desc,
    setDesc,
    selectedDomains,
    legacyDomain,
    tools,
    setTools,
    file,
    restoreProjectDraft,
    handleDomainsChange,
    handleProjectFileChange,
    prepareProjectFileSelection,
    clearStoredProjectDraft,
    resetProjectDraft,
  };
}
