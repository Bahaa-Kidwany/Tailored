import React from 'react';
import { useWorkspace } from '../../context/WorkspaceContext';
import { TailoredIcon } from '../../brand/TailoredIcons';

export const CreateProfilePromptModal: React.FC = () => {
  const {
    profilePromptState,
    closeProfilePrompt,
    isAuthenticated,
    navigateTo,
  } = useWorkspace();

  if (!profilePromptState) return null;

  const handleCreateProfile = () => {
    closeProfilePrompt();
    navigateTo('/onboarding');
  };

  const handleSignIn = () => {
    closeProfilePrompt();
    navigateTo('/login');
  };

  return (
    <div
      className="t-atelier-gate-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-profile-prompt-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeProfilePrompt();
      }}
    >
      <div className="t-atelier-gate-modal" style={{ maxWidth: 460 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span className="t-eyebrow" style={{ color: 'var(--thread)' }}>
            Master Profile Required
          </span>
          <button
            type="button"
            className="t-btn t-btn--ghost t-btn--sm"
            aria-label="Close prompt"
            onClick={closeProfilePrompt}
          >
            <TailoredIcon name="close" size={14} />
          </button>
        </div>

        <h3 id="create-profile-prompt-title" style={{ marginTop: 8 }}>
          Create your Master Profile to continue
        </h3>

        <p style={{ margin: '8px 0 18px', fontSize: 14, lineHeight: 1.55, color: 'var(--n700)' }}>
          {profilePromptState.description ||
            `You can browse all services freely. To ${profilePromptState.actionLabel}, create your Master Profile first so Tailored can ground every score, CV, and letter in your real experience.`}
        </p>

        <div className="t-atelier-gate-actions">
          <button
            type="button"
            className="t-atelier-btn-primary t-atelier-gate-primary"
            onClick={handleCreateProfile}
          >
            Create Master Profile →
          </button>
          {!isAuthenticated && (
            <button
              type="button"
              className="t-atelier-btn-tonal"
              onClick={handleSignIn}
            >
              Sign in
            </button>
          )}
          <button
            type="button"
            className="t-atelier-btn-tonal"
            onClick={closeProfilePrompt}
          >
            Keep Browsing
          </button>
        </div>
      </div>
    </div>
  );
};
