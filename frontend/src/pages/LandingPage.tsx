import React, { useRef, useState } from 'react';
import { useWorkspace, type PendingIntent } from '../context/WorkspaceContext';
import { BrandLockup } from '../brand/BrandElements';
import { TailoredIcon } from '../brand/TailoredIcons';
import { ProfileAPI } from '../services/profileApi';
import {
  AtelierLivingBackdrop,
  type AtelierBlueprintKey,
} from '../components/landing/AtelierLivingBackdrop';

interface GateState {
  title: string;
  intent: PendingIntent;
}

/**
 * 01 — Precision Atelier Landing (/)
 * Full-viewport drafting table for both Guests (zero-signup job search + feature jump gate)
 * and Logged-in users (immediate search, paste URL/JD, CV upload, or direct tool jump).
 */
export const LandingPage: React.FC = () => {
  const {
    navigateTo,
    isAuthenticated,
    setPendingIntent,
    ingestJobUrlOrText,
    saveProfile,
    currentProfile,
    pushToast,
    dir,
  } = useWorkspace();

  const [commandInput, setCommandInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeBlueprint, setActiveBlueprint] = useState<AtelierBlueprintKey | null>(null);
  const [gateState, setGateState] = useState<GateState | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const trimmed = commandInput.trim();

  const openGate = (title: string, intent: PendingIntent) => {
    setGateState({ title, intent });
  };

  const closeGate = () => {
    setGateState(null);
  };

  const commitGate = (mode: 'register' | 'login') => {
    if (!gateState) return;
    setPendingIntent(gateState.intent);
    setGateState(null);
    navigateTo(mode === 'register' ? '/register' : '/login');
  };

  const handleOmniSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isProcessing) return;
    setIsProcessing(true);
    try {
      if (!trimmed) {
        navigateTo(isAuthenticated ? '/radar' : '/explore');
        return;
      }
      if (/^https?:\/\//i.test(trimmed)) {
        if (!isAuthenticated) {
          openGate('Score pasted job link', {
            type: 'ingest_url',
            url: trimmed,
            label: 'Ingest & score pasted job link',
          });
          return;
        }
        await ingestJobUrlOrText(trimmed, { onlySaveInterest: true });
        navigateTo('/radar?tab=saved');
        return;
      }
      if (trimmed.length > 100 || trimmed.includes('\n')) {
        if (!isAuthenticated) {
          openGate('Extract pasted job description', {
            type: 'ingest_jd',
            jdText: trimmed,
            label: 'Extract pasted job description',
          });
          return;
        }
        await ingestJobUrlOrText(trimmed, { onlySaveInterest: true });
        navigateTo('/radar?tab=saved');
        return;
      }
      if (isAuthenticated) {
        navigateTo(`/radar?q=${encodeURIComponent(trimmed)}`);
      } else {
        navigateTo(`/explore?q=${encodeURIComponent(trimmed)}`);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleUploadCv = async (file: File) => {
    setIsProcessing(true);
    try {
      const isPlainTextCv = /\.(tex|txt)$/i.test(file.name);
      if (!isPlainTextCv) {
        pushToast(
          'Direct parsing supports .tex/.txt — upload or enter your PDF/DOCX details in Onboarding.',
          { variant: 'info' }
        );
        if (!isAuthenticated) {
          openGate(`Import ${file.name}`, {
            type: 'cv_upload',
            label: `Import ${file.name}`,
          });
        } else {
          navigateTo('/onboarding');
        }
        return;
      }

      const text = await file.text();
      const parsed = await ProfileAPI.parseLatex(text);
      if (!parsed.success || !parsed.profile) {
        pushToast('Could not parse LaTeX structure — you can complete your profile in Onboarding.', {
          variant: 'warn',
        });
      }

      if (!isAuthenticated) {
        if (parsed.success && parsed.profile) {
          pushToast(`Parsed ${file.name} cleanly.`, { variant: 'success' });
        }
        openGate(`Upload ${file.name}`, {
          type: 'cv_upload',
          label: `Uploaded ${file.name}`,
          parsedProfile: parsed.success ? parsed.profile : undefined,
        });
        return;
      }

      if (parsed.success && parsed.profile && currentProfile?.profile) {
        await saveProfile({
          ...currentProfile.profile,
          ...parsed.profile,
          personal_info: parsed.profile.personal_info || currentProfile.profile.personal_info,
        });
        pushToast(`Parsed ${file.name} cleanly.`, { variant: 'success' });
      }
      navigateTo('/onboarding');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleFeatureJump = (
    key: AtelierBlueprintKey,
    route: string,
    gateTitle: string,
    intentLabel: string
  ) => {
    if (key === 'jobs') {
      navigateTo(isAuthenticated ? '/radar' : '/explore');
      return;
    }
    if (isAuthenticated) {
      navigateTo(route);
      return;
    }
    openGate(gateTitle, {
      type: 'open_feature',
      route,
      label: intentLabel,
    });
  };

  return (
    <div className="t-atelier-stage" ref={stageRef} dir={dir}>
      <AtelierLivingBackdrop activeBlueprint={activeBlueprint} stageRef={stageRef} />

      <header className="t-atelier-header">
        <BrandLockup variant="horizontal" mode="thread" size={24} color="var(--chalk)" dir={dir} />

        <div className="t-atelier-header-actions">
          {isAuthenticated ? (
            <button
              type="button"
              className="t-atelier-btn-primary"
              onClick={() => navigateTo('/dashboard')}
            >
              Open Dashboard
            </button>
          ) : (
            <>
              <button
                type="button"
                className="t-landing-nav-link"
                onClick={() => navigateTo('/login')}
              >
                Sign in
              </button>
              <button
                type="button"
                className="t-atelier-btn-primary"
                onClick={() => navigateTo('/register')}
              >
                Get started
              </button>
            </>
          )}
        </div>
      </header>

      {/* Precision Drafting Ruler Strip */}
      <div className="t-atelier-ruler" aria-hidden="true">
        <svg width="100%" height="14">
          <defs>
            <pattern id="atelierRulerTicks" width="80" height="14" patternUnits="userSpaceOnUse">
              <path
                d="M0,14 V4 M16,14 V9 M32,14 V9 M48,14 V7 M64,14 V9"
                stroke="var(--chalk)"
                strokeOpacity="0.35"
                strokeWidth="1"
              />
            </pattern>
          </defs>
          <rect width="100%" height="14" fill="url(#atelierRulerTicks)" />
        </svg>
      </div>

      <main className="t-atelier-center">
        <h1 className="t-atelier-slogan">
          One master profile.
          <br />
          Every application <em>cut to fit</em>.
        </h1>

        <form
          className="t-atelier-omni"
          onSubmit={handleOmniSubmit}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files[0];
            if (f) handleUploadCv(f);
          }}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".tex,.pdf,.docx,.txt"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleUploadCv(f);
            }}
          />
          <button
            type="button"
            className="t-atelier-omni-upload"
            title="Drop or upload CV (.tex, .pdf, .docx)"
            onClick={() => fileRef.current?.click()}
          >
            <TailoredIcon name="upload" size={15} color="var(--ink)" />
            Upload CV
          </button>

          <input
            type="text"
            className="t-atelier-omni-input"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            placeholder="Search roles, or paste a LinkedIn / Wuzzuf link…"
          />

          <button
            type="submit"
            className="t-atelier-btn-primary t-atelier-omni-submit"
            disabled={isProcessing}
          >
            <TailoredIcon name="radar" size={15} color="#ffffff" />
            {isProcessing ? 'Working…' : 'Search'}
          </button>
        </form>

        <div className="t-atelier-jumps">
          <button
            type="button"
            className="t-atelier-jump t-atelier-jump--free"
            onMouseEnter={() => setActiveBlueprint('jobs')}
            onMouseLeave={() => setActiveBlueprint(null)}
            onClick={() =>
              handleFeatureJump('jobs', '/explore', 'Explore Live Jobs', 'Explore Live Jobs')
            }
          >
            <span className="t-atelier-jump-dot" />
            Explore Live Jobs
          </button>

          <button
            type="button"
            className="t-atelier-jump"
            onMouseEnter={() => setActiveBlueprint('fit')}
            onMouseLeave={() => setActiveBlueprint(null)}
            onClick={() =>
              handleFeatureJump('fit', '/radar', '9-Pillar Fit Check', '9-Pillar Fit Check')
            }
          >
            <span className="t-atelier-jump-dot" />
            9-Pillar Fit
          </button>

          <button
            type="button"
            className="t-atelier-jump"
            onMouseEnter={() => setActiveBlueprint('cv')}
            onMouseLeave={() => setActiveBlueprint(null)}
            onClick={() =>
              handleFeatureJump('cv', '/studio', 'LaTeX CV Studio', 'LaTeX CV Studio')
            }
          >
            <span className="t-atelier-jump-dot" />
            CV Studio
          </button>

          <button
            type="button"
            className="t-atelier-jump"
            onMouseEnter={() => setActiveBlueprint('letter')}
            onMouseLeave={() => setActiveBlueprint(null)}
            onClick={() =>
              handleFeatureJump(
                'letter',
                '/cover-letters',
                'Paired Cover Letters',
                'Paired Cover Letters'
              )
            }
          >
            <span className="t-atelier-jump-dot" />
            Cover Letters
          </button>
        </div>
      </main>

      {gateState && (
        <div
          className="t-atelier-gate-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="atelier-gate-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeGate();
          }}
        >
          <div className="t-atelier-gate-modal">
            <h3 id="atelier-gate-title">{gateState.title}</h3>
            <p>
              You can search jobs freely. To use this feature on your own experience, create a quick
              Master Profile first.
            </p>
            <div className="t-atelier-gate-actions">
              <button
                type="button"
                className="t-atelier-btn-primary t-atelier-gate-primary"
                onClick={() => commitGate('register')}
              >
                Create Profile →
              </button>
              <button
                type="button"
                className="t-atelier-btn-tonal"
                onClick={() => commitGate('login')}
              >
                Sign in
              </button>
              <button type="button" className="t-atelier-btn-tonal" onClick={closeGate}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
