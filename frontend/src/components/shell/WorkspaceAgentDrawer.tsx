import React, { useEffect, useRef, useState } from 'react';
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
import { AgentAPI, type AgentUsageSummary } from '../../services/agentApi';
import { getAccessToken } from '../../services/apiClient';
import { buildWorkspaceCoachReply } from '../../utils/workspaceCoachEngine';
import { SAMPLE_PROFILE } from '../../services/profileApi';

const SEED_MESSAGES: AiChatMessage[] = [
  {
    id: 'ws_seed_1',
    role: 'assistant',
    text: 'I have on-demand access to all your Master Profile personas, live Job Radar feed, saved CVs, Pipeline CRM threads, and behavioral preferences. Ask to compare roles, jump to any page, switch persona, or save/triage jobs.',
    quickReplies: [
      '@Jobs show top matching jobs',
      '@Master Profile list all personas',
      '@Pipeline check overdue follow-ups',
    ],
  },
];

export const WorkspaceAgentDrawer: React.FC = () => {
  const {
    isAgentDrawerOpen,
    setIsAgentDrawerOpen,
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
    pushToast,
    dir,
  } = useWorkspace();

  const [mode, setMode] = useState('Surgical');
  const [isStreaming, setIsStreaming] = useState(false);
  const [usage, setUsage] = useState<AgentUsageSummary | null>(null);
  const threadIdRef = useRef<string | null>(null);
  const [swapSide, setSwapSide] = useState(false);

  const threadKey = 'workspace_global';
  const messages = coachThreads[threadKey] || SEED_MESSAGES;
  const profile = currentProfile?.profile || SAMPLE_PROFILE;

  useEffect(() => {
    if (!isAgentDrawerOpen || !getAccessToken()) return;
    void AgentAPI.getUsage()
      .then((u) => setUsage(u))
      .catch(() => {});
  }, [isAgentDrawerOpen]);

  if (!isAgentDrawerOpen) return null;

  const setThreadMsgs = (updater: (curr: AiChatMessage[]) => AiChatMessage[]) => {
    updateCoachThread(threadKey, SEED_MESSAGES, updater);
  };

  const handleNavigate = (card: AiNavigationCard, fromAuto = false) => {
    const prev = currentPath;
    if (fromAuto && prev === card.route) return;
    navigateTo(card.route);
    if (!fromAuto) {
      setIsAgentDrawerOpen(false);
    }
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
    if (!card) return;
    const payload = card.payload || {};

    if (card.actionType === 'pipeline_stage') {
      const targetJob = findJobByPayload(payload);
      const nextStatus = (payload.status as 'applied' | 'interview' | 'saved') || 'applied';
      addToPipeline(targetJob, nextStatus, targetJob.recruiter_email || null, { silent: true });
      pushToast(`Pipeline updated: ${targetJob.company_name} marked ${nextStatus}.`, { variant: 'success' });
    } else if (card.actionType === 'save_interest') {
      const targetJob = findJobByPayload(payload);
      addToInterest(targetJob);
      pushToast(`Saved ${targetJob.company_name} to Interest List.`, { variant: 'success' });
    } else if (card.actionType === 'hide_job') {
      const targetJob = findJobByPayload(payload);
      hideJob(targetJob.id);
    } else if (card.actionType === 'switch_persona' && payload.persona_id) {
      void setPrimaryPersona(String(payload.persona_id));
    } else if (card.actionType === 'trigger_radar_sweep') {
      void runLiveSweep(String(payload.query || 'AI & Data Science'));
    } else if ((card.actionType === 'navigate' || card.actionType === 'start_tailor_cv') && payload.route) {
      navigateTo(String(payload.route));
      setIsAgentDrawerOpen(false);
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
            setIsAgentDrawerOpen(false);
          }
        })
        .catch(() => {});
    }
  };

  const handleSend = async (prompt: string, selectedMode: string) => {
    const userMsg: AiChatMessage = { id: `wsu_${Date.now()}`, role: 'user', text: prompt };
    setThreadMsgs((prev) => [...prev, userMsg]);
    setIsStreaming(true);

    if (getAccessToken()) {
      const assistantId = `wsa_${Date.now()}`;
      try {
        if (!threadIdRef.current) {
          const th = await AgentAPI.createThread({
            surface: 'workspace',
            scope: 'workspace',
            title: 'Global Workspace Advisor',
          });
          threadIdRef.current = th.id;
        }
        setThreadMsgs((prev) => [...prev, { id: assistantId, role: 'assistant', text: '' }]);
        await AgentAPI.streamMessage(
          threadIdRef.current,
          {
            prompt,
            mode: selectedMode,
            job_id: activeStudioJob?.server_id || String(activeStudioJob?.id || ''),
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
    const localReply = buildWorkspaceCoachReply({
      prompt,
      surface: 'cv',
      activeJob: activeStudioJob,
      profile,
      tailoredDocs,
      coverLetters,
      radarJobs,
      pipelineItems,
    });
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
          text: `Grounded on ${currentPath} (${profile.career_personas.length} persona tracks, ${radarJobs.length} feed jobs, ${pipelineItems.length} pipeline items). Sign in or pick a shortcut below to run live actions.`,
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
        setIsAgentDrawerOpen(false);
        return;
      }
    }
    if (res.kind === 'cv') {
      void openDocInStudio(res.payloadId);
      setIsAgentDrawerOpen(false);
      return;
    }
    if (res.kind === 'letter') {
      const target = radarJobs.find((j) => String(j.id) === res.payloadId) || activeStudioJob;
      openJobInCoverLetters(target, { mode: 'pitch' });
      setIsAgentDrawerOpen(false);
    }
  };

  const handleAuditAction = (aud: AiAuditItem) => {
    if ((aud.actionType === 'open_followup' || aud.actionType === 'open_letter') && aud.payloadId) {
      const target =
        pipelineItems.find((p) => String(p.job.id) === aud.payloadId)?.job ||
        radarJobs.find((j) => String(j.id) === aud.payloadId) ||
        activeStudioJob;
      openJobInCoverLetters(target, { mode: aud.actionType === 'open_followup' ? 'followup' : 'pitch' });
      setIsAgentDrawerOpen(false);
    }
  };

  const drawerLeft = swapSide ? dir !== 'rtl' : dir === 'rtl';

  return (
    <div className="t-drawer-backdrop" onClick={() => setIsAgentDrawerOpen(false)}>
      <aside
        className={`t-drawer ${drawerLeft ? '' : 't-drawer--right'}`}
        style={{ width: 'min(480px, 96vw)', padding: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
        aria-label="Global Workspace AI Coach"
      >
        <CalmAiCoachSidecar
          variant="atelier"
          title="Workspace AI Coach"
          groundedContextLabel={`${currentPath} · ${activePersonaId}`}
          enableWorkspaceMentions
          threadScope="workspace"
          messages={messages}
          isStreaming={isStreaming}
          focusedAnchor={null}
          onClearFocusedAnchor={() => {}}
          onSendMessage={(p, m) => void handleSend(p, m)}
          onStopStreaming={() => setIsStreaming(false)}
          onApplyProposal={() => {}}
          onSkipProposal={() => {}}
          onUndoProposal={() => {}}
          onRefineProposal={() => {}}
          onHoverProposal={() => {}}
          onLocateAnchor={() => {}}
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
          onNewThread={() => {
            threadIdRef.current = null;
            resetCoachThread(threadKey, SEED_MESSAGES);
          }}
          starterPrompts={[
            '@Jobs top matches in feed',
            'Take me to pipeline',
            '@Master Profile list all personas',
          ]}
          mode={mode}
          onChangeMode={setMode}
          contextSummary={
            usage ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }} className="t-mono">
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
    </div>
  );
};
