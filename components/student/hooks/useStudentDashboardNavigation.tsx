'use client';

import { useCallback, useMemo, useState } from 'react';
import {
  CircleDollarSign,
  Download,
  FileText,
  ClipboardList,
  LayoutDashboard,
  MessagesSquare,
  Users,
  UserRound,
} from 'lucide-react';
import type { DashboardNavItem } from '../../ui/dashboard/DashboardShell';

import { clearStudentUploadRecovery, hasStudentUploadRecovery } from '../draft/studentUploadRecovery';

export type StudentTab = 'overview' | 'project' | 'fine' | 'team' | 'resources' | 'messages' | 'profile';

export function useStudentDashboardNavigation(hasFineRestriction: boolean, onOpenViva: () => void, userId = '') {
  const [recoveringUpload, setRecoveringUpload] = useState(() => hasStudentUploadRecovery(userId));
  const [requestedTab, setRequestedTab] = useState<StudentTab>(recoveringUpload ? 'project' : 'overview');
  const setActiveTab = useCallback((tab: StudentTab) => {
    if (tab !== 'project') { clearStudentUploadRecovery(userId); setRecoveringUpload(false); }
    setRequestedTab(tab);
  }, [userId]);
  const activeTab: StudentTab = requestedTab === 'fine' && !hasFineRestriction ? 'project' : requestedTab;

  const navItems = useMemo<DashboardNavItem[]>(
    () => [
      {
        id: 'overview',
        label: 'Home',
        section: 'Workspace',
        icon: <LayoutDashboard size={16} />,
        active: activeTab === 'overview',
        onClick: () => setActiveTab('overview'),
      },
      {
        id: 'project',
        label: 'My Project',
        section: 'Workspace',
        icon: <FileText size={16} />,
        active: activeTab === 'project',
        onClick: () => setActiveTab('project'),
      },
      {
        id: 'team',
        label: 'Team & Supervisor',
        section: 'Workspace',
        icon: <Users size={16} />,
        active: activeTab === 'team',
        onClick: () => setActiveTab('team'),
      },
      {
        id: 'messages',
        label: 'Updates & Messages',
        mobileLabel: 'Updates',
        section: 'Communication',
        icon: <MessagesSquare size={16} />,
        active: activeTab === 'messages',
        onClick: () => setActiveTab('messages'),
      },
      {
        id: 'resources',
        label: 'Resources',
        section: 'Support',
        icon: <Download size={16} />,
        active: activeTab === 'resources',
        onClick: () => setActiveTab('resources'),
      },
      {
        id: 'profile',
        label: 'Profile',
        section: 'Support',
        icon: <UserRound size={16} />,
        active: activeTab === 'profile',
        onClick: () => setActiveTab('profile'),
      },
      ...(hasFineRestriction
        ? [{
            id: 'fine',
            label: 'Fine Payment',
            section: 'Support',
            icon: <CircleDollarSign size={16} />,
            active: activeTab === 'fine',
            badge: 'Due',
            className: 'border border-red-500/25 !bg-red-100/55 !text-red-950 dark:!bg-red-500/10 dark:!text-red-50',
            onClick: () => setActiveTab('fine'),
          }]
        : []),
      {
        id: 'viva',
        label: 'Viva',
        section: 'Assessment',
        icon: <ClipboardList size={16} />,
        onClick: () => { clearStudentUploadRecovery(userId); onOpenViva(); },
      },
    ],
    [activeTab, hasFineRestriction, onOpenViva, setActiveTab, userId]
  );

  // Submission/reset clears the marker through the existing draft cleanup.
  return { activeTab, setActiveTab, navItems, recoveringUpload: recoveringUpload && hasStudentUploadRecovery(userId) };
}
