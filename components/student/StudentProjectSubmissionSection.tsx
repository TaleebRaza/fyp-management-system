import type { FormEventHandler } from 'react';
import { Check, ChevronDown, CircleDollarSign, ExternalLink, FileText, Layers, Loader2, Lock, Star, Upload, Wrench } from 'lucide-react';
import { Button, StyledInput, TextArea } from '../ui';
import { PROJECT_STAGES, getProjectStageIndex } from '../ui/Timeline';
import { ProjectRatingsDisplay } from '../project-ratings/ProjectRatingsDisplay';
import type { ProjectRatings } from '../../config/projectRatings';
import ProjectDomainSelector from './ProjectDomainSelector';
import {
  PROJECT_COMPLETE_MESSAGE,
  PROJECT_SUBMISSION_PENDING_REVIEW_MESSAGE,
  PROJECT_SUBMISSIONS_CLOSED_MESSAGE,
} from '../../lib/projectSubmissionPolicy';

const getRatingAverage = (ratings?: ProjectRatings) => {
  const round = ratings?.thesis ? 'Thesis' : ratings?.proposal ? 'Proposal' : null;
  const snapshot = ratings?.thesis || ratings?.proposal;
  if (!round || !snapshot) return null;
  return {
    round,
    average: ((snapshot.projectIdea + snapshot.technicalMerit + snapshot.documentationQuality) / 3).toFixed(1),
  };
};

export default function StudentProjectSubmissionSection({
  pdfUrl,
  pdfHref,
  vivaGraded,
  isFineRestricted,
  teamFineMessage,
  isOwnFineRestricted,
  onOpenFine,
  projectSubmissionsOpen,
  hasAssignedSupervisor,
  projectSubmissionComplete,
  projectSubmissionPendingReview,
  onSubmit,
  title,
  onTitleChange,
  selectedDomains,
  legacyDomain,
  onDomainsChange,
  tools,
  onToolsChange,
  description,
  onDescriptionChange,
  canEditProjectDetails,
  canSubmit,
  file,
  onFileChange,
  onBeforeFileSelect,
  requirePdfReselection = false,
  isSubmitting,
  projectRatings,
  currentStage,
}: {
  pdfUrl?: string;
  pdfHref: string;
  vivaGraded?: boolean;
  isFineRestricted: boolean;
  teamFineMessage: string;
  isOwnFineRestricted: boolean;
  onOpenFine: () => void;
  projectSubmissionsOpen: boolean;
  hasAssignedSupervisor: boolean;
  projectSubmissionComplete: boolean;
  projectSubmissionPendingReview: boolean;
  onSubmit: FormEventHandler<HTMLFormElement>;
  title: string;
  onTitleChange: (value: string) => void;
  selectedDomains: string[];
  legacyDomain: string;
  onDomainsChange: (domains: string[]) => void;
  tools: string;
  onToolsChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  canEditProjectDetails: boolean;
  canSubmit: boolean;
  file: File | null;
  onFileChange: (file: File | null) => void;
  onBeforeFileSelect?: () => void;
  requirePdfReselection?: boolean;
  isSubmitting: boolean;
  projectRatings?: ProjectRatings;
  currentStage: string;
}) {
  const currentIndex = getProjectStageIndex(currentStage);
  const stage = PROJECT_STAGES[currentIndex];
  const rating = getRatingAverage(projectRatings);
  const submitted = projectSubmissionPendingReview || projectSubmissionComplete || Boolean(vivaGraded && pdfUrl && !file);
  const uploadDisabled = isSubmitting || !canSubmit || requirePdfReselection || submitted;
  const stateMessage = !projectSubmissionsOpen
    ? PROJECT_SUBMISSIONS_CLOSED_MESSAGE
    : isFineRestricted
      ? teamFineMessage
      : projectSubmissionComplete
        ? PROJECT_COMPLETE_MESSAGE
        : projectSubmissionPendingReview
          ? PROJECT_SUBMISSION_PENDING_REVIEW_MESSAGE
          : !hasAssignedSupervisor
            ? 'Assign a supervisor before submitting your project.'
            : null;

  const editor = (
    <form
      onSubmit={(event) => {
        if (uploadDisabled) return event.preventDefault();
        onSubmit(event);
      }}
      className="space-y-4 p-4 sm:p-6"
    >
      {canEditProjectDetails && (canSubmit || projectSubmissionPendingReview) ? (
        <fieldset disabled={!canSubmit || isSubmitting} className="grid min-w-0 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="project-title" className="mb-2 block text-sm font-semibold">Project title</label>
            <StyledInput id="project-title" value={title} onChange={(event) => onTitleChange(event.target.value)} required placeholder="Enter project title" />
          </div>
          <div>
            <label htmlFor="project-tools" className="mb-2 block text-sm font-semibold">Tools and technologies</label>
            <StyledInput id="project-tools" icon={Wrench} value={tools} onChange={(event) => onToolsChange(event.target.value)} required placeholder="e.g. React, Python, TensorFlow" />
          </div>
          <ProjectDomainSelector selectedDomains={selectedDomains} legacyDomain={legacyDomain} disabled={!canSubmit || isSubmitting} onChange={onDomainsChange} />
          <div>
            <label htmlFor="project-description" className="mb-2 block text-sm font-semibold">Description</label>
            <TextArea id="project-description" value={description} onChange={(event) => onDescriptionChange(event.target.value)} required placeholder="Describe the scope, goals, and expected outcome..." />
          </div>
        </fieldset>
      ) : title && <h2 className="font-semibold [overflow-wrap:anywhere]">{title}</h2>}

      {requirePdfReselection && canSubmit && <p role="status" className="text-sm text-[var(--color-warning)]">Your document selection was interrupted. Please select your PDF again before submitting.</p>}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-60 space-y-2">
          {stateMessage && <p role="status" className="text-sm leading-6 text-[var(--color-text-muted)]">{stateMessage}</p>}
          {isFineRestricted && isOwnFineRestricted && <Button variant="outline" className="mr-4" onClick={onOpenFine}><CircleDollarSign size={15} />Fine details</Button>}
          {canSubmit && (
            <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-muted)] px-4 py-3 hover:border-[var(--color-accent)] focus-within:ring-2 focus-within:ring-[var(--color-accent)]">
              <FileText size={20} className="shrink-0 text-[var(--color-text-muted)]" />
              <input
                type="file"
                aria-label={`Choose ${stage.label} PDF`}
                className="sr-only"
                accept="application/pdf"
                disabled={isSubmitting}
                onClick={onBeforeFileSelect}
                onChange={(event) => {
                  const selected = event.target.files?.[0];
                  if (selected) onFileChange(selected);
                }}
              />
              <span className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                {file ? `Selected: ${file.name}` : 'Choose PDF'}
                <span className="mt-0.5 block text-xs font-normal text-[var(--color-text-muted)]">
                  {file ? 'Select to replace' : pdfUrl && (canEditProjectDetails || vivaGraded) ? 'Optional replacement' : 'Required'} · Max 4 MB
                </span>
              </span>
            </label>
          )}
          {pdfUrl && <a href={pdfHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-sm font-medium underline underline-offset-4"><ExternalLink size={15} />View current PDF</a>}
        </div>
        {(canSubmit || submitted) && (
          <button
            type="submit"
            disabled={uploadDisabled}
            aria-busy={isSubmitting}
            className={`mx-auto inline-flex h-11 w-44 items-center justify-center gap-2 rounded-full focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-accent)] motion-safe:transition-[clip-path,background-color] motion-safe:duration-200 sm:mx-0 ${
              isSubmitting ? '[clip-path:inset(0_calc(50%_-_1.375rem)_round_2rem)] motion-reduce:[clip-path:none]' : '[clip-path:inset(0_0_round_2rem)]'
            } ${submitted ? 'bg-[var(--color-success)] text-[var(--color-success-contrast)]' : 'bg-[var(--color-primary)] text-white enabled:hover:bg-[var(--color-primary-hover)]'}`}
          >
            {isSubmitting ? <><Loader2 size={20} className="motion-safe:animate-spin" /><span className="motion-safe:sr-only">Uploading…</span></>
              : submitted ? <><Check size={18} />Submitted</>
              : <><Upload size={17} />Upload PDF</>}
          </button>
        )}
      </div>
    </form>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <details className="group">
        <summary className="grid cursor-pointer list-none gap-3 rounded-3xl sm:grid-cols-2 [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-3 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-3">
            <Layers size={20} className="text-[var(--color-text-muted)]" />
            <span className="font-semibold">
              <span className="portal-eyebrow block">Current stage</span>
              {stage.label}
            </span>
          </span>
          <span className="flex items-center gap-3 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-5 py-3 hover:border-[var(--color-accent)]">
            <Star size={20} className="shrink-0 text-[var(--color-accent-ink)]" />
            <span className="flex-1 font-semibold">
              <span className="portal-eyebrow block">Latest rating</span>
              {rating ? `${rating.round} · ${rating.average} / 10` : 'Not rated yet'}
            </span>
            <ChevronDown size={18} className="group-open:rotate-180" />
          </span>
        </summary>
        <div className="mt-3">
          {currentIndex === 0 ? <p className="px-5 text-sm text-[var(--color-text-muted)]">Your first rating will appear after proposal approval.</p>
            : <ProjectRatingsDisplay ratings={projectRatings} stage={currentStage} />}
        </div>
      </details>

      {PROJECT_STAGES.map(({ id, label }, index) => {
        const done = index < currentIndex || projectSubmissionComplete;
        const name = id === 'THESIS_DRAFT' ? 'Thesis' : label;
        if (index !== currentIndex) {
          return (
            <div key={id} className="flex items-center gap-3 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 sm:px-5">
              <span className={`grid size-9 shrink-0 place-items-center rounded-full text-sm font-semibold ${done ? 'bg-[var(--color-success-soft)] text-[var(--color-success)]' : 'bg-[var(--color-bg-soft)] text-[var(--color-text-muted)]'}`}>
                {done ? <Check size={18} /> : index + 1}
              </span>
              <span className="flex-1 font-semibold">{name}</span>
              <span className="flex items-center gap-2 text-xs font-medium text-[var(--color-text-muted)]">
                {done ? 'Approved' : <><Lock size={14} />Locked</>}
              </span>
            </div>
          );
        }

        return (
          <details key={id} open aria-current="step" className="group rounded-[2rem] border border-[var(--color-accent)] bg-[var(--color-surface)]">
            <summary className="flex cursor-pointer list-none items-center gap-3 rounded-[2rem] bg-[var(--color-accent-soft)] px-4 py-3 group-open:rounded-b-none sm:px-5 [&::-webkit-details-marker]:hidden">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--color-accent)] text-sm font-bold text-black">{index + 1}</span>
              <span className="flex-1 font-semibold">{name}</span>
              <span className="text-xs font-semibold text-[var(--color-accent-ink)]">{done ? 'Approved' : projectSubmissionPendingReview ? 'In review' : 'Current'}</span>
              <ChevronDown size={18} className="group-open:rotate-180" />
            </summary>
            {editor}
          </details>
        );
      })}
    </div>
  );
}
