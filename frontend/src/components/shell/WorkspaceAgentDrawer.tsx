import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalmAiCoachSidecar,
  type AiActionCard,
  type AiAuditItem,
  type AiChatMessage,
  type AiNavigationCard,
  type AiResourceItem,
} from '../common/CalmAiCoachSidecar';
import { TailoredIcon } from '../../brand/TailoredIcons';
import { useWorkspace } from '../../context/WorkspaceContext';
import {
  AgentAPI,
  mapServerMessagesToChat,
  type AgentThread,
  type AgentUsageSummary,
} from '../../services/agentApi';
import { getAccessToken } from '../../services/apiClient';
import { buildWorkspaceCoachReply } from '../../utils/workspaceCoachEngine';
import { recordUserPromptMemories } from '../../utils/userMemoryStore';
import { EMPTY_PROFILE } from '../../services/profileApi';

const THREAD_STORAGE_KEY = 'tailored_active_coach_thread_id_v1';
const THREAD_KEY = 'workspace_global';

const SEED_MESSAGES: AiChatMessage[] = [
  {
    id: 'ws_seed_1',
    role: 'assistant',
    text: 'I am your unified Tailored Coach across every page — grounded in your Master Profile personas, live Job Radar feed, saved CVs & letters, Pipeline CRM, and behavioral preferences. Open any CV bullet to refine copy, or ask to compare roles, switch persona, update pipeline stages, or jump pages.',
    quickReplies: [
      '@Jobs show top matching jobs',
      '@Master Profile list all personas',
      '@Pipeline check overdue follow-ups',
    ],
  },
];

function getRouteContextTitle(path: string): string {
  const clean = path.split('?')[0].replace(/\/+$/, '') || '/';
  if (clean === '/dashboard' || clean === '/') return 'Dashboard';
  if (clean === '/radar') return 'Job Radar';
  if (clean.startsWith('/jobs/')) return 'Job Detail';
  if (clean === '/interest') return 'Interest List';
  if (clean === '/studio' || clean === '/cvs') return 'CV Studio';
  if (clean === '/cover-letters') return 'Cover Letters';
  if (clean === '/pipeline' || clean.startsWith('/pipeline/')) return 'Pipeline CRM';
  if (clean === '/profile') return 'Master Profile';
  if (clean === '/plans') return 'Plans & Threads';
  if (clean === '/account') return 'Account & Memory';
  if (clean === '/notifications') return 'Notifications';
  return 'Workspace';
}

export const WorkspaceAgentDrawer: React.FC = () => {
  const {
    isAgentDrawerOpen,
    setIsAgentDrawerOpen,
    coachPageBridge,
    currentPath,
    navigateTo,
    currentProfile,
    activePersonaId,
    activeStudioJob,
    radarJobs,
    tailoredDocs,
    coverLetters,
    pipelineItems,
    coachThreads,
    updateCoachThread,
    resetCoachThread,
    addToInterest,
    hideJob,
    addToPipeline,
    setPrimaryPersona,
    openJobInStudio,
    openJobInCoverLetters,
    openDocInStudio,
    runLiveSweep,
    requireProfile,
    pushToast,
    dir,
  } = useWorkspace();

  const [mode, setMode] = useState('Surgical');
  const [scopeByContext, setScopeByContext] = useState<Record<string, 'role' | 'workspace'>>({});
  const [isStreaming, setIsStreaming] = useState(false);
  const [usage, setUsage] = useState<AgentUsageSummary | null>(null);
  const [serverThreads, setServerThreads] = useState<AgentThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(THREAD_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const activeThreadIdRef = useRef<string | null>(activeThreadId);
  const loadedHistoryRef = useRef<boolean>(false);
  const [swapSide, setSwapSide] = useState(false);

  const messages = coachThreads[THREAD_KEY] || SEED_MESSAGES;
  const profile = currentProfile?.profile || EMPTY_PROFILE;

  const setPersistedThreadId = useCallback((id: string | null) => {
    activeThreadIdRef.current = id;
    setActiveThreadId(id);
    try {
      if (id) localStorage.setItem(THREAD_STORAGE_KEY, id);
      else localStorage.removeItem(THREAD_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }, []);

  const setThreadMsgs = useCallback(
    (updater: (curr: AiChatMessage[]) => AiChatMessage[]) => {
      updateCoachThread(THREAD_KEY, SEED_MESSAGES, updater);
    },
    [updateCoachThread]
  );

  const scopeCtxKey = coachPageBridge ? coachPageBridge.surface : 'workspace';
  const threadScope: 'role' | 'workspace' =
    scopeByContext[scopeCtxKey] ?? (coachPageBridge ? 'role' : 'workspace');
  const handleChangeThreadScope = useCallback(
    (sc: 'role' | 'workspace') => {
      setScopeByContext((prev) => ({ ...prev, [scopeCtxKey]: sc }));
    },
    [scopeCtxKey]
  );

  // Load persisted thread history and usage whenever Coach opens or user is authenticated
  useEffect(() => {
    if (!isAgentDrawerOpen || !getAccessToken()) return;
    void AgentAPI.getUsage()
      .then((u) => setUsage(u))
      .catch(() => {});

    void AgentAPI.listThreads()
      .then((list) => {
        setServerThreads(list);
        if (loadedHistoryRef.current) return;
        loadedHistoryRef.current = true;
        const targetId =
          activeThreadIdRef.current && list.some((t) => t.id === activeThreadIdRef.current)
            ? activeThreadIdRef.current
            : list[0]?.id || null;
        if (targetId && !coachThreads[THREAD_KEY]?.some((m) => m.role === 'user')) {
          setPersistedThreadId(targetId);
          void AgentAPI.getThread(targetId)
            .then((res) => {
              const mapped = mapServerMessagesToChat(res.messages);
              if (mapped.length > 0) {
                resetCoachThread(THREAD_KEY, mapped);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, [isAgentDrawerOpen, coachThreads, resetCoachThread, setPersistedThreadId]);

  const threadHistoryEntries = useMemo(() => {
    const entries: Array<{ label: string; thread: AgentThread }> = [];
    const seen = new Set<string>();
    for (const t of serverThreads.slice(0, 12)) {
      const base = `${t.title || 'Coach Thread'} (${t.surface}) · ${t.id.slice(0, 6)}`;
      if (!seen.has(base)) {
        seen.add(base);
        entries.push({ label: base, thread: t });
      }
    }
    return entries;
  }, [serverThreads]);

  if (!isAgentDrawerOpen) return null;

  const handleSelectHistory = (label: string) => {
    const hit = threadHistoryEntries.find((e) => e.label === label);
    if (!hit) return;
    setPersistedThreadId(hit.thread.id);
    if (getAccessToken()) {
      void AgentAPI.getThread(hit.thread.id)
        .then((res) => {
          const mapped = mapServerMessagesToChat(res.messages);
          resetCoachThread(THREAD_KEY, mapped.length > 0 ? mapped : SEED_MESSAGES);
        })
        .catch(() => {
          pushToast('Could not load saved conversation.', { variant: 'error' });
        });
    }
  };

  const handleNavigate = (card: AiNavigationCard, fromAuto = false) => {
    const prev = currentPath;
    if (fromAuto && prev === card.route) return;
    navigateTo(card.route);
    pushToast(`Navigated to ${card.label}.`, {
      variant: 'info',
      undoLabel: fromAuto ? 'Stay Back' : undefined,
      onUndo: fromAuto ? () => navigateTo(prev) : undefined,
    });
  };

  const findJobByPayload = (payload?: Record<string, unknown>) => {
    const jid = payload?.jobId ?? payload?.legacyJobId;
    if (jid === undefined || jid === null) return activeStudioJob;
    return (
      radarJobs.find((j) => String(j.id) === String(jid) || String(j.server_id || '') === String(jid)) ||
      activeStudioJob
    );
  };

  const handleConfirmAction = (actionId: string) => {
    const card: AiActionCard | undefined = messages.find((m) => m.actionCard?.id === actionId)?.actionCard;
    if (!card || card.status !== 'pending') return;
    const payload = card.payload || {};

    if (card.actionType === 'pipeline_stage') {
      const targetJob = findJobByPayload(payload);
      if (targetJob) {
        const nextStatus = (payload.status as 'applied' | 'interview' | 'saved') || 'applied';
        addToPipeline(targetJob, nextStatus, targetJob.recruiter_email || null, { silent: true });
        pushToast(`Pipeline updated: ${targetJob.company_name} marked ${nextStatus}.`, { variant: 'success' });
      }
    } else if (card.actionType === 'save_interest') {
      const targetJob = findJobByPayload(payload);
      if (targetJob) {
        addToInterest(targetJob);
        pushToast(`Saved ${targetJob.company_name} to Interest List.`, { variant: 'success' });
      }
    } else if (card.actionType === 'hide_job') {
      const targetJob = findJobByPayload(payload);
      if (targetJob) {
        hideJob(targetJob.id);
      }
    } else if (card.actionType === 'switch_persona' && payload.persona_id) {
      void setPrimaryPersona(String(payload.persona_id));
    } else if (card.actionType === 'trigger_radar_sweep') {
      void runLiveSweep(String(payload.query || 'AI & Data Science'));
    } else if ((card.actionType === 'navigate' || card.actionType === 'start_tailor_cv') && payload.route) {
      navigateTo(String(payload.route));
    }

    setThreadMsgs((prev) =>
      prev.map((m) =>
        m.actionCard?.id === actionId ? { ...m, actionCard: { ...m.actionCard, status: 'confirmed' } } : m
      )
    );
    if (getAccessToken()) {
      void AgentAPI.confirmAction(actionId, true)
        .then((res) => {
          if (res.redirect_route) {
            navigateTo(res.redirect_route);
          }
        })
        .catch(() => {});
    }
  };

  const handleApplyProposal = (proposalId: string) => {
    const prop = messages.find((m) => m.proposal?.id === proposalId)?.proposal;
    if (!prop) return;
    coachPageBridge?.onApplyProposal(prop);
    setThreadMsgs((prev) =>
      prev.map((m) =>
        m.proposal?.id === proposalId ? { ...m, proposal: { ...m.proposal, status: 'applied' } } : m
      )
    );
    if (getAccessToken()) {
      void AgentAPI.resolveProposal(proposalId, 'apply').catch(() => {});
    }
  };

  const handleSkipProposal = (proposalId: string) => {
    setThreadMsgs((prev) =>
      prev.map((m) =>
        m.proposal?.id === proposalId ? { ...m, proposal: { ...m.proposal, status: 'skipped' } } : m
      )
    );
    if (getAccessToken()) {
      void AgentAPI.resolveProposal(proposalId, 'skip').catch(() => {});
    }
  };

  const handleUndoProposal = (proposalId: string) => {
    const prop = messages.find((m) => m.proposal?.id === proposalId)?.proposal;
    if (!prop) return;
    coachPageBridge?.onUndoProposal(prop);
    setThreadMsgs((prev) =>
      prev.map((m) =>
        m.proposal?.id === proposalId ? { ...m, proposal: { ...m.proposal, status: 'pending' } } : m
      )
    );
    if (getAccessToken()) {
      void AgentAPI.resolveProposal(proposalId, 'undo').catch(() => {});
    }
  };

  const handleRefineProposal = async (proposalId: string, instruction: string) => {
    const cleanInst = instruction.trim() || 'concise';
    if (getAccessToken()) {
      try {
        const res = await AgentAPI.resolveProposal(proposalId, 'refine', cleanInst);
        const updatedText = String(res.proposal?.new_text || '');
        if (updatedText) {
          setThreadMsgs((prev) =>
            prev.map((m) =>
              m.proposal?.id === proposalId
                ? { ...m, proposal: { ...m.proposal, newText: updatedText, status: 'pending' } }
                : m
            )
          );
          pushToast('Refined proposal cleanly.');
        }
        return;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Cannot refine proposal with unverified numbers.';
        pushToast(msg, { variant: 'error' });
        return;
      }
    }

    setThreadMsgs((prev) =>
      prev.map((m) => {
        if (m.proposal?.id !== proposalId) return m;
        const refinedText = cleanInst.toLowerCase().includes('short')
          ? `${m.proposal.newText.split(',')[0]}.`
          : m.proposal.newText.replace(/^(?:Built|Engineered|Worked on)\b/i, 'Spearheaded');
        return {
          ...m,
          proposal: { ...m.proposal, newText: refinedText, status: 'pending' },
        };
      })
    );
    pushToast('Refined proposal.');
  };

  const handleSend = async (prompt: string, selectedMode: string) => {
    if (!requireProfile('chat with the Tailored AI Coach')) return;
    const userMsg: AiChatMessage = { id: `wsu_${Date.now()}`, role: 'user', text: prompt };
    setThreadMsgs((prev) => [...prev, userMsg]);
    setIsStreaming(true);

    const effSurface = coachPageBridge?.surface || 'workspace';
    const effJobId = coachPageBridge?.jobId || activeStudioJob?.server_id || String(activeStudioJob?.id || '');
    const effDocId = coachPageBridge?.docId;
    const effAnchor = coachPageBridge?.focusedAnchor || null;

    const captured = recordUserPromptMemories(prompt, `chat:${effSurface}:${userMsg.id}`);
    if (captured.length > 0) {
      pushToast(`Saved ${captured.length} career fact${captured.length > 1 ? 's' : ''} to AI Memory.`, {
        variant: 'success',
      });
    }

    if (getAccessToken()) {
      const assistantId = `wsa_${Date.now()}`;
      try {
        let tid = activeThreadIdRef.current;
        if (!tid) {
          const th = await AgentAPI.createThread({
            surface: effSurface,
            scope: threadScope,
            doc_id: effDocId,
            job_id: effJobId,
            title: coachPageBridge?.contextLabel || 'Tailored Coach',
          });
          tid = th.id;
          setPersistedThreadId(tid);
        }
        setThreadMsgs((prev) => [...prev, { id: assistantId, role: 'assistant', text: '' }]);
        await AgentAPI.streamMessage(
          tid,
          {
            prompt,
            mode: selectedMode,
            focused_anchor: effAnchor,
            job_id: effJobId,
            doc_id: effDocId,
          },
          {
            onThinkingStep: (step) =>
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, thinkingSummary: step } : m))
              ),
            onTextDelta: (delta) =>
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, text: `${m.text}${delta}` } : m))
              ),
            onProposalCard: (proposal) =>
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, proposal } : m))
              ),
            onActionCard: (actionCard) =>
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, actionCard } : m))
              ),
            onNavigationCard: (navigationCard) => {
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, navigationCard } : m))
              );
              if (navigationCard.autoRedirect) {
                handleNavigate(navigationCard, true);
              }
            },
            onResourceList: (resources) =>
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, resources } : m))
              ),
            onAuditSummary: (audit) =>
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, audit } : m))
              ),
            onQuickReplies: (quickReplies) =>
              setThreadMsgs((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, quickReplies } : m))
              ),
            onDone: () => {
              void AgentAPI.getUsage().then((u) => setUsage(u)).catch(() => {});
              void AgentAPI.listThreads().then((list) => setServerThreads(list)).catch(() => {});
            },
          }
        );
        setIsStreaming(false);
        return;
      } catch {
        setThreadMsgs((prev) => prev.filter((m) => m.id !== assistantId));
      }
    }

    // Offline / local fallback
    const localReply = activeStudioJob
      ? buildWorkspaceCoachReply({
          prompt,
          surface: coachPageBridge?.surface === 'cover_letter' ? 'cover-letter' : 'cv',
          activeJob: activeStudioJob,
          profile,
          tailoredDocs,
          coverLetters,
          radarJobs,
          pipelineItems,
        })
      : null;
    const navLow = prompt.toLowerCase();
    const fallbackNav: AiNavigationCard | undefined =
      navLow.includes('pipeline') && (navLow.includes('open') || navLow.includes('take me'))
        ? { route: '/pipeline', label: 'Pipeline CRM', reason: 'Open tracked applications & follow-ups.', autoRedirect: true }
        : navLow.includes('radar') && (navLow.includes('open') || navLow.includes('take me'))
          ? { route: '/radar', label: 'Job Radar', reason: 'Open live ranked opportunities.', autoRedirect: true }
          : navLow.includes('profile') && (navLow.includes('open') || navLow.includes('take me'))
            ? { route: '/profile', label: 'Master Profile', reason: 'Open personas and skill anchors.', autoRedirect: true }
            : undefined;

    if (fallbackNav) {
      setThreadMsgs((prev) => [
        ...prev,
        { id: `wsa_${Date.now()}`, role: 'assistant', text: `Opening ${fallbackNav.label}.`, navigationCard: fallbackNav },
      ]);
      handleNavigate(fallbackNav, true);
    } else if (localReply) {
      setThreadMsgs((prev) => [...prev, localReply]);
    } else {
      setThreadMsgs((prev) => [
        ...prev,
        {
          id: `wsa_${Date.now()}`,
          role: 'assistant',
          text: `Grounded on ${getRouteContextTitle(currentPath)} (${profile.career_personas.length} persona tracks, ${radarJobs.length} feed jobs, ${pipelineItems.length} pipeline items). Sign in or pick a shortcut below to run live actions.`,
          quickReplies: ['@Jobs show top matches', '@Pipeline check follow-ups', '@Master Profile list personas'],
        },
      ]);
    }
    setIsStreaming(false);
  };

  const handleSelectResource = (res: AiResourceItem) => {
    if (res.kind === 'job') {
      const target = radarJobs.find((j) => String(j.id) === res.payloadId || String(j.server_id || '') === res.payloadId);
      if (target) {
        void openJobInStudio(target);
        return;
      }
    }
    if (res.kind === 'cv') {
      void openDocInStudio(res.payloadId);
      return;
    }
    if (res.kind === 'letter') {
      const target = radarJobs.find((j) => String(j.id) === res.payloadId) || activeStudioJob;
      if (target) openJobInCoverLetters(target, { mode: 'pitch' });
    }
  };

  const handleAuditAction = (aud: AiAuditItem) => {
    if ((aud.actionType === 'open_followup' || aud.actionType === 'open_letter') && aud.payloadId) {
      const target =
        pipelineItems.find((p) => String(p.job.id) === aud.payloadId)?.job ||
        radarJobs.find((j) => String(j.id) === aud.payloadId) ||
        activeStudioJob;
      if (target) {
        openJobInCoverLetters(target, { mode: aud.actionType === 'open_followup' ? 'followup' : 'pitch' });
      }
    }
  };

  const panelLeft = swapSide ? dir !== 'rtl' : dir === 'rtl';
  const contextLabel = coachPageBridge
    ? coachPageBridge.contextLabel
    : `${getRouteContextTitle(currentPath)} · ${activePersonaId}`;

  return (
    <aside
      className={`t-global-coach-panel ${panelLeft ? 't-global-coach-panel--left' : ''}`}
      aria-label="Tailored Coach"
    >
      <CalmAiCoachSidecar
        variant="atelier"
        title="Tailored Coach"
        groundedContextLabel={contextLabel}
        enableWorkspaceMentions
        threadScope={threadScope}
        onChangeThreadScope={handleChangeThreadScope}
        messages={messages}
        isStreaming={isStreaming}
        focusedAnchor={coachPageBridge?.focusedAnchor || null}
        onClearFocusedAnchor={() => coachPageBridge?.onClearFocusedAnchor()}
        onSendMessage={(p, m) => void handleSend(p, m)}
        onStopStreaming={() => setIsStreaming(false)}
        onApplyProposal={handleApplyProposal}
        onSkipProposal={handleSkipProposal}
        onUndoProposal={handleUndoProposal}
        onRefineProposal={(id, instr) => void handleRefineProposal(id, instr)}
        onHoverProposal={(anchorId) => coachPageBridge?.onHoverProposal?.(anchorId)}
        onLocateAnchor={(anchorId) => coachPageBridge?.onLocateAnchor?.(anchorId)}
        onSelectResource={handleSelectResource}
        onConfirmAction={handleConfirmAction}
        onCancelAction={(actionId) =>
          setThreadMsgs((prev) =>
            prev.map((m) =>
              m.actionCard?.id === actionId
                ? { ...m, actionCard: { ...m.actionCard, status: 'cancelled' } }
                : m
            )
          )
        }
        onAuditAction={handleAuditAction}
        onNavigate={(card) => handleNavigate(card, false)}
        onSwapSide={() => setSwapSide((s) => !s)}
        onCollapse={() => setIsAgentDrawerOpen(false)}
        threadHistoryLabels={threadHistoryEntries.map((e) => e.label)}
        onSwitchHistory={handleSelectHistory}
        onNewThread={() => {
          setPersistedThreadId(null);
          resetCoachThread(THREAD_KEY, SEED_MESSAGES);
        }}
        starterPrompts={
          coachPageBridge?.starterPrompts || [
            '@Jobs top matches in feed',
            'Take me to pipeline',
            '@Master Profile list all personas',
          ]
        }
        modes={coachPageBridge?.modes}
        mode={mode}
        onChangeMode={setMode}
        contextSummary={
          usage ? (
            <div
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}
              className="t-mono"
            >
              <span style={{ color: 'var(--n700)' }}>
                Tier-0 Zero-LLM hits: <strong>{usage.tiers?.tier0_zero_llm || 0}</strong>
              </span>
              <span style={{ color: 'var(--n500)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <TailoredIcon name="check" size={11} color="var(--green)" />
                {usage.tokens_used.toLocaleString()} / {usage.daily_token_budget.toLocaleString()} tok today
              </span>
            </div>
          ) : undefined
        }
      />
    </aside>
  );
};
