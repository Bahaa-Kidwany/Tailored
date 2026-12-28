import React, { useState, useMemo, useEffect, useRef } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { TailoredIcon } from '../brand/TailoredIcons';
import { AtelierFrenchCurveBackdrop } from '../brand/BrandElements';
import {
  AtelierPreviewDrawer,
  type AtelierPreviewData,
} from '../components/studio/AtelierPreviewDrawer';
import { buildParsedCvSnapshot } from '../utils/cvSnapshotBuilder';
import { SavedRoleDropdown } from '../components/common/SavedRoleDropdown';
import {
  TypewriterDropPlaceholder,
  type TypewriterPromptItem,
} from '../components/common/TypewriterDropPlaceholder';
import type { AiProposalItem } from '../components/common/CalmAiCoachSidecar';
import { EMPTY_PROFILE } from '../services/profileApi';
import { cleanCompanyName, cleanTargetJobTitle, CvFitAPI } from '../services/cvFitApi';
import {
  CoverLetterAPI,
  type CoverLetterItem,
  type EmailConnectionStatus,
  type EmailProvider,
} from '../services/coverLetterApi';
import { extractEmail, resolveServerJobId, type JobItem } from '../services/jobsApi';
import { evaluateAllPersonas } from '../utils/fitEngine';
import {
  composeTailoredOutreachDraft,
  parseCoverLetterDropInput,
} from '../utils/coverLetterTargetParser';

type CoverLetterTone = 'Executive' | 'Technical' | 'Impact-Driven' | 'Founder-Direct';

const COVER_LETTER_DROP_PROMPTS: TypewriterPromptItem[] = [
  { icon: 'link', text: 'Paste a job link...' },
  { icon: 'cv', text: 'Paste a full job description...' },
  { icon: 'image', text: 'Drop or Ctrl+V a job post screenshot...' },
  { icon: 'coverLetter', text: 'Describe a role & recruiter email...' },
];

function buildQuickRoleCoverLetterRecord(params: {
  job: JobItem;
  fullName: string;
  phoneDisplay: string;
  primaryCompany: string;
}): { doc: CoverLetterItem; paragraphs: string[] } {
  const cleanCo = cleanCompanyName(params.job.company_name);
  const cleanRole = cleanTargetJobTitle(params.job.title);
  const paragraphs = [
    `Dear ${cleanCo} Hiring Team,`,
    `Having architected production services in ${params.job.parsed_skills.slice(0, 3).join(', ') || 'Python, FastAPI, Docker'
    }, I can contribute immediately to ${cleanCo}'s ${cleanRole} roadmap.`,
    `Most recently at ${params.primaryCompany}, I delivered end-to-end modeling and low-latency API orchestration with measurable reliability gains.`,
    `My tailored CV is attached for review—I'd welcome the chance to connect.`,
    `Best,\n${params.fullName} · ${params.phoneDisplay}`,
  ];
  const doc: CoverLetterItem = {
    doc_id: `cl_${Date.now()}`,
    job_id: params.job.id,
    company_name: cleanCo,
    job_title: cleanRole,
    recipient_email: params.job.recruiter_email || extractEmail(params.job.raw_description || '') || null,
    source_label: 'Saved Role',
    subject_line: `Application: ${cleanRole} (${cleanCo}) — ${params.fullName}`,
    body_markdown: paragraphs.join('\n\n'),
    created_at: new Date().toISOString(),
  };
  return { doc, paragraphs };
}

function buildBlankManualCoverLetterRecord(params: {
  fullName: string;
  phoneDisplay: string;
}): { doc: CoverLetterItem; paragraphs: string[] } {
  const stamp = Date.now();
  const paragraphs = [
    'Dear Hiring Team,',
    'I am writing to express my strong interest in joining your engineering team and contributing immediate production impact.',
    'My tailored CV is attached for reference—I look forward to connecting.',
    `Best,\n${params.fullName} · ${params.phoneDisplay}`,
  ];
  const doc: CoverLetterItem = {
    doc_id: `cl_manual_${stamp}`,
    job_id: null,
    company_name: 'Custom Recipient',
    job_title: 'Blank Outreach Draft',
    recipient_email: '',
    source_label: 'Blank Canvas',
    subject_line: `Application — ${params.fullName}`,
    body_markdown: paragraphs.join('\n\n'),
    created_at: new Date().toISOString(),
  };
  return { doc, paragraphs };
}

function formatShortHistoryDate(iso?: string): string {
  if (!iso) return 'Draft';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Draft';
  const diffDays = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (diffDays <= 0) return 'Today';
  if (diffDays === 1) return '1d ago';
  if (diffDays < 14) return `${diffDays}d ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const CoverLetterStudioPage: React.FC = () => {
  const {
    goBack,
    currentSearch,
    currentProfile,
    activePersonaId,
    setActivePersonaId,
    activeRegionalPhone,
    setActiveRegionalPhone,
    activeStudioJob,
    setActiveStudioJob,
    activeStudioDoc,
    tailoredDocs,
    radarJobs,
    setRadarJobs,
    interestList,
    addToInterest,
    pipelineItems,
    ingestJobUrlOrText,
    coverLetters,
    saveCoverLetter,
    deleteCoverLetter,
    coverLetterEntryMode,
    setCoverLetterEntryMode,
    updateCoachThread,
    isAgentDrawerOpen,
    setIsAgentDrawerOpen,
    setCoachPageBridge,
    selectedCvByJob,
    setSelectedCvForJob,
    addToPipeline,
    openJobInStudio,
    openDocInStudio,
    requestCreditAction,
    isJobUnlocked,
    requireProfile,
    navigateTo,
    pushToast,
  } = useWorkspace();

  const profile = currentProfile?.profile || EMPTY_PROFILE;
  const activePersona =
    profile.career_personas.find((p) => p.persona_id === activePersonaId) ||
    profile.career_personas[0];
  const fullName = profile.personal_info.full_name || 'Candidate';
  const myEmail = profile.personal_info.primary_email || '';

  const historyLetters = useMemo(() => {
    const seen = new Set<string>();
    return coverLetters.filter((c) => {
      if (seen.has(c.doc_id)) return false;
      seen.add(c.doc_id);
      return true;
    });
  }, [coverLetters]);

  const urlJobId = useMemo(() => {
    const raw = new URLSearchParams(currentSearch).get('job_id');
    return raw ? Number(raw) : null;
  }, [currentSearch]);

  const [historyOpen, setHistoryOpen] = useState(true);
  const [isBlankMode, setIsBlankMode] = useState(false);
  const [selectedLetterDocId, setSelectedLetterDocId] = useState<string | null>(null);

  const activeLetter = useMemo<CoverLetterItem | null>(() => {
    if (isBlankMode) return null;
    if (selectedLetterDocId) {
      const hit = historyLetters.find((c) => c.doc_id === selectedLetterDocId);
      if (hit) return hit;
    }
    if (urlJobId) {
      return historyLetters.find((c) => c.job_id === urlJobId) || null;
    }
    return historyLetters[0] || null;
  }, [isBlankMode, selectedLetterDocId, historyLetters, urlJobId]);

  const showBlankDropCanvas = isBlankMode || (!activeLetter && !urlJobId);

  const allTargetOptions = useMemo(() => {
    const seen = new Set<number>();
    return [...(activeStudioJob ? [activeStudioJob] : []), ...interestList, ...radarJobs].filter((j) => {
      if (seen.has(j.id)) return false;
      seen.add(j.id);
      return true;
    });
  }, [activeStudioJob, interestList, radarJobs]);

  const displayJob = useMemo<JobItem>(() => {
    if (activeLetter?.job_id) {
      const matched =
        allTargetOptions.find((j) => j.id === activeLetter.job_id) ||
        pipelineItems.find((p) => p.job.id === activeLetter.job_id)?.job;
      if (matched) return matched;
    }
    if (activeLetter) {
      return {
        id: activeLetter.job_id || -1,
        source_id: activeLetter.doc_id,
        title: activeLetter.job_title || 'Tailored Outreach',
        company_name: activeLetter.company_name || 'Target Organization',
        location: 'MENA / Remote',
        url: '',
        raw_description: activeLetter.body_markdown,
        fit_score: 88,
        is_high_match: true,
        source_type: 'custom_drop',
        parsed_skills: [],
        responsibilities: [],
        location_type: 'Hybrid',
        created_at: activeLetter.created_at,
        recruiter_email: activeLetter.recipient_email || null,
      };
    }
    return (
      activeStudioJob || {
        id: 0,
        source_id: 'blank',
        title: 'Target Role',
        company_name: 'No Role Selected',
        location: '',
        url: '',
        raw_description: '',
        fit_score: 0,
        is_high_match: false,
        source_type: 'manual',
        parsed_skills: [],
        responsibilities: [],
        location_type: 'Remote',
        created_at: '',
      }
    );
  }, [activeLetter, allTargetOptions, pipelineItems, activeStudioJob]);

  const company = cleanCompanyName(activeLetter?.company_name || displayJob.company_name);
  const role = cleanTargetJobTitle(activeLetter?.job_title || displayJob.title);
  const existingPipelineItem = pipelineItems.find((p) => p.job.id === displayJob.id);

  const fitEval = useMemo(
    () => evaluateAllPersonas(displayJob, profile).best,
    [displayJob, profile]
  );

  const phoneDisplay =
    activeRegionalPhone === '+20'
      ? '+20 100 482 9102'
      : activeRegionalPhone === '+966'
        ? '+966 54 391 8820'
        : '+971 50 987 6543';

  const detectedRecipientEmail =
    activeLetter?.recipient_email ||
    existingPipelineItem?.recruiter_email ||
    displayJob.recruiter_email ||
    extractEmail(displayJob.raw_description || '') ||
    '';

  const defaultParagraphs = useMemo(() => {
    const prevCompany = activePersona?.experience_highlights[0]?.company || 'my previous team';
    if (coverLetterEntryMode === 'followup') {
      return [
        `Hi ${company} Hiring Team,`,
        `Following up briefly on my ${role} application and attached tailored CV sent earlier this week. I'd welcome a short technical chat to share recent ${displayJob.parsed_skills.slice(0, 2).join(' & ') || 'production architecture'
        } results from ${prevCompany}.`,
        `Best,\n${fullName} · ${phoneDisplay}`,
      ];
    }
    const fallbackBody =
      `Dear ${company} Hiring Team,\n\nHaving architected production services in ${displayJob.parsed_skills.slice(0, 3).join(', ') || 'relevant technologies'
      }, I can contribute immediately to ${company}'s ${role} roadmap.\n\nMost recently at ${prevCompany}, I delivered end-to-end systems with measurable reliability and throughput gains.\n\nMy tailored CV is attached for review—I'd welcome the chance to connect.\n\nBest,\n${fullName} · ${phoneDisplay}`;
    const raw = (activeLetter?.body_markdown || fallbackBody)
      .replace(/\r\n/g, '\n')
      .replace(/^(?:\s*Subject\s*:[^\n]*\n+)+/i, '')
      .replace(/\[(?:Candidate|Your)\s+Name\]/gi, fullName)
      .trim();
    const parts = raw
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    return parts.length > 0 ? parts : fallbackBody.split('\n\n');
  }, [
    coverLetterEntryMode,
    activeLetter,
    company,
    role,
    displayJob.parsed_skills,
    activePersona,
    fullName,
    phoneDisplay,
  ]);

  const [tone, setTone] = useState<CoverLetterTone>('Technical');
  const [hookFocus, setHookFocus] = useState('Measured throughput & clean production engineering');
  const [lengthMode, setLengthMode] = useState<'compact' | 'balanced'>('balanced');
  const [viewMode, setViewMode] = useState<'clean' | 'keywords'>('clean');

  const [toOverrides, setToOverrides] = useState<Record<string, string>>({});
  const [ccSelf, setCcSelf] = useState(true);
  const [markAppliedOnSend, setMarkAppliedOnSend] = useState(true);
  const [subjectOverrides, setSubjectOverrides] = useState<Record<string, string>>({});
  const [paraOverrides, setParaOverrides] = useState<Record<string, string[]>>({});
  const [toWarnPulse, setToWarnPulse] = useState(false);

  // Big Blank Canvas Drop Zone state (only active when starting a new blank letter)
  const [dropInput, setDropInput] = useState('');
  const [blankToEmail, setBlankToEmail] = useState('');
  const [blankCvId, setBlankCvId] = useState<string>('auto');
  const [blankCvMenuOpen, setBlankCvMenuOpen] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [attachedScreenshot, setAttachedScreenshot] = useState<{ name: string; previewUrl: string } | null>(null);
  const [isCreatingLetter, setIsCreatingLetter] = useState(false);

  const letterKey = activeLetter?.doc_id || `draft_${displayJob.id}`;
  const toEmail = toOverrides[letterKey] ?? detectedRecipientEmail;

  const subjectLine =
    subjectOverrides[letterKey] ??
    (coverLetterEntryMode === 'followup'
      ? `Following up: ${role} — ${fullName}`
      : activeLetter?.subject_line ?? `Application: ${role} — ${fullName}`);

  const paragraphs = paraOverrides[letterKey] ?? defaultParagraphs;

  const persistActiveLetterPatch = (
    patch: Partial<Pick<CoverLetterItem, 'subject_line' | 'body_markdown' | 'recipient_email'>>
  ) => {
    if (!activeLetter) return;
    saveCoverLetter({
      ...activeLetter,
      ...patch,
    });
  };

  const setToForLetter = (nextTo: string) => {
    setToOverrides((prev) => ({ ...prev, [letterKey]: nextTo }));
    persistActiveLetterPatch({ recipient_email: nextTo });
  };

  const setSubjectLine = (s: string) => {
    setSubjectOverrides((prev) => ({ ...prev, [letterKey]: s }));
    persistActiveLetterPatch({ subject_line: s });
  };

  const setParagraphs = (updater: (curr: string[]) => string[]) => {
    const currentList = paraOverrides[letterKey] ?? defaultParagraphs;
    const updatedList = updater(currentList);
    setParaOverrides((prev) => ({
      ...prev,
      [letterKey]: updatedList,
    }));
    persistActiveLetterPatch({ body_markdown: updatedList.join('\n\n') });
  };

  // Menus & Drawers
  const [identityMenuOpen, setIdentityMenuOpen] = useState(false);
  const [briefPopoverOpen, setBriefPopoverOpen] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const [activePreview, setActivePreview] = useState<AtelierPreviewData | null>(null);

  // Live Outbound Email Connection State
  const [emailConn, setEmailConn] = useState<EmailConnectionStatus | null>(null);
  const [emailConnLoading, setEmailConnLoading] = useState(true);
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [emailEditingCreds, setEmailEditingCreds] = useState(false);
  const [emailProvider, setEmailProvider] = useState<EmailProvider>('google_oauth');
  const [emailAddrInput, setEmailAddrInput] = useState('');
  const [emailDisplayInput, setEmailDisplayInput] = useState('');
  const [emailPassInput, setEmailPassInput] = useState('');
  const [emailHostInput, setEmailHostInput] = useState('smtp.gmail.com');
  const [emailPortInput, setEmailPortInput] = useState('587');
  const [emailUseTls, setEmailUseTls] = useState(true);
  const [emailModalError, setEmailModalError] = useState<string | null>(null);
  const [emailActionBusy, setEmailActionBusy] = useState<'connect' | 'verify' | 'test' | 'disconnect' | null>(null);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [deleteConfirmLetter, setDeleteConfirmLetter] = useState<CoverLetterItem | null>(null);

  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editBuffer, setEditBuffer] = useState('');
  const [focusedAnchor, setFocusedAnchor] = useState<{ id: string; label: string } | null>(null);
  const [highlightedAnchor, setHighlightedAnchor] = useState<string | null>(null);
  const [appliedAnchorId, setAppliedAnchorId] = useState<string | null>(null);
  const [fitPulse, setFitPulse] = useState(false);

  const headerRef = useRef<HTMLElement>(null);
  const attachWrapRef = useRef<HTMLDivElement>(null);
  const blankCvWrapRef = useRef<HTMLDivElement>(null);
  const sendWrapRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const blankTextareaRef = useRef<HTMLTextAreaElement>(null);
  const historyListRef = useRef<HTMLDivElement>(null);
  const toInputRef = useRef<HTMLInputElement>(null);
  const previewReqIdRef = useRef(0);

  const scrollHistoryToTop = () => {
    window.requestAnimationFrame(() => {
      if (historyListRef.current) {
        historyListRef.current.scrollTop = 0;
      }
    });
  };
  const anchorRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const appliedTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const warnTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setIdentityMenuOpen(false);
        setBriefPopoverOpen(false);
      }
      if (attachWrapRef.current && !attachWrapRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
      if (blankCvWrapRef.current && !blankCvWrapRef.current.contains(e.target as Node)) {
        setBlankCvMenuOpen(false);
      }
      if (sendWrapRef.current && !sendWrapRef.current.contains(e.target as Node)) {
        setSendMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIdentityMenuOpen(false);
        setBriefPopoverOpen(false);
        setAttachMenuOpen(false);
        setBlankCvMenuOpen(false);
        setSendMenuOpen(false);
        setEmailModalOpen(false);
        setDeleteConfirmLetter(null);
        setActivePreview(null);
        setEditingIdx(null);
        return;
      }
      const el = e.target as HTMLElement | null;
      const typing = el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable;
      if (typing) return;
      if (e.key === ']') {
        e.preventDefault();
        setIsAgentDrawerOpen(!isAgentDrawerOpen);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      if (appliedTimerRef.current) window.clearTimeout(appliedTimerRef.current);
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
      if (warnTimerRef.current) window.clearTimeout(warnTimerRef.current);
    };
  }, [isAgentDrawerOpen, setIsAgentDrawerOpen]);

  const refreshEmailConnection = async () => {
    setEmailConnLoading(true);
    try {
      const status = await CoverLetterAPI.getEmailConnection();
      setEmailConn(status);
    } catch {
      setEmailConn(null);
    } finally {
      setEmailConnLoading(false);
    }
  };

  useEffect(() => {
    void refreshEmailConnection();
    const onOAuthMessage = (event: MessageEvent) => {
      if (event.data?.type === 'tailored_email_oauth') {
        setEmailActionBusy(null);
        if (event.data.ok) {
          setEmailModalError(null);
          setEmailEditingCreds(false);
          void refreshEmailConnection();
          pushToast(`Verified and connected ${event.data.email || 'Google'} via OAuth2.`, { variant: 'success' });
        } else {
          const msg = event.data.error || 'Google OAuth connection failed.';
          setEmailModalError(msg);
          pushToast(msg, { variant: 'error' });
        }
      }
    };
    window.addEventListener('message', onOAuthMessage);
    return () => window.removeEventListener('message', onOAuthMessage);
  }, []);

  const matchingJobCv = useMemo(
    () => tailoredDocs.find((d) => d.job_id === displayJob.id) || null,
    [tailoredDocs, displayJob.id]
  );
  const selectedCvId =
    selectedCvByJob[displayJob.id] ?? (matchingJobCv ? matchingJobCv.doc_id : 'base');
  const selectedTailoredDoc =
    selectedCvId !== 'base' && selectedCvId !== 'none'
      ? tailoredDocs.find((d) => d.doc_id === selectedCvId) || matchingJobCv
      : null;

  const attachedCvLabel =
    selectedCvId === 'none'
      ? 'No CV attached (text pitch only)'
      : selectedTailoredDoc
        ? `${fullName.replace(/\s+/g, '_')}_CV_${cleanCompanyName(selectedTailoredDoc.company_name || company).replace(/\s+/g, '_')}.pdf`
        : `${fullName.replace(/\s+/g, '_')}_Base_CV.pdf`;

  const attachedCvScore =
    selectedCvId === 'none'
      ? null
      : selectedTailoredDoc?.fit_score ?? Math.round(fitEval.overallScore);

  const wordCount = useMemo(
    () => paragraphs.join(' ').trim().split(/\s+/).filter(Boolean).length,
    [paragraphs]
  );

  const openCvPreview = async (cvId: string) => {
    const reqId = ++previewReqIdRef.current;
    const doc = cvId !== 'base' ? tailoredDocs.find((d) => d.doc_id === cvId) || null : null;
    const matchedActiveDetail =
      activeStudioDoc && doc && activeStudioDoc.doc_id === doc.doc_id ? activeStudioDoc : null;

    const previewTitle = doc
      ? `${cleanCompanyName(doc.company_name || company)} · ${cleanTargetJobTitle(doc.job_title || role)}`
      : `${activePersona?.target_title || 'Master Profile'} · Base CV`;

    const initialSnapshot = buildParsedCvSnapshot({
      profile,
      personaId: doc?.persona_id || activePersona?.persona_id,
      activeRegionalPhone,
      docDetail: matchedActiveDetail,
      docSummary: doc,
    });

    const handleEditInStudio = () => {
      setActivePreview(null);
      if (doc) {
        void openDocInStudio(doc.doc_id);
      } else {
        setActiveStudioJob(displayJob);
        navigateTo(`/studio?job_id=${displayJob.id}`);
      }
    };

    const needsFetch = Boolean(doc && !matchedActiveDetail);

    setActivePreview({
      kind: 'cv',
      id: cvId,
      title: previewTitle,
      subtitle: doc ? `${doc.bullet_diffs_count} tailored bullets · ATS PDF Ready` : 'Master Profile Baseline · 0 cr',
      fitScore: doc?.fit_score ?? Math.round(fitEval.overallScore),
      cvDocument: initialSnapshot,
      loading: needsFetch,
      matchedSkills: doc?.parsed_skills || fitEval.matchedSkills,
      primaryActionLabel: selectedCvId === cvId ? 'Attached ✓' : 'Use This CV',
      onPrimaryAction: () => {
        setSelectedCvForJob(displayJob.id, cvId);
        setActivePreview(null);
        pushToast(`Attached ${doc ? cleanCompanyName(doc.company_name || company) : 'Base'} CV to outreach.`, {
          variant: 'success',
        });
      },
      secondaryActionLabel: 'Edit in CV Studio',
      onSecondaryAction: handleEditInStudio,
    });

    if (doc && needsFetch) {
      const fullDetail = await CvFitAPI.getCvFit(doc.doc_id);
      if (previewReqIdRef.current !== reqId) return;
      const hydratedSnapshot = fullDetail
        ? buildParsedCvSnapshot({
          profile,
          personaId: fullDetail.persona_id || doc.persona_id || activePersona?.persona_id,
          activeRegionalPhone,
          docDetail: fullDetail,
          docSummary: doc,
        })
        : initialSnapshot;
      setActivePreview((prev) =>
        prev && prev.kind === 'cv' && prev.id === cvId
          ? {
            ...prev,
            loading: false,
            cvDocument: hydratedSnapshot,
            subtitle:
              fullDetail?.bullet_diffs?.length
                ? `${fullDetail.bullet_diffs.length} tailored bullets · ATS PDF Ready`
                : prev.subtitle,
            matchedSkills:
              fullDetail?.parsed_skills?.length ? fullDetail.parsed_skills : prev.matchedSkills,
          }
          : prev
      );
    }
  };

  const openNewBlankLetter = () => {
    setIsBlankMode(true);
    setSelectedLetterDocId(null);
    setActivePreview(null);
    setDropInput('');
    setBlankToEmail('');
    setBlankCvMenuOpen(false);
    if (attachedScreenshot?.previewUrl) URL.revokeObjectURL(attachedScreenshot.previewUrl);
    setAttachedScreenshot(null);
    setEditingIdx(null);
    scrollHistoryToTop();
    window.requestAnimationFrame(() => blankTextareaRef.current?.focus());
  };

  const openHistoryLetter = (item: CoverLetterItem) => {
    setIsBlankMode(false);
    setSelectedLetterDocId(item.doc_id);
    setActivePreview(null);
    setEditingIdx(null);
    if (item.job_id) {
      const matched =
        allTargetOptions.find((j) => j.id === item.job_id) ||
        pipelineItems.find((p) => p.job.id === item.job_id)?.job;
      if (matched) setActiveStudioJob(matched);
    }
  };

  const handleGenerateFromBrief = () => {
    if (!requireProfile('generate a tailored cover letter')) return;
    const unlocked = isJobUnlocked(displayJob.id, 'cl');
    requestCreditAction({
      cost: unlocked ? 0 : 1,
      unlockKey: `cl_${displayJob.id}`,
      actionLabel: 'Generate Cover Letter',
      jobTarget: `${company} — ${role}`,
      onAuthorized: async () => {
        const res = await CoverLetterAPI.generateCoverLetter({
          base_cv_text: `${activePersona?.summary_bio || ''}\nFocus: ${hookFocus}`,
          job_id: displayJob.id > 0 ? displayJob.id : undefined,
          company_name: company,
          job_title: role,
          job_description_text: displayJob.raw_description,
          tone,
        });
        const chunks = res.coverLetter.body_markdown.split('\n\n');
        const finalChunks = lengthMode === 'compact' ? chunks.slice(0, 3) : chunks;
        const nextDoc: CoverLetterItem = {
          ...res.coverLetter,
          doc_id: activeLetter?.doc_id || res.coverLetter.doc_id,
          recipient_email: toEmail || activeLetter?.recipient_email || null,
          source_label: activeLetter?.source_label || 'Regenerated Brief',
          body_markdown: finalChunks.join('\n\n'),
        };
        setSubjectOverrides((prev) => ({ ...prev, [nextDoc.doc_id]: nextDoc.subject_line }));
        setParaOverrides((prev) => ({ ...prev, [nextDoc.doc_id]: finalChunks }));
        saveCoverLetter(nextDoc);
        setSelectedLetterDocId(nextDoc.doc_id);
        setIsBlankMode(false);
        setBriefPopoverOpen(false);
        pushToast('Generated tailored cover letter.', { variant: 'success' });
      },
    });
  };

  const handleUndoProposal = (prop: AiProposalItem) => {
    const pIdx = Number(prop.targetAnchorId.replace('para-', '')) || 1;
    setParagraphs((prev) => prev.map((x, i) => (i === pIdx ? prop.oldText : x)));
    pushToast('Reverted proposal change.');
  };

  const applyProposal = (prop: AiProposalItem) => {
    const pIdx = Number(prop.targetAnchorId.replace('para-', '')) || 1;
    setParagraphs((prev) => prev.map((p, i) => (i === pIdx ? prop.newText : p)));
    setAppliedAnchorId(prop.targetAnchorId);
    setFitPulse(true);
    if (appliedTimerRef.current) window.clearTimeout(appliedTimerRef.current);
    if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
    appliedTimerRef.current = window.setTimeout(() => setAppliedAnchorId(null), 1100);
    pulseTimerRef.current = window.setTimeout(() => setFitPulse(false), 700);
    pushToast('Applied edit to outreach pitch.', { variant: 'success' });
  };

  const handleLocateAnchor = (id: string) => {
    setHighlightedAnchor(id);
    setTimeout(() => {
      anchorRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 40);
    setTimeout(() => setHighlightedAnchor(null), 1600);
  };

  const bridgeRef = useRef({
    apply: applyProposal,
    undo: handleUndoProposal,
    locate: handleLocateAnchor,
    hover: setHighlightedAnchor,
    clearFocus: () => setFocusedAnchor(null),
  });
  useEffect(() => {
    bridgeRef.current = {
      apply: applyProposal,
      undo: handleUndoProposal,
      locate: handleLocateAnchor,
      hover: setHighlightedAnchor,
      clearFocus: () => setFocusedAnchor(null),
    };
  });

  const resolvedJobId = resolveServerJobId(displayJob.id, displayJob.server_id);
  const resolvedLetterId = activeLetter?.doc_id;

  useEffect(() => {
    setCoachPageBridge({
      surface: 'cover_letter',
      contextLabel: showBlankDropCanvas ? 'Cover Letter · New Letter' : `Cover Letter · ${company}`,
      jobId: showBlankDropCanvas ? undefined : resolvedJobId,
      docId: showBlankDropCanvas ? undefined : resolvedLetterId,
      focusedAnchor,
      onClearFocusedAnchor: () => bridgeRef.current.clearFocus(),
      onApplyProposal: (prop) => bridgeRef.current.apply(prop),
      onUndoProposal: (prop) => bridgeRef.current.undo(prop),
      onHoverProposal: (anchorId) => bridgeRef.current.hover(anchorId),
      onLocateAnchor: (anchorId) => bridgeRef.current.locate(anchorId),
      starterPrompts: showBlankDropCanvas
        ? ['Show my available CVs', 'Check pipeline follow-ups', 'Show matching jobs']
        : ['Sharpen opening', 'Show my available CVs', 'Check pipeline follow-ups'],
      modes: ['Surgical', 'Executive', 'Metrics+'],
    });
    return () => setCoachPageBridge(null);
  }, [showBlankDropCanvas, company, resolvedJobId, resolvedLetterId, focusedAnchor, setCoachPageBridge]);

  const downloadAttachedCv = async () => {
    if (selectedCvId === 'none') return;
    if (selectedTailoredDoc) {
      const detail = await CvFitAPI.getCvFit(selectedTailoredDoc.doc_id);
      if (detail) {
        await CvFitAPI.downloadArtifact(detail, 'pdf');
        return;
      }
    }
    const blob = new Blob(
      [`Tailored ATS Resume — ${fullName}\nRole: ${role} @ ${company}\n${activePersona?.summary_bio || ''}`],
      { type: 'text/plain' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = attachedCvLabel.replace(/\.pdf$/, '.txt');
    a.click();
    URL.revokeObjectURL(url);
  };

  const commitOutreachToWorkspace = () => {
    const bodyMd = paragraphs.join('\n\n');
    const saved: CoverLetterItem = {
      doc_id: activeLetter?.doc_id || `cl_${Date.now()}`,
      job_id: displayJob.id > 0 ? displayJob.id : null,
      company_name: company,
      job_title: role,
      recipient_email: toEmail || null,
      source_label: activeLetter?.source_label || 'Outreach Composer',
      subject_line: subjectLine,
      body_markdown: bodyMd,
      created_at: activeLetter?.created_at || new Date().toISOString(),
    };
    saveCoverLetter(saved);
    setSelectedLetterDocId(saved.doc_id);
    setIsBlankMode(false);
    if (markAppliedOnSend) {
      addToPipeline(displayJob, 'applied', toEmail || null, {
        tailoredCvDocId: selectedCvId !== 'none' && selectedCvId !== 'base' ? selectedCvId : null,
        coverLetter: saved,
        silent: true,
      });
    }
  };

  const attachImageFile = (file: File) => {
    if (attachedScreenshot?.previewUrl) {
      URL.revokeObjectURL(attachedScreenshot.previewUrl);
    }
    const previewUrl = URL.createObjectURL(file);
    setAttachedScreenshot({ name: file.name || 'screenshot.png', previewUrl });
    pushToast('Screenshot attached — click Create Tailored Letter.', { variant: 'info' });
  };

  const handleDropZonePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) {
          attachImageFile(file);
        } else {
          setAttachedScreenshot({ name: 'pasted-screenshot.png', previewUrl: '' });
          pushToast('Screenshot captured — click Create Tailored Letter.', { variant: 'info' });
        }
        return;
      }
    }
  };

  const handleDropZoneDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);

    const files = Array.from(e.dataTransfer?.files || []);
    const imgFile = files.find((f) => f.type.startsWith('image/'));
    if (imgFile) {
      attachImageFile(imgFile);
      return;
    }
    const txtFile = files.find((f) => /\.(txt|md)$/i.test(f.name) || f.type.startsWith('text/'));
    if (txtFile) {
      const content = await txtFile.text();
      setDropInput((prev) => (prev.trim() ? `${prev.trim()}\n${content}` : content));
      return;
    }
    const droppedText = e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain');
    if (droppedText?.trim()) {
      setDropInput((prev) => (prev.trim() ? `${prev.trim()}\n${droppedText.trim()}` : droppedText.trim()));
    }
  };

  const handleCreateNewLetterFromDrop = async () => {
    if (!dropInput.trim() && !attachedScreenshot) return;
    setIsCreatingLetter(true);
    try {
      const parsed = parseCoverLetterDropInput({
        rawText: dropInput,
        hasScreenshot: Boolean(attachedScreenshot),
        screenshotName: attachedScreenshot?.name,
      });

      let targetJob: JobItem;
      if (parsed.sourceKind === 'link' || parsed.sourceKind === 'jd') {
        const ingested = await ingestJobUrlOrText(dropInput.trim(), { onlySaveInterest: true });
        if (ingested) {
          const fallbackComp = ingested.company_name === 'Target Organization';
          targetJob = {
            ...ingested,
            company_name: fallbackComp && parsed.company !== 'Target Team' ? parsed.company : ingested.company_name,
            title:
              parsed.role && parsed.role !== 'Senior AI & Data Engineer' && ingested.title === 'Custom Target Role'
                ? parsed.role
                : ingested.title,
            recruiter_email: ingested.recruiter_email || parsed.recipientEmail || null,
            parsed_skills: ingested.parsed_skills.length > 0 ? ingested.parsed_skills : parsed.skills,
          };
          setRadarJobs((prev) => prev.map((j) => (j.id === targetJob.id ? targetJob : j)));
        } else {
          targetJob = {
            id: Date.now(),
            source_id: `drop_${Date.now()}`,
            title: parsed.role,
            company_name: parsed.company,
            location: parsed.location,
            url: parsed.url,
            raw_description: parsed.summaryDescription,
            fit_score: 89,
            is_high_match: true,
            source_type: parsed.sourceKind === 'link' ? 'url_ingest' : 'custom_drop',
            parsed_skills: parsed.skills,
            responsibilities: [`Deliver production impact as ${parsed.role} at ${parsed.company}`],
            location_type: parsed.location.toLowerCase().includes('remote') ? 'Remote' : 'Hybrid',
            created_at: new Date().toISOString(),
            recruiter_email: parsed.recipientEmail || null,
          };
          setRadarJobs((prev) => [targetJob, ...prev]);
          addToInterest(targetJob);
        }
      } else {
        targetJob = {
          id: Date.now(),
          source_id: `drop_${Date.now()}`,
          title: parsed.role,
          company_name: parsed.company,
          location: parsed.location,
          url: parsed.url,
          raw_description: parsed.summaryDescription,
          fit_score: 91,
          is_high_match: true,
          source_type: parsed.sourceKind === 'screenshot' ? 'screenshot_ocr' : 'custom_brief',
          parsed_skills: parsed.skills,
          responsibilities: [
            `Drive ${parsed.role} delivery with ${parsed.skills.slice(0, 3).join(', ')}`,
          ],
          location_type: parsed.location.toLowerCase().includes('remote') ? 'Remote' : 'Hybrid',
          created_at: new Date().toISOString(),
          recruiter_email: parsed.recipientEmail || null,
        };
        setRadarJobs((prev) => [targetJob, ...prev]);
        addToInterest(targetJob);
      }

      const drafted = composeTailoredOutreachDraft({
        target: parsed,
        fullName,
        phoneDisplay,
        primaryCompany: activePersona?.experience_highlights[0]?.company || 'my previous team',
        primarySummary:
          activePersona?.summary_bio ||
          'Experienced engineer focused on reliable production delivery.',
        tone,
        entryMode: coverLetterEntryMode,
      });

      const finalRecipient = blankToEmail.trim() || parsed.recipientEmail || targetJob.recruiter_email || '';
      const newDoc: CoverLetterItem = {
        doc_id: `cl_${Date.now()}`,
        job_id: targetJob.id,
        company_name: cleanCompanyName(targetJob.company_name),
        job_title: cleanTargetJobTitle(targetJob.title),
        recipient_email: finalRecipient || null,
        source_label: parsed.sourceLabel,
        subject_line: drafted.subjectLine,
        body_markdown: drafted.paragraphs.join('\n\n'),
        created_at: new Date().toISOString(),
      };

      saveCoverLetter(newDoc);
      setActiveStudioJob(targetJob);
      setSelectedLetterDocId(newDoc.doc_id);
      if (blankCvId !== 'auto') {
        setSelectedCvForJob(targetJob.id, blankCvId);
      }
      setIsBlankMode(false);
      scrollHistoryToTop();
      setSubjectOverrides((prev) => ({ ...prev, [newDoc.doc_id]: drafted.subjectLine }));
      setParaOverrides((prev) => ({ ...prev, [newDoc.doc_id]: drafted.paragraphs }));
      if (finalRecipient) {
        setToOverrides((prev) => ({ ...prev, [newDoc.doc_id]: finalRecipient }));
      }

      updateCoachThread('workspace_global', [], (curr) => [
        ...curr,
        {
          id: `drop_sync_${Date.now()}`,
          role: 'assistant',
          text: `Tailored a fresh cover letter for ${parsed.company} (${parsed.role}) from ${parsed.sourceLabel}${finalRecipient ? ` · To: ${finalRecipient}` : ''
            }${parsed.emphasis ? ` · Emphasizing ${parsed.emphasis}` : ''}. Ask me to sharpen any paragraph or pick a CV.`,
        },
      ]);

      setDropInput('');
      setBlankToEmail('');
      setBlankCvMenuOpen(false);
      if (attachedScreenshot?.previewUrl) URL.revokeObjectURL(attachedScreenshot.previewUrl);
      setAttachedScreenshot(null);
      setFitPulse(true);
      if (pulseTimerRef.current) window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = window.setTimeout(() => setFitPulse(false), 700);
      pushToast(`Created new tailored letter for ${newDoc.company_name}.`, {
        variant: 'success',
      });
    } finally {
      setIsCreatingLetter(false);
    }
  };

  const handleCreateBlankManualLetter = () => {
    if (!requireProfile('create a cover letter draft')) return;
    const { doc, paragraphs: blankParagraphs } = buildBlankManualCoverLetterRecord({
      fullName,
      phoneDisplay,
    });
    const manualRecipient = blankToEmail.trim();
    const docWithRecipient = manualRecipient ? { ...doc, recipient_email: manualRecipient } : doc;
    saveCoverLetter(docWithRecipient);
    setSelectedLetterDocId(docWithRecipient.doc_id);
    setIsBlankMode(false);
    scrollHistoryToTop();
    setSubjectOverrides((prev) => ({ ...prev, [docWithRecipient.doc_id]: docWithRecipient.subject_line }));
    setParaOverrides((prev) => ({ ...prev, [docWithRecipient.doc_id]: blankParagraphs }));
    if (manualRecipient) {
      setToOverrides((prev) => ({ ...prev, [docWithRecipient.doc_id]: manualRecipient }));
    }
    setDropInput('');
    setBlankToEmail('');
    setBlankCvMenuOpen(false);
    if (attachedScreenshot?.previewUrl) URL.revokeObjectURL(attachedScreenshot.previewUrl);
    setAttachedScreenshot(null);
    pushToast('Opened a clean manual cover letter draft.', { variant: 'info' });
  };

  const handleCreateFromQuickRole = (job: JobItem) => {
    if (!requireProfile('draft a cover letter for this role')) return;
    const { doc: newDoc, paragraphs: bodyParagraphs } = buildQuickRoleCoverLetterRecord({
      job,
      fullName,
      phoneDisplay,
      primaryCompany: activePersona?.experience_highlights[0]?.company || 'my previous team',
    });
    const manualRecipient = blankToEmail.trim() || newDoc.recipient_email || '';
    const finalDoc = manualRecipient ? { ...newDoc, recipient_email: manualRecipient } : newDoc;
    saveCoverLetter(finalDoc);
    setActiveStudioJob(job);
    setSelectedLetterDocId(finalDoc.doc_id);
    if (blankCvId !== 'auto') {
      setSelectedCvForJob(job.id, blankCvId);
    }
    setIsBlankMode(false);
    scrollHistoryToTop();
    setSubjectOverrides((prev) => ({ ...prev, [finalDoc.doc_id]: finalDoc.subject_line }));
    setParaOverrides((prev) => ({ ...prev, [finalDoc.doc_id]: bodyParagraphs }));
    if (manualRecipient) {
      setToOverrides((prev) => ({ ...prev, [finalDoc.doc_id]: manualRecipient }));
    }
    setBlankToEmail('');
    setBlankCvMenuOpen(false);
    pushToast(`Created new tailored letter for ${cleanCompanyName(job.company_name)}.`, { variant: 'success' });
  };

  const applyProviderPreset = (prov: EmailProvider) => {
    setEmailProvider(prov);
    setEmailModalError(null);
    if (prov === 'google_oauth') {
      return;
    }
    if (prov === 'gmail') {
      setEmailHostInput('smtp.gmail.com');
      setEmailPortInput('587');
      setEmailUseTls(true);
    } else if (prov === 'outlook') {
      setEmailHostInput('smtp.office365.com');
      setEmailPortInput('587');
      setEmailUseTls(true);
    } else if (prov === 'yahoo') {
      setEmailHostInput('smtp.mail.yahoo.com');
      setEmailPortInput('587');
      setEmailUseTls(true);
    } else if (prov === 'icloud') {
      setEmailHostInput('smtp.mail.me.com');
      setEmailPortInput('587');
      setEmailUseTls(true);
    } else {
      setEmailHostInput('');
      setEmailPortInput('587');
      setEmailUseTls(true);
    }
  };

  const openEmailConnectionModal = (editCreds = false) => {
    setIdentityMenuOpen(false);
    setBriefPopoverOpen(false);
    setAttachMenuOpen(false);
    setSendMenuOpen(false);
    setBlankCvMenuOpen(false);
    setEmailModalError(null);
    setEmailEditingCreds(editCreds || !emailConn?.connected);
    setEmailAddrInput(emailConn?.email_address || myEmail || '');
    setEmailDisplayInput(emailConn?.display_name || fullName || '');
    setEmailPassInput('');
    const prov = ((emailConn?.provider as EmailProvider) || 'google_oauth');
    setEmailProvider(prov);
    setEmailHostInput(emailConn?.smtp_host || '');
    setEmailPortInput(String(emailConn?.smtp_port || 587));
    setEmailUseTls(emailConn?.use_tls ?? true);
    setEmailModalOpen(true);
  };

  const handleStartGoogleOAuth = async () => {
    setEmailModalError(null);
    setEmailActionBusy('connect');
    try {
      const { auth_url } = await CoverLetterAPI.startGoogleOAuth(window.location.origin);
      const popup = window.open(auth_url, 'tailored_google_oauth', 'width=520,height=660');
      if (!popup) {
        window.location.href = auth_url;
      }
    } catch (err) {
      setEmailActionBusy(null);
      const msg = err instanceof Error ? err.message : 'Unable to start Google OAuth2.';
      setEmailModalError(msg);
      pushToast(msg, { variant: 'error' });
    }
  };

  const handleConnectEmail = async () => {
    setEmailModalError(null);
    if (!emailAddrInput.trim() || !emailAddrInput.includes('@')) {
      setEmailModalError('Enter a valid email address.');
      return;
    }
    if (!emailPassInput.trim()) {
      setEmailModalError('Enter your App Password / SMTP password to verify live.');
      return;
    }
    setEmailActionBusy('connect');
    try {
      const status = await CoverLetterAPI.connectEmail({
        email_address: emailAddrInput.trim(),
        password: emailPassInput,
        provider: emailProvider,
        display_name: emailDisplayInput.trim(),
        smtp_host: emailHostInput.trim() || undefined,
        smtp_port: Number(emailPortInput) || 587,
        use_tls: emailUseTls,
      });
      setEmailConn(status);
      setEmailPassInput('');
      setEmailEditingCreds(false);
      pushToast(`Verified and connected ${status.email_address}.`, { variant: 'success' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to verify email credentials.';
      setEmailModalError(msg);
      pushToast(msg, { variant: 'error' });
    } finally {
      setEmailActionBusy(null);
    }
  };

  const handleVerifyEmailNow = async () => {
    setEmailModalError(null);
    setEmailActionBusy('verify');
    try {
      const status = await CoverLetterAPI.verifyEmailConnection();
      setEmailConn(status);
      pushToast(`Live SMTP check passed for ${status.email_address}.`, { variant: 'success' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Live verification failed.';
      setEmailModalError(msg);
      await refreshEmailConnection();
      pushToast(msg, { variant: 'error' });
    } finally {
      setEmailActionBusy(null);
    }
  };

  const handleSendTestEmail = async () => {
    setEmailModalError(null);
    setEmailActionBusy('test');
    try {
      const res = await CoverLetterAPI.sendTestEmail();
      await refreshEmailConnection();
      pushToast(`Test email sent to ${res.to_email} (${res.message_id}).`, { variant: 'success' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test email failed.';
      setEmailModalError(msg);
      pushToast(msg, { variant: 'error' });
    } finally {
      setEmailActionBusy(null);
    }
  };

  const handleDisconnectEmail = async () => {
    setEmailModalError(null);
    setEmailActionBusy('disconnect');
    try {
      await CoverLetterAPI.disconnectEmail();
      await refreshEmailConnection();
      setEmailEditingCreds(true);
      pushToast('Disconnected outbound email account.', { variant: 'info' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to disconnect email.';
      setEmailModalError(msg);
    } finally {
      setEmailActionBusy(null);
    }
  };

  const handleSendDirectEmail = async () => {
    if (!requireProfile('send cover letter emails')) return;
    if (!toEmail.trim() || !toEmail.includes('@')) {
      setToWarnPulse(true);
      if (warnTimerRef.current) window.clearTimeout(warnTimerRef.current);
      warnTimerRef.current = window.setTimeout(() => setToWarnPulse(false), 1800);
      toInputRef.current?.focus();
      pushToast('Add a valid recipient email in the To field.', { variant: 'warn' });
      return;
    }
    if (!emailConn?.connected || !emailConn?.verified) {
      pushToast('Connect and verify your sending email first.', { variant: 'warn' });
      openEmailConnectionModal(true);
      return;
    }
    const bodyText = paragraphs.join('\n\n');
    setSendingEmail(true);
    try {
      const res = await CoverLetterAPI.sendCoverLetterEmail({
        to_email: toEmail.trim(),
        subject: subjectLine,
        body_text: bodyText,
        cc_self: ccSelf,
        cv_doc_id: selectedCvId !== 'none' && selectedCvId !== 'base' ? selectedCvId : undefined,
        cover_letter_doc_id: activeLetter?.doc_id,
        attachment_filename: selectedCvId !== 'none' ? attachedCvLabel : undefined,
      });
      await refreshEmailConnection();
      commitOutreachToWorkspace();
      pushToast(
        res.attachment_name
          ? `Sent from ${res.from_email} to ${res.to_email} with ${res.attachment_name}.`
          : `Sent from ${res.from_email} to ${res.to_email}.`,
        { variant: 'success' }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send email.';
      pushToast(msg, { variant: 'error' });
    } finally {
      setSendingEmail(false);
    }
  };

  const handleOpenGmailWebFallback = async () => {
    if (!requireProfile('send cover letter outreach')) return;
    if (!toEmail.trim()) {
      setToWarnPulse(true);
      if (warnTimerRef.current) window.clearTimeout(warnTimerRef.current);
      warnTimerRef.current = window.setTimeout(() => setToWarnPulse(false), 1800);
      toInputRef.current?.focus();
      pushToast('Add a recipient email in the To field.', { variant: 'warn' });
      return;
    }
    const bodyText = paragraphs.join('\n\n');
    await downloadAttachedCv();
    try {
      await navigator.clipboard.writeText(bodyText);
    } catch {
      // ignore clipboard permissions
    }
    const url = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(toEmail)}&su=${encodeURIComponent(
      subjectLine
    )}&body=${encodeURIComponent(bodyText)}${ccSelf && (emailConn?.email_address || myEmail) ? `&cc=${encodeURIComponent(emailConn?.email_address || myEmail)}` : ''}`;
    window.open(url, '_blank');
    commitOutreachToWorkspace();
    setSendMenuOpen(false);
    pushToast(
      selectedCvId === 'none'
        ? 'Opened Gmail Web compose & logged Applied.'
        : `Opened Gmail Web compose & downloaded ${attachedCvLabel} to attach.`,
      { variant: 'success' }
    );
  };

  const handleCopyAll = async () => {
    if (!requireProfile('copy tailored outreach')) return;
    const bundle = `${toEmail.trim() ? `To: ${toEmail}\n` : ''}Subject: ${subjectLine}\n\n${paragraphs.join('\n\n')}`;
    await navigator.clipboard.writeText(bundle);
    pushToast('Copied outreach pitch to clipboard.', { variant: 'success' });
  };

  const renderHighlighted = (text: string) => {
    if (viewMode === 'clean') return text;
    const keywords = displayJob.parsed_skills.slice(0, 6);
    if (keywords.length === 0) return text;
    const parts = text.split(
      new RegExp(`(${keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
    );
    return parts.map((part, idx) =>
      keywords.some((k) => k.toLowerCase() === part.toLowerCase()) ? (
        <mark
          key={idx}
          style={{
            background: 'var(--mist)',
            color: 'var(--ink)',
            padding: '1px 4px',
            borderRadius: 3,
            fontWeight: 600,
          }}
        >
          {part}
        </mark>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  };

  const letterPane = (
    <div className="t-atelier-workbench t-cl-workbench">
      <AtelierPreviewDrawer preview={activePreview} onClose={() => setActivePreview(null)} />

      <div className="t-atelier-desk-scroll">
        {showBlankDropCanvas ? (
          <div className="t-cl-stationery-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, marginBottom: 5 }}>
                  <TailoredIcon name="coverLetter" size={14} color="var(--dye)" />
                  <span className="t-mono" style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.09em', color: 'var(--dye)' }}>
                    NEW OUTREACH LETTER
                  </span>
                </div>
                <h2 style={{ fontFamily: 'var(--font-voice)', fontSize: 23, fontWeight: 540, color: 'var(--ink)', margin: 0, letterSpacing: '-0.02em' }}>
                  Drop anything to start a fresh letter
                </h2>
              </div>

              <div ref={blankCvWrapRef} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', position: 'relative' }}>
                {(['pitch', 'letter', 'followup'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`t-atelier-stage-pill ${coverLetterEntryMode === m ? 't-atelier-stage-pill--active' : ''}`}
                    onClick={() => setCoverLetterEntryMode(m)}
                  >
                    {m === 'pitch' ? 'Email Pitch' : m === 'letter' ? 'Formal Letter' : 'Follow-Up'}
                  </button>
                ))}

                <button
                  type="button"
                  className="t-cl-stationery-pill"
                  onClick={() => setBlankCvMenuOpen((v) => !v)}
                  title="Choose which CV to pair with this letter"
                >
                  <TailoredIcon name="cv" size={12} color="var(--dye)" />
                  <span>
                    {blankCvId === 'auto'
                      ? 'Pair CV: Auto'
                      : blankCvId === 'base'
                        ? 'Pair CV: Base'
                        : blankCvId === 'none'
                          ? 'Email Only'
                          : `Pair: ${cleanCompanyName(tailoredDocs.find((d) => d.doc_id === blankCvId)?.company_name || 'CV')}`}
                  </span>
                  <TailoredIcon name="chevronDown" size={10} color="var(--n700)" />
                </button>

                {blankCvMenuOpen && (
                  <div className="t-popover" style={{ top: 'calc(100% + 6px)', right: 0, width: 256, zIndex: 45 }}>
                    <div className="t-atelier-popover-label">CV Pairing for New Letter</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                      <button
                        type="button"
                        className={`t-atelier-menu-row ${blankCvId === 'auto' ? 't-atelier-menu-row--active' : ''}`}
                        onClick={() => {
                          setBlankCvId('auto');
                          setBlankCvMenuOpen(false);
                        }}
                      >
                        <span>Auto-match best CV</span>
                      </button>
                      <button
                        type="button"
                        className={`t-atelier-menu-row ${blankCvId === 'base' ? 't-atelier-menu-row--active' : ''}`}
                        onClick={() => {
                          setBlankCvId('base');
                          setBlankCvMenuOpen(false);
                        }}
                      >
                        <span>{activePersona?.target_title || 'Master'} · Base CV (0 cr)</span>
                      </button>
                      {tailoredDocs.slice(0, 5).map((doc) => (
                        <button
                          key={doc.doc_id}
                          type="button"
                          className={`t-atelier-menu-row ${blankCvId === doc.doc_id ? 't-atelier-menu-row--active' : ''}`}
                          onClick={() => {
                            setBlankCvId(doc.doc_id);
                            setBlankCvMenuOpen(false);
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {cleanCompanyName(doc.company_name || 'CV')} · {cleanTargetJobTitle(doc.job_title)}
                          </span>
                        </button>
                      ))}
                      <button
                        type="button"
                        className={`t-atelier-menu-row ${blankCvId === 'none' ? 't-atelier-menu-row--active' : ''}`}
                        onClick={() => {
                          setBlankCvId('none');
                          setBlankCvMenuOpen(false);
                        }}
                      >
                        <span>No CV (email pitch only)</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div
              className={`t-cl-stationery-well ${isDraggingOver ? 't-cl-drop-well--dragging' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingOver(true);
              }}
              onDragLeave={() => setIsDraggingOver(false)}
              onDrop={handleDropZoneDrop}
            >
              <div className="t-cl-stationery-to-row">
                <label
                  htmlFor="cl-blank-to-input"
                  className="t-mono"
                  style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--n500)', flexShrink: 0 }}
                >
                  To
                </label>
                <input
                  id="cl-blank-to-input"
                  type="email"
                  className="t-cl-stationery-to-input"
                  placeholder="recruiter@company.com (optional — auto-detected from paste)"
                  value={blankToEmail}
                  onChange={(e) => setBlankToEmail(e.target.value)}
                />
              </div>

              <div className="t-cl-drop-input-wrap" style={{ minHeight: 112 }}>
                <TypewriterDropPlaceholder
                  tone="light"
                  items={COVER_LETTER_DROP_PROMPTS}
                  visible={!dropInput && !attachedScreenshot}
                />
                <textarea
                  ref={blankTextareaRef}
                  id="cl-blank-drop-input"
                  aria-label="Drop a job link, job description, screenshot, or freeform brief"
                  rows={5}
                  className="t-cl-stationery-textarea"
                  placeholder=""
                  value={dropInput}
                  onChange={(e) => setDropInput(e.target.value)}
                  onPaste={handleDropZonePaste}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateNewLetterFromDrop();
                    }
                  }}
                />
              </div>

              {attachedScreenshot && (
                <div className="t-cl-drop-thumb">
                  {attachedScreenshot.previewUrl ? (
                    <img src={attachedScreenshot.previewUrl} alt="Attached target screenshot" />
                  ) : (
                    <TailoredIcon name="cv" size={16} color="var(--kraft)" />
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontWeight: 600 }}>{attachedScreenshot.name}</span>
                    <span className="t-mono" style={{ fontSize: 10.5, color: 'var(--kraft)' }}>
                      Screenshot attached
                    </span>
                  </div>
                  <button
                    type="button"
                    className="t-atelier-icon-btn"
                    style={{ width: 24, height: 24, color: 'var(--chalk)' }}
                    aria-label="Remove screenshot"
                    onClick={() => {
                      if (attachedScreenshot.previewUrl) URL.revokeObjectURL(attachedScreenshot.previewUrl);
                      setAttachedScreenshot(null);
                    }}
                  >
                    <TailoredIcon name="close" size={12} color="var(--chalk)" />
                  </button>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.txt,.md"
                style={{ display: 'none' }}
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.type.startsWith('image/')) {
                    attachImageFile(file);
                  } else {
                    const txt = await file.text();
                    setDropInput((prev) => (prev.trim() ? `${prev.trim()}\n${txt}` : txt));
                  }
                  e.target.value = '';
                }}
              />

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid rgba(26, 20, 18, 0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="t-cl-stationery-iconbtn"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <TailoredIcon name="upload" size={13} color="var(--ink)" />
                    <span>Attach Screenshot / File</span>
                  </button>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    className="t-atelier-btn-tonal"
                    onClick={handleCreateBlankManualLetter}
                  >
                    <span>Start Blank Email</span>
                  </button>
                  <button
                    type="button"
                    className="t-atelier-btn-primary"
                    disabled={isCreatingLetter || (!dropInput.trim() && !attachedScreenshot)}
                    onClick={() => void handleCreateNewLetterFromDrop()}
                  >
                    <TailoredIcon name="coverLetter" size={13} color="var(--ink)" />
                    <span>{isCreatingLetter ? 'Creating...' : 'Create Tailored Letter'}</span>
                  </button>
                </div>
              </div>
            </div>

            <SavedRoleDropdown
              tone="light"
              jobs={[...interestList, ...radarJobs]}
              profile={profile}
              onSelectRole={handleCreateFromQuickRole}
            />
          </div>
        ) : (
          <div className="t-outreach-card">
            {/* 1. Envelope Header: Channel Mode + Always-Editable To / Subject */}
            <div className="t-outreach-head">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {(['pitch', 'letter', 'followup'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`t-atelier-stage-pill ${coverLetterEntryMode === m ? 't-atelier-stage-pill--active' : ''
                        }`}
                      onClick={() => setCoverLetterEntryMode(m)}
                    >
                      {m === 'pitch' ? 'Email Pitch' : m === 'letter' ? 'Formal Letter' : 'Follow-Up'}
                    </button>
                  ))}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {(['clean', 'keywords'] as const).map((vm) => (
                    <button
                      key={vm}
                      type="button"
                      className={`t-atelier-stage-pill ${viewMode === vm ? 't-atelier-stage-pill--active' : ''}`}
                      onClick={() => setViewMode(vm)}
                    >
                      {vm === 'clean' ? 'Clean' : 'Keywords'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="t-outreach-field-row" style={{ justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <span className="t-outreach-field-label">From</span>
                  {emailConnLoading ? (
                    <span style={{ fontSize: 12.5, color: 'var(--n500)' }}>Checking mailbox connection...</span>
                  ) : emailConn?.connected && emailConn.verified ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                      <span
                        className="t-dash-tag t-dash-tag--green"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        <span className="t-signal-up" aria-hidden="true" />
                        <span>
                          Verified · {emailConn.provider === 'google_oauth' ? 'GOOGLE OAUTH2' : (emailConn.provider || 'smtp').toUpperCase()}
                        </span>
                      </span>
                      <span
                        className="t-mono"
                        style={{ fontSize: 12.5, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {emailConn.email_address}
                      </span>
                    </div>
                  ) : emailConn?.connected ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                      <span
                        className="t-dash-tag"
                        style={{ background: 'rgba(143, 29, 44, 0.08)', color: 'var(--alarm)', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                      >
                        <span className="t-signal-down" aria-hidden="true" />
                        <span>Verification Failed</span>
                      </span>
                      <span className="t-mono" style={{ fontSize: 12, color: 'var(--n700)' }}>
                        {emailConn.email_address}
                      </span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        className="t-dash-tag"
                        style={{ background: 'rgba(227, 154, 27, 0.14)', color: 'var(--ink)' }}
                      >
                        Not Connected
                      </span>
                      <span style={{ fontSize: 12.5, color: 'var(--n500)' }}>
                        Connect your email to send directly
                      </span>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className={emailConn?.connected && emailConn.verified ? 't-atelier-btn-tonal' : 't-atelier-btn-primary'}
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => openEmailConnectionModal(!emailConn?.connected || !emailConn.verified)}
                  >
                    {emailConn?.connected ? (emailConn.verified ? 'Manage' : 'Fix Connection') : 'Connect Email'}
                  </button>
                </div>
              </div>

              <div className={`t-outreach-field-row ${toWarnPulse ? 't-outreach-field-row--warn' : ''}`}>
                <label htmlFor="cl-to-input" className="t-outreach-field-label">
                  To
                </label>
                <input
                  ref={toInputRef}
                  id="cl-to-input"
                  name="recipientEmail"
                  className="t-outreach-field-input"
                  placeholder="recruiter@company.com (required to send directly)"
                  value={toEmail}
                  onChange={(e) => {
                    setToForLetter(e.target.value);
                    if (toWarnPulse) setToWarnPulse(false);
                  }}
                />
                {displayJob.url && (
                  <button
                    type="button"
                    className="t-atelier-btn-ghost"
                    style={{ padding: '2px 7px', fontSize: 11.5, color: 'var(--dye)' }}
                    title="Open source job listing"
                    onClick={() => window.open(displayJob.url, '_blank')}
                  >
                    <span>Listing</span>
                    <TailoredIcon name="external" size={11} color="var(--dye)" />
                  </button>
                )}
                <label
                  htmlFor="cl-cc-me"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 12,
                    color: 'var(--n500)',
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <input
                    id="cl-cc-me"
                    type="checkbox"
                    checked={ccSelf}
                    onChange={(e) => setCcSelf(e.target.checked)}
                  />
                  <span>CC me</span>
                </label>
              </div>

              <div className="t-outreach-field-row">
                <label htmlFor="cl-subject-input" className="t-outreach-field-label">
                  Subject
                </label>
                <input
                  id="cl-subject-input"
                  name="subjectLine"
                  className="t-outreach-field-input t-outreach-field-input--bold"
                  value={subjectLine}
                  onChange={(e) => setSubjectLine(e.target.value)}
                />
              </div>
            </div>

            {/* 2. Calm Interactive Prose Body */}
            <div className="t-outreach-body">
              {paragraphs.map((p, idx) => {
                const anchorId = `para-${idx}`;
                return (
                  <div
                    key={idx}
                    ref={(el) => {
                      anchorRefs.current[anchorId] = el;
                    }}
                    className={`t-atelier-bullet ${focusedAnchor?.id === anchorId ? 't-atelier-bullet--focused' : ''} ${highlightedAnchor === anchorId ? 't-atelier-bullet--highlighted' : ''
                      } ${appliedAnchorId === anchorId ? 't-atelier-bullet--applied' : ''}`}
                  >
                    <div className="t-atelier-microbar">
                      <button
                        type="button"
                        className="t-microbar-btn"
                        onClick={() => {
                          setIsAgentDrawerOpen(true);
                          setFocusedAnchor({ id: anchorId, label: `Paragraph ${idx + 1}` });
                        }}
                      >
                        Ask AI
                      </button>
                      <button
                        type="button"
                        className="t-microbar-btn"
                        onClick={() => {
                          setParagraphs((prev) =>
                            prev.map((x, i) => (i === idx ? `${x.split('.')[0].trim()}.` : x))
                          );
                          pushToast(`Condensed paragraph ${idx + 1}.`);
                        }}
                      >
                        Shorten
                      </button>
                      <button
                        type="button"
                        className="t-microbar-btn"
                        onClick={() => {
                          setEditingIdx(idx);
                          setEditBuffer(p);
                        }}
                      >
                        Edit
                      </button>
                    </div>

                    {editingIdx === idx ? (
                      <div>
                        <textarea
                          className="t-atelier-inline-input"
                          rows={4}
                          value={editBuffer}
                          onChange={(e) => setEditBuffer(e.target.value)}
                          style={{
                            fontSize: 14.5,
                            lineHeight: 1.58,
                            resize: 'vertical',
                          }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 }}>
                          <button type="button" className="t-atelier-btn-tonal" onClick={() => setEditingIdx(null)}>
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="t-atelier-btn-primary"
                            onClick={() => {
                              setParagraphs((prev) => prev.map((x, i) => (i === idx ? editBuffer : x)));
                              setEditingIdx(null);
                            }}
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p
                        style={{
                          margin: 0,
                          fontSize: 14.5,
                          lineHeight: 1.58,
                          color: 'var(--ink)',
                          cursor: 'text',
                          whiteSpace: 'pre-line',
                        }}
                        onClick={() => {
                          setEditingIdx(idx);
                          setEditBuffer(p);
                        }}
                      >
                        {renderHighlighted(p)}
                      </p>
                    )}
                  </div>
                );
              })}

              <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 2 }}>
                <span className="t-mono" style={{ fontSize: 11, color: 'var(--n500)' }}>
                  {wordCount} words · ~{Math.max(12, Math.round(wordCount / 4.2))}s skim
                </span>
              </div>
            </div>

            {/* 3. Docked Optional CV Attachment Tray (Choose, Preview, Edit in CV Studio, or Detach) */}
            <div className="t-outreach-attach-tray" ref={attachWrapRef}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <TailoredIcon name="cv" size={18} />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontWeight: 600,
                      fontSize: 13.5,
                      color: 'var(--ink)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {attachedCvLabel}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2, flexWrap: 'wrap' }}>
                    {attachedCvScore !== null && (
                      <span
                        className="t-mono"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: attachedCvScore >= 75 ? 'var(--green)' : 'var(--ink)',
                        }}
                      >
                        {attachedCvScore >= 75 && <span className="t-signal-up" aria-hidden="true" />}
                        <span>{Math.round(attachedCvScore)}% Fit</span>
                      </span>
                    )}
                    <span style={{ fontSize: 12, color: 'var(--n500)' }}>
                      {selectedTailoredDoc
                        ? 'Tailored CV · Attached'
                        : selectedCvId === 'base'
                          ? 'Baseline Profile PDF · 0 cr'
                          : 'Optional — send pitch without CV'}
                    </span>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                {selectedCvId !== 'none' && (
                  <>
                    <button
                      type="button"
                      className="t-atelier-icon-btn"
                      title="Quick preview CV"
                      aria-label="Preview CV"
                      onClick={() => openCvPreview(selectedCvId)}
                    >
                      <TailoredIcon name="eye" size={14} />
                    </button>
                    <button
                      type="button"
                      className="t-atelier-btn-tonal"
                      title="Open selected CV inside CV Studio to edit"
                      onClick={() => {
                        if (selectedTailoredDoc) {
                          openDocInStudio(selectedTailoredDoc.doc_id);
                        } else {
                          setActiveStudioJob(displayJob);
                          navigateTo(`/studio?job_id=${displayJob.id}`);
                        }
                      }}
                    >
                      <TailoredIcon name="edit" size={13} />
                      <span>Edit in CV Studio</span>
                    </button>
                    <button
                      type="button"
                      className="t-atelier-icon-btn"
                      title="Remove CV attachment (send email only)"
                      aria-label="Detach CV"
                      onClick={() => {
                        setSelectedCvForJob(displayJob.id, 'none');
                        pushToast('Removed CV attachment — email will send as text pitch only.');
                      }}
                    >
                      <TailoredIcon name="close" size={12} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() => setAttachMenuOpen((v) => !v)}
                >
                  <span>Choose CV</span>
                  <TailoredIcon name="chevronDown" size={11} />
                </button>
              </div>

              {attachMenuOpen && (
                <div className="t-outreach-attach-menu" role="menu" aria-label="Select CV to attach">
                  <div className="t-atelier-popover-label">Select Optional CV Attachment</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
                    {(() => {
                      const seenKeys = new Set<string>();
                      const uniqueDocs = tailoredDocs.filter((d) => {
                        const key = `${cleanCompanyName(d.company_name || '')}::${cleanTargetJobTitle(d.job_title || '')}`;
                        if (seenKeys.has(key)) return false;
                        seenKeys.add(key);
                        return true;
                      });
                      return uniqueDocs.map((doc) => {
                        const active = selectedCvId === doc.doc_id;
                        return (
                          <div key={doc.doc_id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <button
                              type="button"
                              className={`t-atelier-menu-row ${active ? 't-atelier-menu-row--active' : ''}`}
                              style={{ flex: 1 }}
                              onClick={() => {
                                setSelectedCvForJob(displayJob.id, doc.doc_id);
                                setAttachMenuOpen(false);
                              }}
                            >
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {cleanCompanyName(doc.company_name || company)} · {cleanTargetJobTitle(doc.job_title || role)}
                              </span>
                              <span className="t-mono" style={{ fontSize: 11, opacity: 0.8 }}>
                                {Math.round(doc.fit_score ?? 92)}%
                              </span>
                            </button>
                            <button
                              type="button"
                              className="t-atelier-icon-btn"
                              title="Preview CV"
                              onClick={() => {
                                setAttachMenuOpen(false);
                                openCvPreview(doc.doc_id);
                              }}
                            >
                              <TailoredIcon name="eye" size={13} />
                            </button>
                          </div>
                        );
                      });
                    })()}

                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <button
                        type="button"
                        className={`t-atelier-menu-row ${selectedCvId === 'base' ? 't-atelier-menu-row--active' : ''}`}
                        style={{ flex: 1 }}
                        onClick={() => {
                          setSelectedCvForJob(displayJob.id, 'base');
                          setAttachMenuOpen(false);
                        }}
                      >
                        <span>{activePersona?.target_title || 'Master'} · Base CV</span>
                        <span className="t-mono" style={{ fontSize: 11, opacity: 0.75 }}>0 cr</span>
                      </button>
                      <button
                        type="button"
                        className="t-atelier-icon-btn"
                        title="Preview Base CV"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          openCvPreview('base');
                        }}
                      >
                        <TailoredIcon name="eye" size={13} />
                      </button>
                    </div>

                    <button
                      type="button"
                      className={`t-atelier-menu-row ${selectedCvId === 'none' ? 't-atelier-menu-row--active' : ''}`}
                      onClick={() => {
                        setSelectedCvForJob(displayJob.id, 'none');
                        setAttachMenuOpen(false);
                      }}
                    >
                      <span>No CV attachment (email only)</span>
                    </button>
                  </div>

                  <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(26, 20, 18, 0.08)' }}>
                    <button
                      type="button"
                      className="t-atelier-btn-primary"
                      style={{ width: '100%', justifyContent: 'center' }}
                      onClick={() => {
                        setAttachMenuOpen(false);
                        openJobInStudio(displayJob);
                      }}
                    >
                      <span>Tailor New CV for {company} ({isJobUnlocked(displayJob.id, 'cv') ? '0 cr' : '1 cr'})</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 4. Bottom Action Bar — Primary Action = Send Email Directly (CV Optional) */}
            <div className="t-outreach-footer">
              <label
                htmlFor="cl-mark-applied"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  fontSize: 12.5,
                  color: 'var(--n700)',
                  cursor: 'pointer',
                }}
              >
                <input
                  id="cl-mark-applied"
                  type="checkbox"
                  checked={markAppliedOnSend}
                  onChange={(e) => setMarkAppliedOnSend(e.target.checked)}
                />
                <span>Mark Applied in Pipeline</span>
              </label>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }} ref={sendWrapRef}>
                <button type="button" className="t-atelier-btn-tonal" onClick={handleCopyAll}>
                  <TailoredIcon name="copy" size={13} />
                  <span>Copy All</span>
                </button>

                <button
                  type="button"
                  className="t-atelier-btn-primary"
                  disabled={sendingEmail}
                  onClick={handleSendDirectEmail}
                >
                  <TailoredIcon name="send" size={13} color="var(--ink)" />
                  <span>
                    {sendingEmail
                      ? 'Sending...'
                      : selectedCvId !== 'none'
                        ? 'Send Email + CV'
                        : 'Send Email'}
                  </span>
                </button>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  style={{ padding: '7px 9px' }}
                  aria-label="More send options"
                  onClick={() => setSendMenuOpen((v) => !v)}
                >
                  <TailoredIcon name="chevronDown" size={12} />
                </button>

                {sendMenuOpen && (
                  <div className="t-popover" style={{ bottom: 44, right: 0, top: 'auto', width: 244, padding: 8 }}>
                    <button
                      type="button"
                      className="t-atelier-menu-row"
                      onClick={handleOpenGmailWebFallback}
                    >
                      Open in Gmail Web (Fallback)
                    </button>
                    <button
                      type="button"
                      className="t-atelier-menu-row"
                      onClick={async () => {
                        await downloadAttachedCv();
                        window.location.href = `mailto:${encodeURIComponent(toEmail)}?subject=${encodeURIComponent(
                          subjectLine
                        )}&body=${encodeURIComponent(paragraphs.join('\n\n'))}`;
                        commitOutreachToWorkspace();
                        setSendMenuOpen(false);
                      }}
                    >
                      Default Mail Client (mailto)
                    </button>
                    <button
                      type="button"
                      className="t-atelier-menu-row"
                      onClick={() => {
                        const blob = new Blob([`${subjectLine}\n\n${paragraphs.join('\n\n')}`], {
                          type: 'text/plain',
                        });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `Cover_Letter_${company.replace(/\s+/g, '_')}.txt`;
                        a.click();
                        URL.revokeObjectURL(url);
                        setSendMenuOpen(false);
                        pushToast('Downloaded cover letter text.');
                      }}
                    >
                      Download .txt Letter
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {!isAgentDrawerOpen && (
        <div className="t-atelier-coach-reopen">
          <button
            type="button"
            className="t-atelier-export-btn"
            onClick={() => setIsAgentDrawerOpen(true)}
          >
            <TailoredIcon name="chat" size={14} color="var(--ink)" />
            <span>Open Tailored Coach</span>
          </button>
        </div>
      )}
    </div>
  );

  const historyPanel = (
    <aside
      className={`t-cl-history-rail ${!historyOpen ? 't-cl-history-rail--collapsed' : ''}`}
      aria-label="Tailored Cover Letters History"
    >
      <div className="t-cl-history-head">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: historyOpen ? 'space-between' : 'center',
            gap: 8,
          }}
        >
          {historyOpen && (
            <span
              style={{
                fontFamily: 'var(--font-voice)',
                fontSize: 16,
                fontWeight: 540,
                color: 'var(--chalk)',
                letterSpacing: '-0.02em',
                whiteSpace: 'nowrap',
              }}
            >
              Cover Letters
            </span>
          )}
          <button
            type="button"
            className="t-atelier-icon-btn"
            style={{ width: 26, height: 26, color: 'var(--chalk)', opacity: 0.78 }}
            title={historyOpen ? 'Collapse Cover Letters rail' : 'Expand Cover Letters rail'}
            aria-label={historyOpen ? 'Collapse Cover Letters rail' : 'Expand Cover Letters rail'}
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <TailoredIcon name={historyOpen ? 'collapse' : 'expand'} size={14} color="var(--chalk)" />
          </button>
        </div>

        {historyOpen ? (
          <button
            type="button"
            className="t-atelier-btn-primary"
            style={{ width: '100%', justifyContent: 'center', padding: '7px 12px', whiteSpace: 'nowrap' }}
            onClick={openNewBlankLetter}
          >
            <TailoredIcon name="plus" size={13} color="var(--ink)" />
            <span>New Letter</span>
          </button>
        ) : (
          <button
            type="button"
            className="t-cl-history-mini-btn"
            title="New Letter"
            aria-label="New Letter"
            onClick={openNewBlankLetter}
          >
            <TailoredIcon name="plus" size={14} color="var(--ink)" />
          </button>
        )}
      </div>

      {historyOpen ? (
        <>
          <div className="t-cl-history-sub">HISTORY · {historyLetters.length}</div>

          <div ref={historyListRef} className="t-cl-history-list">
            {isBlankMode && (
              <div className="t-cl-history-item t-cl-history-item--active">
                <div style={{ fontWeight: 600, fontSize: 12.5, color: 'var(--kraft)' }}>
                  Untitled New Letter
                </div>
                <div style={{ fontSize: 11.5, color: 'rgba(229, 224, 218, 0.65)' }}>
                  Drop target on canvas…
                </div>
              </div>
            )}

            {historyLetters.map((item) => {
              const isCurrent = !isBlankMode && activeLetter?.doc_id === item.doc_id;
              const itemCo = cleanCompanyName(item.company_name || 'Target Organization');
              const itemRole = cleanTargetJobTitle(item.job_title || 'Tailored Outreach');
              return (
                <div
                  key={item.doc_id}
                  role="button"
                  tabIndex={0}
                  className={`t-cl-history-item ${isCurrent ? 't-cl-history-item--active' : ''}`}
                  onClick={() => openHistoryLetter(item)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openHistoryLetter(item);
                    }
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span
                      style={{
                        fontWeight: 600,
                        fontSize: 12.8,
                        color: 'var(--chalk)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {itemCo}
                    </span>
                    <button
                      type="button"
                      className="t-cl-history-del"
                      title="Delete letter"
                      aria-label={`Delete ${itemCo} letter`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteConfirmLetter(item);
                      }}
                    >
                      <TailoredIcon name="trash" size={11} />
                    </button>
                  </div>
                  <div
                    style={{
                      fontSize: 11.5,
                      color: 'rgba(229, 224, 218, 0.72)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {itemRole}
                  </div>
                  <div
                    className="t-mono"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      fontSize: 10.2,
                      color: 'rgba(229, 224, 218, 0.5)',
                      marginTop: 2,
                    }}
                  >
                    <span>{formatShortHistoryDate(item.created_at)}</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--kraft)' }}>
                      {item.recipient_email ? item.recipient_email.split('@')[0] : item.source_label || 'Saved'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div
          className="t-cl-history-collapsed-body"
          onClick={() => setHistoryOpen(true)}
          title="Expand Cover Letters history"
        >
          <span className="t-cl-history-collapsed-count">{historyLetters.length}</span>
          <span className="t-cl-history-collapsed-label">History</span>
        </div>
      )}
    </aside>
  );

  return (
    <div className="t-studio-shell t-cv-studio-v2">
      {/* FOCUSED SOLID TOP BAR */}
      <header ref={headerRef} className="t-studio-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, position: 'relative' }}>
          <button
            type="button"
            className="t-atelier-topbar-ghost"
            style={{ paddingLeft: 6 }}
            onClick={goBack}
          >
            <TailoredIcon name="back" size={14} color="var(--chalk)" />
            <span>Back</span>
          </button>

          <button
            type="button"
            className={`t-atelier-pair-btn ${identityMenuOpen ? 't-atelier-pair-btn--open' : ''}`}
            onClick={() => {
              setIdentityMenuOpen((v) => !v);
              setBriefPopoverOpen(false);
            }}
          >
            <span>{activePersona?.target_title.split(' ')[0] || 'Persona'}</span>
            <span className="t-mono" style={{ fontSize: 11.5, color: 'var(--kraft)' }}>{activeRegionalPhone}</span>
            <TailoredIcon name="chevronDown" size={12} color="var(--chalk)" />
          </button>

          <span style={{ color: 'var(--n500)', fontSize: 13 }}>/</span>

          <span
            style={{
              fontSize: 13,
              fontWeight: 500,
              color: showBlankDropCanvas ? 'var(--kraft)' : 'var(--chalk)',
              maxWidth: 'clamp(120px, 18vw, 260px)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {showBlankDropCanvas ? 'New Blank Letter' : `${company} · ${role}`}
          </span>

          {identityMenuOpen && (
            <div className="t-popover" style={{ top: 44, left: 68, width: 310 }}>
              <div className="t-atelier-popover-label">Switch Career Persona (0 cr)</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 14 }}>
                {profile.career_personas.map((p) => (
                  <button
                    key={p.persona_id}
                    type="button"
                    className={`t-atelier-menu-row ${p.persona_id === activePersona?.persona_id ? 't-atelier-menu-row--active' : ''
                      }`}
                    onClick={() => {
                      setActivePersonaId(p.persona_id);
                      setIdentityMenuOpen(false);
                    }}
                  >
                    <span>{p.target_title}</span>
                  </button>
                ))}
              </div>
              <div className="t-atelier-popover-label">Dual-SIM Regional Header Phone</div>
              <div style={{ display: 'flex', gap: 6 }}>
                {(['+20', '+966', '+971'] as const).map((code) => (
                  <button
                    key={code}
                    type="button"
                    className={`t-atelier-popover-chip ${activeRegionalPhone === code ? 't-atelier-popover-chip--active' : ''
                      }`}
                    onClick={() => setActiveRegionalPhone(code)}
                  >
                    <span className="t-mono" style={{ fontSize: 12 }}>{code}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'relative' }}>
          {!showBlankDropCanvas && (
            <span className={`t-atelier-fit-pill ${fitPulse ? 't-atelier-fit-pill--pulse' : ''}`}>
              {fitEval.overallScore >= 75 ? (
                <span className="t-signal-up" aria-hidden="true" />
              ) : fitEval.overallScore < 50 ? (
                <span className="t-signal-down" aria-hidden="true" />
              ) : (
                <span className="t-atelier-fit-dot" style={{ background: 'var(--amber)' }} />
              )}
              <span className="t-mono" style={{ fontSize: 12, fontWeight: 600 }}>
                {Math.round(fitEval.overallScore)}%
              </span>
              <span>Fit</span>
            </span>
          )}

          {!showBlankDropCanvas && (
            <button
              type="button"
              className="t-atelier-topbar-ghost"
              onClick={() => {
                setBriefPopoverOpen((v) => !v);
                setIdentityMenuOpen(false);
              }}
            >
              <TailoredIcon name="sliders" size={13} color="var(--chalk)" />
              <span>Brief &amp; Tone</span>
            </button>
          )}

          {briefPopoverOpen && !showBlankDropCanvas && (
            <div className="t-popover" style={{ top: 44, right: 0, width: 320 }}>
              <div className="t-atelier-popover-label">Voice &amp; Tone</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
                {(['Executive', 'Technical', 'Impact-Driven', 'Founder-Direct'] as CoverLetterTone[]).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={`t-atelier-popover-chip ${tone === t ? 't-atelier-popover-chip--active' : ''}`}
                    onClick={() => setTone(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <div className="t-atelier-popover-label">Target Length</div>
              <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
                {(['compact', 'balanced'] as const).map((len) => (
                  <button
                    key={len}
                    type="button"
                    className={`t-atelier-popover-chip ${lengthMode === len ? 't-atelier-popover-chip--active' : ''}`}
                    onClick={() => setLengthMode(len)}
                  >
                    {len === 'compact' ? '~180 words' : '~250 words'}
                  </button>
                ))}
              </div>
              <div className="t-atelier-popover-label">Opening Hook Emphasis</div>
              <input
                className="t-atelier-inline-input"
                style={{ marginBottom: 14 }}
                placeholder="e.g. Low-latency systems & measurable scale"
                value={hookFocus}
                onChange={(e) => setHookFocus(e.target.value)}
              />
              <button
                type="button"
                className="t-atelier-btn-primary"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={handleGenerateFromBrief}
              >
                <span>Re-Generate Draft</span>
                <span className="t-mono" style={{ fontSize: 11.5, opacity: 0.8 }}>
                  ({isJobUnlocked(displayJob.id, 'cl') ? '0 cr' : '1 cr'})
                </span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* ATELIER WORKSPACE STAGE WITH FRENCH-CURVE BACKDROP + HISTORY RAIL */}
      <div className="t-atelier-stage" style={{ flexDirection: 'row' }}>
        <AtelierFrenchCurveBackdrop />
        {historyPanel}
        <div style={{ position: 'relative', zIndex: 1, flex: 1, minWidth: 0, minHeight: 0, display: 'flex' }}>
          <div style={{ position: 'relative', zIndex: 1, flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex' }}>
            {letterPane}
          </div>
        </div>
      </div>

      {emailModalOpen && (
        <div className="t-backdrop" onClick={() => setEmailModalOpen(false)}>
          <div
            className="t-atelier-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Connect Outbound Email"
            style={{ width: 540, padding: 24 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
              <div>
                <span className="t-eyebrow">Direct Outbound Mail</span>
                <h3 style={{ fontSize: 22, marginTop: 4, marginBottom: 0 }}>
                  {emailConn?.connected ? 'Connected Sending Mailbox' : 'Connect Your Email'}
                </h3>
              </div>
              <button
                type="button"
                className="t-atelier-icon-btn"
                onClick={() => setEmailModalOpen(false)}
                aria-label="Close"
                title="Close (Esc)"
              >
                <TailoredIcon name="close" size={14} />
              </button>
            </div>

            {emailConn?.connected && !emailEditingCreds && (
              <div
                style={{
                  background: 'var(--paper)',
                  borderRadius: '4px 14px 4px 14px',
                  padding: 14,
                  marginBottom: 16,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className={emailConn.verified ? 't-signal-up' : 't-signal-down'} aria-hidden="true" />
                      <strong className="t-mono" style={{ fontSize: 13.5 }}>{emailConn.email_address}</strong>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--n500)', marginTop: 4 }}>
                      Provider: {(emailConn.provider || 'smtp').toUpperCase()} · {emailConn.smtp_host}:{emailConn.smtp_port}
                      {emailConn.last_verified_at
                        ? ` · Verified ${new Date(emailConn.last_verified_at).toLocaleString()}`
                        : ''}
                    </div>
                  </div>
                  <span
                    className={`t-dash-tag ${emailConn.verified ? 't-dash-tag--green' : ''}`}
                    style={!emailConn.verified ? { background: 'rgba(143, 29, 44, 0.08)', color: 'var(--alarm)' } : undefined}
                  >
                    {emailConn.verified ? 'Live Verified' : 'Needs Re-Verification'}
                  </span>
                </div>

                {emailConn.last_error && (
                  <div style={{ marginTop: 10, fontSize: 12, color: 'var(--alarm)' }}>
                    {emailConn.last_error}
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
                  <button
                    type="button"
                    className="t-atelier-btn-tonal"
                    disabled={emailActionBusy !== null}
                    onClick={handleVerifyEmailNow}
                  >
                    {emailActionBusy === 'verify' ? 'Verifying...' : 'Verify Live'}
                  </button>
                  <button
                    type="button"
                    className="t-atelier-btn-primary"
                    disabled={emailActionBusy !== null}
                    onClick={handleSendTestEmail}
                  >
                    {emailActionBusy === 'test' ? 'Sending Test...' : 'Send Test Email'}
                  </button>
                  <button
                    type="button"
                    className="t-atelier-btn-tonal"
                    onClick={() => setEmailEditingCreds(true)}
                  >
                    Update Credentials
                  </button>
                  <button
                    type="button"
                    className="t-atelier-btn-ghost"
                    style={{ color: 'var(--alarm)' }}
                    disabled={emailActionBusy !== null}
                    onClick={handleDisconnectEmail}
                  >
                    Disconnect
                  </button>
                </div>
              </div>
            )}

            {(emailEditingCreds || !emailConn?.connected) && (
              <div>
                <div className="t-atelier-popover-label">Connection Method</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
                  {(
                    [
                      { id: 'google_oauth', label: 'Google OAuth2 (Recommended)' },
                      { id: 'outlook', label: 'Outlook / 365' },
                      { id: 'yahoo', label: 'Yahoo' },
                      { id: 'icloud', label: 'iCloud' },
                      { id: 'custom', label: 'Custom SMTP' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`t-atelier-popover-chip ${emailProvider === p.id ? 't-atelier-popover-chip--active' : ''}`}
                      onClick={() => applyProviderPreset(p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {emailProvider === 'google_oauth' ? (
                  <div
                    style={{
                      background: 'var(--paper)',
                      borderRadius: '4px 14px 4px 14px',
                      padding: 16,
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--ink)', marginBottom: 6 }}>
                      Connect directly with Google — no password required
                    </div>
                    <p style={{ fontSize: 12.5, color: 'var(--n700)', lineHeight: 1.5, margin: '0 0 12px' }}>
                      Sign in on Google&apos;s official consent screen. Tailored only requests send-only access (<code>gmail.send</code>) — it never sees your password or reads your inbox.
                    </p>
                    {emailConn?.google_oauth_configured === false && (
                      <div
                        style={{
                          marginBottom: 12,
                          padding: '9px 11px',
                          borderRadius: '4px 10px 4px 10px',
                          background: 'rgba(227, 154, 27, 0.14)',
                          color: 'var(--ink)',
                          fontSize: 12,
                          lineHeight: 1.45,
                        }}
                      >
                        <strong>Server setup needed:</strong> Set <code>GOOGLE_OAUTH_CLIENT_ID</code> and <code>GOOGLE_OAUTH_CLIENT_SECRET</code> in <code>.env</code> and add Redirect URI{' '}
                        <code className="t-mono">{window.location.origin}/api/v1/cover-letter/email/oauth/google/callback</code> in Google Cloud Console.
                      </div>
                    )}
                    {emailModalError && (
                      <div
                        style={{
                          marginBottom: 12,
                          padding: '8px 11px',
                          borderRadius: '4px 10px 4px 10px',
                          background: 'rgba(143, 29, 44, 0.08)',
                          color: 'var(--alarm)',
                          fontSize: 12.5,
                          lineHeight: 1.4,
                        }}
                      >
                        {emailModalError}
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                      {emailConn?.connected && (
                        <button
                          type="button"
                          className="t-atelier-btn-tonal"
                          onClick={() => setEmailEditingCreds(false)}
                        >
                          Back
                        </button>
                      )}
                      <button
                        type="button"
                        className="t-atelier-btn-primary"
                        disabled={emailActionBusy === 'connect'}
                        onClick={handleStartGoogleOAuth}
                      >
                        <TailoredIcon name="globe" size={14} color="var(--ink)" />
                        <span>{emailActionBusy === 'connect' ? 'Waiting for Google...' : 'Continue with Google'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <div>
                          <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>
                            Email Address *
                          </label>
                          <input
                            className="t-atelier-inline-input"
                            type="email"
                            placeholder="you@domain.com"
                            value={emailAddrInput}
                            onChange={(e) => setEmailAddrInput(e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>
                            Sender Name
                          </label>
                          <input
                            className="t-atelier-inline-input"
                            placeholder="Your Name"
                            value={emailDisplayInput}
                            onChange={(e) => setEmailDisplayInput(e.target.value)}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>
                          App Password / SMTP Password *
                        </label>
                        <input
                          className="t-atelier-inline-input"
                          type="password"
                          placeholder="Enter SMTP / App Password"
                          value={emailPassInput}
                          onChange={(e) => setEmailPassInput(e.target.value)}
                        />
                      </div>

                      {emailProvider === 'custom' && (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 100px', gap: 8 }}>
                          <div>
                            <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>
                              SMTP Host *
                            </label>
                            <input
                              className="t-atelier-inline-input"
                              placeholder="smtp.yourdomain.com"
                              value={emailHostInput}
                              onChange={(e) => setEmailHostInput(e.target.value)}
                            />
                          </div>
                          <div>
                            <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>
                              Port
                            </label>
                            <input
                              className="t-atelier-inline-input"
                              value={emailPortInput}
                              onChange={(e) => setEmailPortInput(e.target.value)}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {emailModalError && (
                      <div
                        style={{
                          marginTop: 12,
                          padding: '8px 11px',
                          borderRadius: '4px 10px 4px 10px',
                          background: 'rgba(143, 29, 44, 0.08)',
                          color: 'var(--alarm)',
                          fontSize: 12.5,
                          lineHeight: 1.4,
                        }}
                      >
                        {emailModalError}
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
                      {emailConn?.connected && (
                        <button
                          type="button"
                          className="t-atelier-btn-tonal"
                          onClick={() => setEmailEditingCreds(false)}
                        >
                          Back
                        </button>
                      )}
                      <button
                        type="button"
                        className="t-atelier-btn-primary"
                        disabled={emailActionBusy === 'connect'}
                        onClick={handleConnectEmail}
                      >
                        {emailActionBusy === 'connect' ? 'Verifying Live...' : 'Verify & Connect'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {emailConn?.recent_sent && emailConn.recent_sent.length > 0 && (
              <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid rgba(26, 20, 18, 0.08)' }}>
                <div className="t-atelier-popover-label" style={{ marginBottom: 8 }}>
                  Recent Dispatched Emails
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 150, overflowY: 'auto' }}>
                  {emailConn.recent_sent.slice(0, 5).map((log) => (
                    <div
                      key={String(log.id)}
                      style={{
                        background: 'var(--paper)',
                        borderRadius: '4px 10px 4px 10px',
                        padding: '7px 10px',
                        fontSize: 12,
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          To: {log.to_email}
                        </div>
                        <div style={{ color: 'var(--n500)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {log.subject}
                          {log.attachment_name ? ` · ${log.attachment_name}` : ''}
                        </div>
                      </div>
                      <span
                        className="t-mono"
                        style={{
                          fontSize: 11,
                          flexShrink: 0,
                          color: log.status === 'sent' ? 'var(--ink)' : 'var(--alarm)',
                        }}
                      >
                        {log.status === 'sent' ? 'Sent' : 'Failed'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {deleteConfirmLetter && (
        <div className="t-backdrop" onClick={() => setDeleteConfirmLetter(null)}>
          <div
            className="t-atelier-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Delete Cover Letter"
            style={{ width: 420, padding: 24 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 10 }}>
              <div>
                <span className="t-eyebrow">Delete Cover Letter</span>
                <h3 style={{ fontSize: 20, marginTop: 4, marginBottom: 0 }}>
                  Delete letter for {cleanCompanyName(deleteConfirmLetter.company_name || 'this role')}?
                </h3>
              </div>
              <button
                type="button"
                className="t-atelier-icon-btn"
                onClick={() => setDeleteConfirmLetter(null)}
                aria-label="Close"
                title="Close (Esc)"
              >
                <TailoredIcon name="close" size={14} />
              </button>
            </div>
            <p style={{ fontSize: 13, color: 'var(--n700)', lineHeight: 1.5, margin: '8px 0 18px' }}>
              This removes the saved draft for <strong>{cleanTargetJobTitle(deleteConfirmLetter.job_title || 'Tailored Outreach')}</strong> from your Cover Letters history.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="t-atelier-btn-tonal"
                onClick={() => setDeleteConfirmLetter(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="t-atelier-btn-primary"
                onClick={() => {
                  const target = deleteConfirmLetter;
                  const isCurrent = !isBlankMode && activeLetter?.doc_id === target.doc_id;
                  const remaining = historyLetters.filter((x) => x.doc_id !== target.doc_id);
                  deleteCoverLetter(target.doc_id);
                  setDeleteConfirmLetter(null);
                  if (isCurrent) {
                    if (remaining[0]) {
                      openHistoryLetter(remaining[0]);
                    } else {
                      openNewBlankLetter();
                    }
                  }
                  pushToast('Deleted cover letter draft.', { variant: 'info' });
                }}
              >
                Delete Letter
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
