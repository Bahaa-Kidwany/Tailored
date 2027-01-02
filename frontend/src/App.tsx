import React from 'react';
import { WorkspaceProvider, useWorkspace } from './context/WorkspaceContext';
import { AtelierSidebar } from './components/shell/AtelierSidebar';
import { IdentityDrawer } from './components/shell/IdentityDrawer';
import { CommandPalette } from './components/shell/CommandPalette';
import { NotificationsDrawer, ShortcutsHelpModal } from './components/shell/NotificationsDrawer';
import { WorkspaceAgentDrawer } from './components/shell/WorkspaceAgentDrawer';
import { ToastStack, OfflineBanner } from './components/shell/ToastStack';
import { QuickPeekJobDrawer } from './components/common/QuickPeekJobDrawer';
import { OutOfCreditsModal } from './components/common/OutOfCreditsModal';
import { CreateProfilePromptModal } from './components/common/CreateProfilePromptModal';

import { LandingPage } from './pages/LandingPage';
import { EarlyAccessLandingPage } from './pages/EarlyAccessLandingPage';
import { AuthPage } from './pages/AuthPage';
import {
  ForgotPasswordPage,
  ResetPasswordPage,
  VerifyEmailPage,
  OAuthCallbackPage,
} from './pages/AuthRecoveryPages';
import { OnboardingPage } from './pages/OnboardingPage';
import { CreditsGatePage } from './pages/CreditsGatePage';
import { DashboardPage } from './pages/DashboardPage';
import { RadarPage } from './pages/RadarPage';
import { JobDetailPage } from './pages/JobDetailPage';
import { CvStudioPage } from './pages/CvStudioPage';
import { CoverLetterStudioPage } from './pages/CoverLetterStudioPage';
import { PipelinePage } from './pages/PipelinePage';
import { ApplicationDetailPage } from './pages/ApplicationDetailPage';
import { MasterProfilePage } from './pages/MasterProfilePage';
import { PlansAndCreditsPage } from './pages/PlansAndCreditsPage';
import { AccountSettingsPage } from './pages/AccountSettingsPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { EmptyState } from './brand/BrandElements';
import {
  NotFoundPage,
  ServerErrorView,
  ServerErrorBoundary,
  MaintenancePage,
  OfflineFallbackPage,
  LegalDocPage,
} from './pages/SystemAndLegalPages';

const LANDING_MODE: 'waitlist' | 'full' =
  import.meta.env.VITE_LANDING_MODE === 'full' ? 'full' : 'waitlist';
const WAITLIST_SOURCE_PATHS = new Set(['/ig', '/fb', '/li', '/tt', '/x', '/wa']);

const WORKSPACE_SHELL_PREFIXES = [
  '/dashboard',
  '/radar',
  '/explore',
  '/jobs',
  '/interest',
  '/studio',
  '/cover-letters',
  '/cvs',
  '/pipeline',
  '/profile',
  '/plans',
  '/account',
  '/notifications',
];

const ROUTE_TO_SERVICE_KEY: { prefix: string; serviceKey: string; label: string }[] = [
  { prefix: '/radar', serviceKey: 'job_radar', label: 'Job Radar' },
  { prefix: '/jobs', serviceKey: 'job_radar', label: 'Job Radar' },
  { prefix: '/interest', serviceKey: 'job_radar', label: 'Job Radar' },
  { prefix: '/studio', serviceKey: 'cv_studio', label: 'CV Studio' },
  { prefix: '/cvs', serviceKey: 'cv_studio', label: 'CV Studio' },
  { prefix: '/cover-letters', serviceKey: 'cover_letters', label: 'Cover Letters' },
  { prefix: '/pipeline', serviceKey: 'pipeline', label: 'Application Pipeline' },
  { prefix: '/profile', serviceKey: 'master_profile', label: 'Master Profile' },
  { prefix: '/plans', serviceKey: 'billing', label: 'Plans & Billing' },
];

const AppRouter: React.FC = () => {
  const { currentPath, userRole, blockedServices, navigateTo } = useWorkspace();
  const clean = currentPath.length > 1 ? currentPath.replace(/\/+$/, '') : currentPath;

  const restrictedEntry =
    userRole !== 'admin'
      ? ROUTE_TO_SERVICE_KEY.find(
          (r) => (clean === r.prefix || clean.startsWith(`${r.prefix}/`)) && blockedServices.includes(r.serviceKey)
        )
      : undefined;

  const showWorkspaceShell =
    WORKSPACE_SHELL_PREFIXES.some(
      (prefix) => clean === prefix || clean.startsWith(`${prefix}/`)
    );
  const isDarkStudioRoute = showWorkspaceShell;

  const renderPage = () => {
    if (restrictedEntry) {
      return (
        <div className="t-studio-shell t-cv-studio-v2" style={{ padding: 48 }}>
          <EmptyState
            icon="lock"
            headline={`${restrictedEntry.label} is restricted`}
            subtext="Access to this service has been disabled for your account by an administrator."
            ctaLabel="Return to Dashboard"
            onCta={() => navigateTo('/dashboard')}
          />
        </div>
      );
    }
    if (clean === '/') {
      return LANDING_MODE === 'full' ? <LandingPage /> : <EarlyAccessLandingPage />;
    }
    if (LANDING_MODE === 'waitlist' && WAITLIST_SOURCE_PATHS.has(clean.toLowerCase())) {
      return <EarlyAccessLandingPage />;
    }
    if (clean === '/explore') return <RadarPage />;
    if (clean === '/login') return <AuthPage initialMode="signin" />;
    if (clean === '/register') return <AuthPage initialMode="signup" />;
    if (clean === '/forgot-password') return <ForgotPasswordPage />;
    if (clean === '/reset-password') return <ResetPasswordPage />;
    if (clean === '/verify-email') return <VerifyEmailPage />;
    if (clean === '/auth/oauth/google/callback') return <OAuthCallbackPage provider="google" />;
    if (clean === '/auth/oauth/linkedin/callback') return <OAuthCallbackPage provider="linkedin" />;
    if (clean === '/onboarding') return <OnboardingPage />;
    if (clean === '/trial') return <CreditsGatePage />;

    if (clean === '/dashboard') return <DashboardPage />;
    if (clean === '/radar') return <RadarPage />;
    if (/^\/jobs\/\d+$/.test(clean)) return <JobDetailPage />;
    if (clean === '/interest') return <RadarPage initialTab="saved" />;
    if (clean === '/cvs' || clean === '/studio') return <CvStudioPage />;
    if (clean === '/cover-letters') return <CoverLetterStudioPage />;
    if (clean === '/pipeline') return <PipelinePage />;
    if (/^\/pipeline\/[a-zA-Z0-9_-]+$/.test(clean)) return <ApplicationDetailPage />;
    if (clean === '/profile') return <MasterProfilePage />;
    if (clean === '/plans') return <PlansAndCreditsPage />;
    if (clean === '/account') return <AccountSettingsPage />;
    if (clean === '/notifications') return <NotificationsPage />;
    if (clean === '/admin' || clean.startsWith('/admin/')) return <AdminDashboardPage />;

    if (clean === '/500') return <ServerErrorView />;
    if (clean === '/maintenance') return <MaintenancePage />;
    if (clean === '/offline') return <OfflineFallbackPage />;
    if (clean === '/privacy') return <LegalDocPage mode="privacy" />;
    if (clean === '/terms') return <LegalDocPage mode="terms" />;
    return <NotFoundPage />;
  };

  return (
    <div className="t-app-shell">
      <OfflineBanner />
      {showWorkspaceShell ? (
        <div className={`t-workspace-frame ${isDarkStudioRoute ? 't-workspace-frame--dark' : ''}`}>
          <AtelierSidebar />
          <main className="t-workspace-main">{renderPage()}</main>
          <WorkspaceAgentDrawer />
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {renderPage()}
        </div>
      )}

      {/* Global Atelier Overlays */}
      <IdentityDrawer />
      <CommandPalette />
      <NotificationsDrawer />
      <QuickPeekJobDrawer />
      <OutOfCreditsModal />
      <CreateProfilePromptModal />
      <ShortcutsHelpModal />
      <ToastStack />
    </div>
  );
};

const AppWithBoundary: React.FC = () => {
  const { currentPath } = useWorkspace();
  return (
    <ServerErrorBoundary resetKey={currentPath}>
      <AppRouter />
    </ServerErrorBoundary>
  );
};

export function App() {
  return (
    <WorkspaceProvider>
      <AppWithBoundary />
    </WorkspaceProvider>
  );
}

export default App;
