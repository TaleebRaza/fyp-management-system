import type { Session } from 'next-auth';
import type { ShowDialog } from '../../app/_components/PortalDialog';
import type { ProjectReviewProject } from '../../types/projectReview';

export type SupervisorTheme = {
  bg: string;
  text: string;
  ring: string;
  lightBg: string;
};

export type SupervisorDashboardProps = {
  allowThreePersonTeamsWithoutApproval?: boolean;
  isDarkMode?: boolean;
  onToggleTheme?: () => void;
  theme: SupervisorTheme;
  session: Session;
  showDialog?: ShowDialog;
};

export type SupervisorProject = ProjectReviewProject;

export type SupervisorJoinNotification = {
  _id: string;
  projectId: string;
  message: string;
  createdAt: string;
};

export type ProjectQueueFilter = 'all' | 'submitted' | 'review' | 'approved';

export type SupervisorDashboardStats = {
  assigned: number;
  submitted: number;
  approved: number;
  reviewQueue: number;
};
