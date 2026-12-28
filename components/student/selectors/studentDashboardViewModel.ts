import { PROGRAM_MAP } from '../../../config/appSettings';
import {
  formatProjectDomainLabels,
  getProjectDomainLabels,
  normalizeProjectDomainIds,
} from '../../../config/projectDomains';
import { getEffectiveTeamCapacity } from '../../../config/appSettings';
import type {
  AnnouncementItem,
  StudentDashboardData,
} from '../studentDashboardTypes';
import {
  isProjectComplete,
  isProjectSubmissionPendingReview,
} from '../../../lib/projectSubmissionPolicy';
import { getStudentFineRestrictionState } from '../workflows/studentFineRestriction';

export type StudentProjectStatusPill =
  | 'Project Approved'
  | 'Document Approved'
  | 'Changes Requested'
  | 'Rejected';

export function getStudentProjectStatusPill(
  status?: string,
  stage?: string
): StudentProjectStatusPill | null {
  if (stage === 'THESIS_DRAFT' || stage === 'FINAL_DELIVERABLES') {
    return 'Project Approved';
  }
  if (status === 'Document Approved') return 'Document Approved';
  if (status === 'Rejected') return 'Rejected';
  if (status === 'Changes Requested') return 'Changes Requested';
  return null;
}

export function getStudentDocumentStatusLabel(status?: string, stage?: string): string {
  if (status === 'Document Approved') return 'Document Approved';
  if (stage === 'THESIS_DRAFT' || stage === 'FINAL_DELIVERABLES') {
    if (status === 'Rejected') return 'Document Rejected';
    if (status === 'Changes Requested') return 'Changes Requested';
    if (status === 'Submitted For Review') return status;
    return 'Upload Your Documents For Review';
  }

  return status === 'Pending' ? 'Upload Your Files For Review' : status || 'Pending';
}

export function getStudentProgramName(program?: string): string {
  if (!program) return 'No program';
  return (PROGRAM_MAP as Record<string, string>)[program] || program;
}

export function getStudentSecureMediaUrl(url?: string): string {
  if (!url) return '';
  const key = url.includes('.com/') ? url.split('.com/')[1] : url.replace(/^\//, '');
  return key ? `/api/read-pdf?url=${encodeURIComponent(key)}` : '';
}

export function splitStudentTools(tools?: string): string[] {
  return String(tools || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function getStudentAnnouncementItems(
  data: StudentDashboardData | null,
  headline: string
): AnnouncementItem[] {
  const items: AnnouncementItem[] = [];
  const supervisorBroadcast = data?.supervisorBroadcast || null;

  if (headline.trim()) {
    items.push({
      id: 'admin-announcement',
      source: 'Admin',
      title: 'Admin Announcement',
      type: 'text',
      content: headline.trim(),
      tone: 'admin',
    });
  }

  if (supervisorBroadcast?.type && supervisorBroadcast?.content) {
    items.push({
      id: 'supervisor-broadcast',
      source: supervisorBroadcast.supervisorName || data?.supervisor?.name || 'Supervisor',
      title:
        supervisorBroadcast.type === 'audio'
          ? 'Supervisor Voice Broadcast'
          : 'Supervisor Broadcast',
      type: supervisorBroadcast.type,
      content: supervisorBroadcast.content,
      tone: 'supervisor',
      createdAt: supervisorBroadcast.createdAt,
    });
  }

  return items;
}

export function buildStudentDashboardViewModel(
  data: StudentDashboardData | null,
  headline: string,
  draftTools: string,
  allowThreePersonTeamsWithoutApproval = false
) {
  const me = data?.student;
  const supervisor = data?.supervisor;
  const project = data?.project;
  const fineState = getStudentFineRestrictionState(data);
  const projectMembers = Array.isArray(project?.members) ? project.members : [];
  const maxTeamSize = getEffectiveTeamCapacity(project?.maxTeamSize, allowThreePersonTeamsWithoutApproval);
  const currentStage = project?.stage || 'PROPOSAL';
  const savedDomainIds = normalizeProjectDomainIds(
    Array.isArray(project?.domains) && project.domains.length > 0
      ? project.domains
      : me?.domains,
    project?.domain || me?.domain
  );
  const isUnassigned = !me?.supervisorId || me?.status === 'Unassigned';
  const hasAssignedSupervisor = Boolean(me?.supervisorId);
  const projectSubmissionComplete = !project?.vivaGraded && isProjectComplete(project);
  const projectSubmissionPendingReview = !project?.vivaGraded && isProjectSubmissionPendingReview(project);
  const projectSubmissionsOpen =
    data?.projectSubmissionsOpen !== false || Number(project?.version || 0) > 0;

  return {
    me,
    supervisor,
    project,
    ...fineState,
    projectMembers,
    maxTeamSize,
    canShareInviteCode:
      !project?.vivaGraded && Boolean(project?.inviteCode) && projectMembers.length < maxTeamSize,
    canLeaveTeam: !project?.vivaGraded && projectMembers.length > 1,
    currentStage,
    currentProgramName: getStudentProgramName(me?.program),
    toolsList: splitStudentTools(me?.tools || draftTools),
    savedDomainIds,
    savedDomainLabels: getProjectDomainLabels(savedDomainIds),
    savedDomainText: formatProjectDomainLabels(
      savedDomainIds,
      project?.domain || me?.domain
    ),
    pdfUrl: me?.pdfUrl || project?.pdfUrl,
    isUnassigned,
    hasAssignedSupervisor,
    projectSubmissionComplete,
    projectSubmissionPendingReview,
    projectSubmissionsOpen,
    canEditProjectDetails: !project?.vivaGraded && currentStage === 'PROPOSAL',
    canSubmit:
      hasAssignedSupervisor &&
      !projectSubmissionComplete &&
      !projectSubmissionPendingReview &&
      projectSubmissionsOpen &&
      !fineState.isFineRestricted,
    isSupervisorChangeLocked:
      !isUnassigned &&
      (project?.vivaGraded || project?.status === 'Document Approved' || project?.status === 'Approved' || currentStage !== 'PROPOSAL'),
    announcementItems: getStudentAnnouncementItems(data, headline),
  };
}
