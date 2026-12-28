'use client';

import { refreshAfterSave } from '../../refreshAfterSave';

import { useCallback, useState, type FormEvent } from 'react';
import {
  joinStudentTeam,
  leaveStudentTeam,
  resetStudentProject,
} from '../api/studentWorkflowApi';
import type { StudentDashboardProps } from '../studentDashboardTypes';

type UseStudentTeamActionsOptions = {
  inviteCode?: string;
  canLeaveTeam: boolean;
  refreshDashboard: () => Promise<void>;
  refreshPortalStatus?: () => Promise<void>;
  refreshSupervisors: () => Promise<void>;
  resetProjectDraft: () => Promise<void>;
  resetTemplates: () => void;
  showDialog: StudentDashboardProps['showDialog'];
};

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function useStudentTeamActions({
  inviteCode,
  canLeaveTeam,
  refreshDashboard,
  refreshPortalStatus,
  refreshSupervisors,
  resetProjectDraft,
  resetTemplates,
  showDialog,
}: UseStudentTeamActionsOptions) {
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleJoinTeam = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const normalizedInviteCode = inviteCodeInput.trim().toUpperCase();
      if (!normalizedInviteCode) {
        showDialog({
          title: 'Invite code required',
          message: 'Enter a valid team invite code.',
        });
        return;
      }

      setIsSubmitting(true);
      try {
        const response = await joinStudentTeam(normalizedInviteCode);
        showDialog({
          title: 'Team joined',
          message: response.message || 'You have joined the team successfully.',
        });
        await refreshAfterSave(async () => {
          setInviteCodeInput('');
          await refreshDashboard();
        }, (title, message) => showDialog({ title, message }));
      } catch (error) {
        showDialog({
          title: 'Join failed',
          message: getErrorMessage(error, 'Unable to join the team right now.'),
        });
        // Refresh only portal policy; dashboard refresh would overwrite unsaved drafts.
        await refreshPortalStatus?.().catch(() => {});
      } finally {
        setIsSubmitting(false);
      }
    }, [inviteCodeInput, refreshDashboard, refreshPortalStatus, showDialog]
  );

  const performLeaveTeam = useCallback(async () => {
    setIsSubmitting(true);
    try {
      const response = await leaveStudentTeam();
      showDialog({
        title: 'Team left',
        message:
          response.message ||
          'You left the team successfully. A new project and invite code have been created for you.',
      });
      await refreshAfterSave(async () => {
        await resetProjectDraft();
        setInviteCodeInput('');
        resetTemplates();
        await Promise.all([refreshDashboard(), refreshSupervisors()]);
      }, (title, message) => showDialog({ title, message }));
    } catch (error) {
      showDialog({
        title: 'Leave team failed',
        message: getErrorMessage(error, 'Unable to leave the team right now.'),
      });
    } finally {
      setIsSubmitting(false);
    }
  }, [
    refreshDashboard,
    refreshSupervisors,
    resetProjectDraft,
    resetTemplates,
    showDialog,
  ]);

  const handleLeaveTeam = useCallback(() => {
    if (!canLeaveTeam) {
      showDialog({
        title: 'Cannot leave team',
        message: 'You cannot leave because you are the only member of this team.',
      });
      return;
    }
    showDialog({
      type: 'confirm',
      title: 'Leave current team?',
      message:
        'You will lose this team’s supervisor, project status, project details, and PDF link. A completely new project and invite code will be created for you. This action cannot be undone.',
      onConfirm: performLeaveTeam,
    });
  }, [canLeaveTeam, performLeaveTeam, showDialog]);

  const performProjectReset = useCallback(async () => {
    setIsSubmitting(true);
    try {
      const response = await resetStudentProject();
      showDialog({
        title: 'Project reset',
        message: response.message || 'Your project is back at the proposal stage.',
      });
      await refreshAfterSave(async () => {
        await resetProjectDraft();
        setInviteCodeInput('');
        resetTemplates();
        await refreshDashboard();
      }, (title, message) => showDialog({ title, message }));
    } catch (error) {
      showDialog({
        title: 'Project reset failed',
        message: getErrorMessage(error, 'Unable to reset your project right now.'),
      });
    } finally {
      setIsSubmitting(false);
    }
  }, [refreshDashboard, resetProjectDraft, resetTemplates, showDialog]);

  const handleResetProject = useCallback(() => {
    showDialog({
      type: 'confirm',
      title: 'Reset your project?',
      message:
        'This returns the whole team to the proposal stage and deletes the current PDF and ratings. Your team, supervisor, project details, messages, and voice notes will be kept.',
      onConfirm: performProjectReset,
    });
  }, [performProjectReset, showDialog]);

  const handleCopyInviteCode = useCallback(async () => {
    if (!inviteCode) return;
    await navigator.clipboard.writeText(inviteCode);
    showDialog({
      title: 'Copied',
      message: 'Team invite code copied to clipboard.',
    });
  }, [inviteCode, showDialog]);

  return {
    inviteCodeInput,
    setInviteCodeInput,
    isSubmitting,
    handleJoinTeam,
    handleLeaveTeam,
    handleResetProject,
    handleCopyInviteCode,
  };
}
