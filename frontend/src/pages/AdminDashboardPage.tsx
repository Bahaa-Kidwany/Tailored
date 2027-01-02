import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { AtelierFrenchCurveBackdrop, BrandLockup, EmptyState } from '../brand/BrandElements';
import { TailoredIcon, type BrandIconName } from '../brand/TailoredIcons';
import {
  AdminAPI,
  PLAN_TIER_OPTIONS,
  type AdminApproveWaitlistResponse,
  type AdminFeatureFlagItem,
  type AdminServiceMeta,
  type AdminUserItem,
  type AdminWaitlistItem,
  type AdminWalletSummary,
  type PlanTier,
  type WaitlistReviewStatus,
} from '../services/adminApi';

type AdminSection = 'overview' | 'registrations' | 'users' | 'plans' | 'flags';

interface AdminNavGroup {
  label: string;
  items: {
    id: AdminSection;
    path: string;
    label: string;
    icon: BrandIconName;
  }[];
}

const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    label: 'Operations',
    items: [
      { id: 'overview', path: '/admin', label: 'Overview', icon: 'dashboard' },
      { id: 'registrations', path: '/admin/registrations', label: 'Registration Requests', icon: 'coverLetter' },
    ],
  },
  {
    label: 'Accounts & Billing',
    items: [
      { id: 'users', path: '/admin/users', label: 'Users & Access', icon: 'profile' },
      { id: 'plans', path: '/admin/plans', label: 'Plans & Threads', icon: 'credit' },
    ],
  },
  {
    label: 'Platform',
    items: [
      { id: 'flags', path: '/admin/flags', label: 'Feature Flags', icon: 'settings' },
    ],
  },
];

const DEFAULT_SERVICES_CATALOG: AdminServiceMeta[] = [
  { key: 'job_radar', label: 'Job Radar', description: 'Search jobs, shortlist, and URL ingest.', prefixes: ['/api/v1/jobs', '/api/v1/interest'] },
  { key: 'cv_studio', label: 'CV Studio', description: 'Tailor CVs, compile LaTeX, export PDFs.', prefixes: ['/api/v1/cv-fit'] },
  { key: 'cover_letters', label: 'Cover Letters', description: 'Generate cover letters and outreach.', prefixes: ['/api/v1/cover-letters', '/api/v1/email'] },
  { key: 'pipeline', label: 'Application Pipeline', description: 'Track applications and follow-ups.', prefixes: ['/api/v1/pipeline'] },
  { key: 'ai_coach', label: 'Tailored AI Coach', description: 'Workspace AI copilot.', prefixes: ['/api/v1/agent'] },
  { key: 'master_profile', label: 'Master Profile', description: 'Edit profile, personas, and LaTeX.', prefixes: ['/api/v1/profiles'] },
  { key: 'billing', label: 'Plans & Billing', description: 'Wallet balance and credit packs.', prefixes: ['/api/v1/credits'] },
];

const COUNTRY_LABELS: Record<string, string> = {
  egypt: 'Egypt',
  saudi_arabia: 'Saudi Arabia',
  uae: 'UAE',
  other: 'Other',
};

const STATUS_LABELS: Record<string, string> = {
  student: 'Student',
  fresh_graduate: 'Fresh graduate',
  working: 'Working',
};

function resolveAdminSection(pathname: string): AdminSection {
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (clean.startsWith('/admin/registrations')) return 'registrations';
  if (clean.startsWith('/admin/users')) return 'users';
  if (clean.startsWith('/admin/plans')) return 'plans';
  if (clean.startsWith('/admin/flags')) return 'flags';
  return 'overview';
}

function csvCell(val: string | number | null | undefined): string {
  const str = String(val ?? '');
  return `"${str.replace(/"/g, '""')}"`;
}

export const AdminDashboardPage: React.FC = () => {
  const { currentPath, userRole, userEmail, navigateTo, signOut, pushToast } = useWorkspace();
  const activeSection = resolveAdminSection(currentPath);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Core data
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [walletsByUser, setWalletsByUser] = useState<Record<string, AdminWalletSummary>>({});
  const [planSummary, setPlanSummary] = useState<Record<string, number>>({});
  const [services, setServices] = useState<AdminServiceMeta[]>(DEFAULT_SERVICES_CATALOG);
  const [waitlist, setWaitlist] = useState<AdminWaitlistItem[]>([]);
  const [waitlistCounts, setWaitlistCounts] = useState({ total: 0, pending: 0, approved: 0, rejected: 0 });
  const [flags, setFlags] = useState<Record<string, AdminFeatureFlagItem>>({});
  const [flagDrafts, setFlagDrafts] = useState<Record<string, { enabled: boolean; rollout_percent: number; description: string }>>({});
  const [loading, setLoading] = useState(false);

  // Registration filters
  const [regTab, setRegTab] = useState<'all' | WaitlistReviewStatus>('pending');
  const [regSearch, setRegSearch] = useState('');
  const [regCountry, setRegCountry] = useState('all');

  // Approve modal state
  const [approveTarget, setApproveTarget] = useState<AdminWaitlistItem | null>(null);
  const [approveName, setApproveName] = useState('');
  const [approvePassword, setApprovePassword] = useState('');
  const [approvePlan, setApprovePlan] = useState<PlanTier>('free');
  const [approveCredits, setApproveCredits] = useState<number>(2);
  const [approveNote, setApproveNote] = useState('');
  const [approveSendEmail, setApproveSendEmail] = useState(true);
  const [approveBusy, setApproveBusy] = useState(false);
  const [approveResult, setApproveResult] = useState<AdminApproveWaitlistResponse | null>(null);

  // Reject modal state
  const [rejectTarget, setRejectTarget] = useState<AdminWaitlistItem | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);

  // Users filters
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'user' | 'admin'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'locked'>('all');
  const [planFilter, setPlanFilter] = useState<'all' | PlanTier>('all');

  // Add User modal
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');
  const [newVerified, setNewVerified] = useState(true);
  const [newPlan, setNewPlan] = useState<PlanTier>('free');
  const [newCredits, setNewCredits] = useState<number>(2);
  const [creating, setCreating] = useState(false);

  // Selected user drawer
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [editPlanTier, setEditPlanTier] = useState<PlanTier>('free');
  const [editCredits, setEditCredits] = useState<number>(0);
  const [planReason, setPlanReason] = useState('');
  const [deleteConfirmEmail, setDeleteConfirmEmail] = useState('');
  const [savingAction, setSavingAction] = useState(false);

  // Flags saving
  const [savingFlagKey, setSavingFlagKey] = useState<string | null>(null);

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    try {
      const [usersRes, walletsRes, svcRes, wlRes, flagsRes] = await Promise.all([
        AdminAPI.listUsers({ limit: 200 }),
        AdminAPI.listWallets().catch(() => ({ wallets: [] as AdminWalletSummary[], summary_by_plan: {} })),
        AdminAPI.listServices().catch(() => ({ services: DEFAULT_SERVICES_CATALOG })),
        AdminAPI.listWaitlist().catch(() => ({
          total: 0,
          pending_count: 0,
          approved_count: 0,
          rejected_count: 0,
          signups: [] as AdminWaitlistItem[],
        })),
        AdminAPI.listFlags().catch(() => ({} as Record<string, AdminFeatureFlagItem>)),
      ]);
      setUsers(usersRes.users);
      const map: Record<string, AdminWalletSummary> = {};
      for (const w of walletsRes.wallets) {
        map[w.user_id] = w;
      }
      setWalletsByUser(map);
      setPlanSummary(walletsRes.summary_by_plan || {});
      if (svcRes.services.length > 0) setServices(svcRes.services);
      setWaitlist(wlRes.signups || []);
      setWaitlistCounts({
        total: wlRes.total ?? 0,
        pending: wlRes.pending_count ?? 0,
        approved: wlRes.approved_count ?? 0,
        rejected: wlRes.rejected_count ?? 0,
      });
      setFlags(flagsRes || {});
      const drafts: Record<string, { enabled: boolean; rollout_percent: number; description: string }> = {};
      for (const [k, v] of Object.entries(flagsRes || {})) {
        drafts[k] = {
          enabled: Boolean(v.enabled),
          rollout_percent: Number(v.rollout_percent ?? 100),
          description: v.description || '',
        };
      }
      setFlagDrafts(drafts);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to load admin data.', { variant: 'error' });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (userRole === 'admin') {
      void loadAdminData();
    }
  }, [userRole, loadAdminData]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setApproveTarget(null);
        setApproveResult(null);
        setRejectTarget(null);
        setAddOpen(false);
        setSelectedUserId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (statusFilter !== 'all' && u.status !== statusFilter) return false;
      const wPlan = walletsByUser[u.id]?.plan_tier || 'free';
      if (planFilter !== 'all' && wPlan !== planFilter) return false;
      if (q) {
        const hay = `${u.email} ${u.full_name} ${u.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [users, walletsByUser, search, roleFilter, statusFilter, planFilter]);

  const filteredWaitlist = useMemo(() => {
    const q = regSearch.trim().toLowerCase();
    return waitlist.filter((r) => {
      const rs = r.review_status || 'pending';
      if (regTab !== 'all' && rs !== regTab) return false;
      if (regCountry !== 'all' && (r.country || '').toLowerCase() !== regCountry) return false;
      if (q) {
        const hay = `${r.email} ${r.university} ${r.source} ${r.country}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [waitlist, regTab, regSearch, regCountry]);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) || null,
    [users, selectedUserId]
  );

  const openManageDrawer = (u: AdminUserItem) => {
    const w = walletsByUser[u.id];
    setSelectedUserId(u.id);
    setEditPlanTier((w?.plan_tier as PlanTier) || 'free');
    setEditCredits(w?.available_credits ?? 0);
    setPlanReason('');
    setDeleteConfirmEmail('');
  };

  const openApproveModal = (item: AdminWaitlistItem) => {
    setApproveTarget(item);
    setApproveResult(null);
    setApproveName(item.email.split('@')[0] || '');
    setApprovePassword('');
    setApprovePlan('free');
    setApproveCredits(2);
    setApproveNote(item.review_note || '');
    setApproveSendEmail(true);
  };

  const handleConfirmApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveTarget) return;
    setApproveBusy(true);
    try {
      const res = await AdminAPI.approveWaitlist(approveTarget.id, {
        full_name: approveName.trim(),
        password: approvePassword.trim(),
        note: approveNote.trim(),
        send_email: approveSendEmail,
      });
      await AdminAPI.updateUserPlan(res.user.id, {
        plan_tier: approvePlan,
        set_credits: Math.max(0, approveCredits),
        reason: `Early access approval (${approvePlan})`,
      }).catch(() => {});
      setApproveResult(res);
      pushToast(`Approved ${res.user.email} and activated account.`, { variant: 'success' });
      await loadAdminData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to approve registration.', { variant: 'error' });
    } finally {
      setApproveBusy(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!approveResult) return;
    const pwLine = approveResult.temporary_password
      ? `Password: ${approveResult.temporary_password}\n`
      : 'Sign in using your existing password.\n';
    const msg =
      `Welcome to Tailored!\n\n` +
      `Your early-access request has been approved.\n` +
      `Sign in: https://tailored-job.com/login\n` +
      `Email: ${approveResult.user.email}\n` +
      pwLine +
      `\nأهلاً بيك في تفصيل! تم قبول طلبك للدخول المبكر.`;
    try {
      await navigator.clipboard.writeText(msg);
      pushToast('Copied invite message to clipboard.', { variant: 'success' });
    } catch {
      pushToast('Could not copy automatically — select the credentials above.', { variant: 'warn' });
    }
  };

  const handleConfirmReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setRejectBusy(true);
    try {
      await AdminAPI.rejectWaitlist(rejectTarget.id, rejectNote.trim());
      pushToast(`Rejected request from ${rejectTarget.email}.`, { variant: 'info' });
      setRejectTarget(null);
      setRejectNote('');
      await loadAdminData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to reject request.', { variant: 'error' });
    } finally {
      setRejectBusy(false);
    }
  };

  const handleReopenRequest = async (item: AdminWaitlistItem) => {
    try {
      await AdminAPI.reopenWaitlist(item.id);
      pushToast(`Moved ${item.email} back to Pending.`, { variant: 'success' });
      await loadAdminData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to reopen request.', { variant: 'error' });
    }
  };

  const handleDeleteWaitlistRow = async (item: AdminWaitlistItem) => {
    try {
      await AdminAPI.deleteWaitlist(item.id);
      pushToast(`Deleted registration request for ${item.email}.`, { variant: 'info' });
      await loadAdminData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to delete request.', { variant: 'error' });
    }
  };

  const handleExportWaitlistCsv = () => {
    const header = ['Email', 'Country', 'Status', 'University', 'Source', 'Review Status', 'Review Note', 'Submitted At'];
    const lines = [
      header.map(csvCell).join(','),
      ...filteredWaitlist.map((r) =>
        [
          r.email,
          COUNTRY_LABELS[r.country] || r.country,
          STATUS_LABELS[r.status] || r.status,
          r.university,
          r.source,
          r.review_status,
          r.review_note,
          r.created_at,
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tailored-registrations-${regTab}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast(`Exported ${filteredWaitlist.length} rows to CSV.`, { variant: 'success' });
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim() || newPassword.length < 6) {
      pushToast('Valid email and password (6+ chars) are required.', { variant: 'warn' });
      return;
    }
    setCreating(true);
    try {
      const created = await AdminAPI.createUser({
        email: newEmail.trim(),
        full_name: newName.trim(),
        password: newPassword,
        role: newRole,
        email_verified: newVerified,
      });
      await AdminAPI.updateUserPlan(created.id, {
        plan_tier: newPlan,
        set_credits: Math.max(0, newCredits),
        reason: 'Admin initial account setup',
      }).catch(() => {});
      pushToast(`Created user ${created.email}.`, { variant: 'success' });
      setAddOpen(false);
      setNewName('');
      setNewEmail('');
      setNewPassword('');
      setNewRole('user');
      setNewPlan('free');
      setNewCredits(2);
      await loadAdminData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to create user.', { variant: 'error' });
    } finally {
      setCreating(false);
    }
  };

  const handleUpdateUserField = async (patch: { role?: 'user' | 'admin'; status?: 'active' | 'locked' }) => {
    if (!selectedUser) return;
    setSavingAction(true);
    try {
      const updated = await AdminAPI.updateUser(selectedUser.id, patch);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      pushToast(`Updated ${updated.email}.`, { variant: 'success' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Update failed.', { variant: 'error' });
    } finally {
      setSavingAction(false);
    }
  };

  const handleToggleServiceBlock = async (serviceKey: string) => {
    if (!selectedUser) return;
    const isBlocked = selectedUser.blocked_services.includes(serviceKey);
    const next = isBlocked
      ? selectedUser.blocked_services.filter((k) => k !== serviceKey)
      : [...selectedUser.blocked_services, serviceKey];
    setSavingAction(true);
    try {
      const res = await AdminAPI.setBlockedServices(selectedUser.id, next);
      setUsers((prev) =>
        prev.map((u) => (u.id === selectedUser.id ? { ...u, blocked_services: res.blocked_services } : u))
      );
      pushToast(
        isBlocked ? `Unblocked ${serviceKey} for ${selectedUser.email}.` : `Blocked ${serviceKey} for ${selectedUser.email}.`,
        { variant: 'success' }
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to update service blocks.', { variant: 'error' });
    } finally {
      setSavingAction(false);
    }
  };

  const handleSavePlan = async () => {
    if (!selectedUser) return;
    setSavingAction(true);
    try {
      const updated = await AdminAPI.updateUserPlan(selectedUser.id, {
        plan_tier: editPlanTier,
        set_credits: Math.max(0, editCredits),
        reason: planReason.trim() || `Admin plan update (${editPlanTier})`,
      });
      setWalletsByUser((prev) => ({ ...prev, [selectedUser.id]: updated }));
      pushToast(`Updated plan (${updated.plan_tier}) & threads (${updated.available_credits}) for ${selectedUser.email}.`, {
        variant: 'success',
      });
      setPlanReason('');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to update plan.', { variant: 'error' });
    } finally {
      setSavingAction(false);
    }
  };

  const handleDeleteUser = async () => {
    if (!selectedUser) return;
    if (deleteConfirmEmail.trim().toLowerCase() !== selectedUser.email.toLowerCase()) {
      pushToast('Type the exact user email to confirm deletion.', { variant: 'warn' });
      return;
    }
    setSavingAction(true);
    try {
      await AdminAPI.deleteUser(selectedUser.id);
      setUsers((prev) => prev.filter((u) => u.id !== selectedUser.id));
      setSelectedUserId(null);
      pushToast(`Removed user ${selectedUser.email} and erased their data.`, { variant: 'success' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to delete user.', { variant: 'error' });
    } finally {
      setSavingAction(false);
    }
  };

  const handleSaveFlag = async (key: string) => {
    const draft = flagDrafts[key];
    if (!draft) return;
    setSavingFlagKey(key);
    try {
      const res = await AdminAPI.updateFlag(key, {
        enabled: draft.enabled,
        rollout_percent: Math.max(0, Math.min(100, draft.rollout_percent)),
        description: draft.description,
      });
      setFlags((prev) => ({ ...prev, [key]: res.flag }));
      pushToast(`Saved flag ${key}.`, { variant: 'success' });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Failed to update flag.', { variant: 'error' });
    } finally {
      setSavingFlagKey(null);
    }
  };

  if (userRole !== 'admin') {
    return (
      <div className="t-auth-shell t-cv-studio-v2" style={{ justifyContent: 'center', alignItems: 'center', padding: 48 }}>
        <AtelierFrenchCurveBackdrop />
        <div style={{ position: 'relative', zIndex: 2, maxWidth: 480 }}>
          <EmptyState
            icon="lock"
            headline="Administrator access required"
            subtext="Only accounts with the administrator role can access the Tailored Admin Console."
            ctaLabel="Return to Dashboard"
            onCta={() => navigateTo('/dashboard')}
          />
        </div>
      </div>
    );
  }

  const totalActive = users.filter((u) => u.status === 'active').length;
  const totalLocked = users.filter((u) => u.status === 'locked').length;
  const totalRestricted = users.filter((u) => u.blocked_services.length > 0).length;
  const pendingPreview = waitlist.filter((r) => (r.review_status || 'pending') === 'pending').slice(0, 6);

  const pageTitleMap: Record<AdminSection, string> = {
    overview: 'Admin Overview',
    registrations: 'Registration Requests',
    users: 'Users & Access',
    plans: 'Plans & Threads',
    flags: 'Feature Flags',
  };

  return (
    <div className="t-admin-frame">
      {/* Dedicated Standalone Admin Left Sidebar */}
      <aside className={`t-admin-sidebar ${sidebarCollapsed ? 't-admin-sidebar--collapsed' : ''}`} aria-label="Admin navigation">
        <div className="t-admin-sidebar-head">
          <button
            type="button"
            className="t-sidebar-logo-btn"
            onClick={() => navigateTo('/admin')}
            title="Admin Overview"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}
          >
            <BrandLockup
              variant={sidebarCollapsed ? 'symbol' : 'horizontal'}
              mode="knock"
              size={22}
              color="var(--chalk)"
              threadColor="var(--thread)"
            />
            {!sidebarCollapsed && <span className="t-admin-badge">Admin</span>}
          </button>
          <button
            type="button"
            className="t-sidebar-collapse-btn"
            onClick={() => setSidebarCollapsed((v) => !v)}
            aria-label={sidebarCollapsed ? 'Expand admin sidebar' : 'Collapse admin sidebar'}
          >
            <TailoredIcon name={sidebarCollapsed ? 'expand' : 'collapse'} size={14} color="var(--chalk)" />
          </button>
        </div>

        <div className="t-admin-nav-scroll">
          {ADMIN_NAV_GROUPS.map((group) => (
            <div key={group.label}>
              {!sidebarCollapsed && <div className="t-sidebar-section-label">{group.label}</div>}
              <nav className="t-sidebar-nav" aria-label={group.label}>
                {group.items.map((item) => {
                  const active = activeSection === item.id;
                  const badge =
                    item.id === 'registrations'
                      ? waitlistCounts.pending > 0
                        ? waitlistCounts.pending
                        : null
                      : item.id === 'users'
                        ? users.length
                        : null;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`t-sidebar-item ${active ? 't-sidebar-item--active' : ''}`}
                      onClick={() => navigateTo(item.path)}
                      title={sidebarCollapsed ? item.label : undefined}
                      aria-current={active ? 'page' : undefined}
                    >
                      <span className="t-sidebar-item-left">
                        <TailoredIcon
                          name={item.icon}
                          size={16}
                          color={active ? 'var(--paper)' : 'var(--chalk)'}
                        />
                        {!sidebarCollapsed && <span>{item.label}</span>}
                      </span>
                      {!sidebarCollapsed && badge !== null && (
                        <span
                          className={item.id === 'registrations' ? 't-admin-count-pill' : 't-sidebar-badge'}
                        >
                          {badge}
                        </span>
                      )}
                      {sidebarCollapsed && item.id === 'registrations' && waitlistCounts.pending > 0 && (
                        <span className="t-sidebar-mini-dot" />
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>
          ))}
        </div>

        <div className="t-sidebar-bottom" style={{ borderTop: '1px solid rgba(229, 224, 218, 0.08)', paddingTop: 12 }}>
          {!sidebarCollapsed && (
            <div style={{ padding: '0 8px 10px', fontSize: 11.5, color: 'rgba(229, 224, 218, 0.56)' }}>
              <div className="t-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {userEmail || 'admin'}
              </div>
            </div>
          )}
          <nav className="t-sidebar-nav">
            <button
              type="button"
              className="t-sidebar-item"
              onClick={() => navigateTo('/dashboard')}
              title="Open App Workspace"
            >
              <span className="t-sidebar-item-left">
                <TailoredIcon name="external" size={15} color="var(--kraft)" />
                {!sidebarCollapsed && <span>Open App Workspace</span>}
              </span>
            </button>
            <button
              type="button"
              className="t-sidebar-item"
              onClick={signOut}
              title="Sign Out"
            >
              <span className="t-sidebar-item-left">
                <TailoredIcon name="back" size={15} color="var(--chalk)" />
                {!sidebarCollapsed && <span>Sign Out</span>}
              </span>
            </button>
          </nav>
        </div>
      </aside>

      {/* Main Admin Stage */}
      <main className="t-admin-main">
        <div className="t-dash-shell" style={{ minHeight: '100%' }}>
          <header className="t-dash-bar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <h1 style={{ fontSize: 20, margin: 0, color: 'var(--paper)' }}>{pageTitleMap[activeSection]}</h1>
              {activeSection === 'registrations' && waitlistCounts.pending > 0 && (
                <span className="t-admin-count-pill">{waitlistCounts.pending} pending</span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="t-atelier-topbar-ghost"
                disabled={loading}
                onClick={() => void loadAdminData()}
              >
                <TailoredIcon name="refresh" size={13} color="var(--chalk)" />
                <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
              </button>
              {activeSection === 'registrations' && (
                <button
                  type="button"
                  className="t-atelier-btn-primary"
                  onClick={handleExportWaitlistCsv}
                >
                  <TailoredIcon name="download" size={13} color="var(--ink)" />
                  <span>Export CSV</span>
                </button>
              )}
              {activeSection === 'users' && (
                <button
                  type="button"
                  className="t-atelier-btn-primary"
                  onClick={() => setAddOpen(true)}
                >
                  <TailoredIcon name="plus" size={13} color="var(--ink)" />
                  <span>Add User</span>
                </button>
              )}
            </div>
          </header>

          <div className="t-dash-stage">
            <AtelierFrenchCurveBackdrop />

            <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* OVERVIEW PAGE */}
              {activeSection === 'overview' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
                    <button
                      type="button"
                      className="t-dash-panel"
                      style={{
                        padding: '14px 18px',
                        textAlign: 'left',
                        cursor: 'pointer',
                        border: waitlistCounts.pending > 0 ? '1.5px solid var(--thread)' : undefined,
                      }}
                      onClick={() => navigateTo('/admin/registrations')}
                    >
                      <div style={{ fontSize: 12, color: waitlistCounts.pending > 0 ? 'var(--alarm)' : 'var(--n500)', fontWeight: 600 }}>
                        Pending Registrations
                      </div>
                      <div className="t-mono" style={{ fontSize: 28, fontWeight: 700, color: 'var(--ink)', marginTop: 4 }}>
                        {waitlistCounts.pending}
                      </div>
                    </button>
                    {[
                      { label: 'Total Registrations', value: waitlistCounts.total },
                      { label: 'Total Users', value: users.length },
                      { label: 'Active Accounts', value: totalActive },
                      { label: 'Locked / Restricted', value: totalLocked + totalRestricted },
                    ].map((kpi) => (
                      <div key={kpi.label} className="t-dash-panel" style={{ padding: '14px 18px' }}>
                        <div style={{ fontSize: 12, color: 'var(--n500)', fontWeight: 600 }}>{kpi.label}</div>
                        <div className="t-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--ink)', marginTop: 4 }}>
                          {kpi.value}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="t-atelier-grid-2">
                    <section className="t-dash-panel" style={{ padding: 20 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                        <h2 style={{ fontSize: 17, margin: 0 }}>Latest Pending Requests</h2>
                        <button type="button" className="t-atelier-btn-tonal" onClick={() => navigateTo('/admin/registrations')}>
                          Review All →
                        </button>
                      </div>
                      {pendingPreview.length === 0 ? (
                        <p style={{ fontSize: 13.5, color: 'var(--n500)', margin: 0 }}>
                          No pending early-access registration requests right now.
                        </p>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {pendingPreview.map((r) => (
                            <div
                              key={r.id}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: 10,
                                padding: '10px 12px',
                                borderRadius: 10,
                                background: 'var(--paper)',
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div className="t-mono" style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {r.email}
                                </div>
                                <div style={{ fontSize: 12, color: 'var(--n500)' }}>
                                  {COUNTRY_LABELS[r.country] || r.country}
                                  {r.status ? ` · ${STATUS_LABELS[r.status] || r.status}` : ''}
                                  {r.source ? ` · src: ${r.source}` : ''}
                                </div>
                              </div>
                              <button type="button" className="t-atelier-btn-primary" onClick={() => openApproveModal(r)}>
                                Approve
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>

                    <section className="t-dash-panel" style={{ padding: 20 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                        <h2 style={{ fontSize: 17, margin: 0 }}>Recent Accounts</h2>
                        <button type="button" className="t-atelier-btn-tonal" onClick={() => navigateTo('/admin/users')}>
                          Manage Users →
                        </button>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {users.slice(0, 6).map((u) => (
                          <div
                            key={u.id}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 12px',
                              borderRadius: 10,
                              background: 'var(--paper)',
                              cursor: 'pointer',
                            }}
                            onClick={() => openManageDrawer(u)}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 13.5, fontWeight: 600 }}>{u.full_name || '—'}</div>
                              <div className="t-mono" style={{ fontSize: 12, color: 'var(--n500)' }}>{u.email}</div>
                            </div>
                            <span className={`t-dash-tag ${u.role === 'admin' ? 't-dash-tag--green' : 't-dash-tag--paper'}`}>
                              {u.role}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>
                </>
              )}

              {/* REGISTRATION REQUESTS PAGE */}
              {activeSection === 'registrations' && (
                <section className="t-dash-panel" style={{ padding: 20 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
                    <div className="t-admin-subtabs" role="tablist" aria-label="Registration status filter">
                      {(
                        [
                          { id: 'pending', label: `Pending (${waitlistCounts.pending})` },
                          { id: 'approved', label: `Approved (${waitlistCounts.approved})` },
                          { id: 'rejected', label: `Rejected (${waitlistCounts.rejected})` },
                          { id: 'all', label: `All (${waitlistCounts.total})` },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={regTab === tab.id}
                          className={`t-admin-subtab ${regTab === tab.id ? 't-admin-subtab--active' : ''}`}
                          onClick={() => setRegTab(tab.id)}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <input
                        className="t-input"
                        style={{ minWidth: 230 }}
                        placeholder="Search email, university, source..."
                        value={regSearch}
                        onChange={(e) => setRegSearch(e.target.value)}
                      />
                      <select
                        className="t-input"
                        style={{ width: 'auto' }}
                        value={regCountry}
                        onChange={(e) => setRegCountry(e.target.value)}
                      >
                        <option value="all">All Countries</option>
                        <option value="egypt">Egypt</option>
                        <option value="saudi_arabia">Saudi Arabia</option>
                        <option value="uae">UAE</option>
                        <option value="other">Other</option>
                      </select>
                    </div>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
                      <thead>
                        <tr style={{ textAlign: 'left', borderBottom: '1.5px solid var(--n300)', color: 'var(--n500)', fontSize: 12 }}>
                          <th style={{ padding: '10px 8px' }}>Applicant</th>
                          <th style={{ padding: '10px 8px' }}>Country</th>
                          <th style={{ padding: '10px 8px' }}>Profile &amp; University</th>
                          <th style={{ padding: '10px 8px' }}>Source</th>
                          <th style={{ padding: '10px 8px' }}>Status</th>
                          <th style={{ padding: '10px 8px', textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredWaitlist.length === 0 ? (
                          <tr>
                            <td colSpan={6} style={{ padding: 32, textAlign: 'center', color: 'var(--n500)' }}>
                              No registration requests match this filter.
                            </td>
                          </tr>
                        ) : (
                          filteredWaitlist.map((r) => {
                            const rs = r.review_status || 'pending';
                            const linkedUser = r.approved_user_id ? users.find((u) => u.id === r.approved_user_id) : users.find((u) => u.email === r.email);
                            return (
                              <tr key={r.id} style={{ borderBottom: '1px solid rgba(26, 20, 18, 0.06)' }}>
                                <td style={{ padding: '12px 8px' }}>
                                  <div className="t-mono" style={{ fontWeight: 600, color: 'var(--ink)' }}>{r.email}</div>
                                  <div style={{ fontSize: 11.5, color: 'var(--n500)' }}>
                                    {new Date(r.created_at).toLocaleString()}
                                  </div>
                                </td>
                                <td style={{ padding: '12px 8px' }}>{COUNTRY_LABELS[r.country] || r.country}</td>
                                <td style={{ padding: '12px 8px' }}>
                                  <div>{STATUS_LABELS[r.status] || r.status || '—'}</div>
                                  {r.university && (
                                    <div style={{ fontSize: 12, color: 'var(--n500)' }}>{r.university}</div>
                                  )}
                                </td>
                                <td style={{ padding: '12px 8px' }}>
                                  <span className="t-dash-tag t-dash-tag--paper t-mono" style={{ fontSize: 11 }}>
                                    {r.source || 'direct'}
                                  </span>
                                </td>
                                <td style={{ padding: '12px 8px' }}>
                                  <span
                                    className="t-dash-tag"
                                    style={{
                                      background:
                                        rs === 'approved'
                                          ? 'rgba(22, 101, 52, 0.1)'
                                          : rs === 'rejected'
                                            ? 'rgba(143, 29, 44, 0.1)'
                                            : 'rgba(227, 154, 27, 0.18)',
                                      color:
                                        rs === 'approved'
                                          ? 'var(--green)'
                                          : rs === 'rejected'
                                            ? 'var(--alarm)'
                                            : 'var(--ink)',
                                      textTransform: 'capitalize',
                                    }}
                                  >
                                    {rs}
                                  </span>
                                  {r.review_note && (
                                    <div style={{ fontSize: 11.5, color: 'var(--n500)', marginTop: 3, maxWidth: 180 }}>
                                      {r.review_note}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                    {rs === 'pending' && (
                                      <>
                                        <button
                                          type="button"
                                          className="t-atelier-btn-primary"
                                          onClick={() => openApproveModal(r)}
                                        >
                                          Approve
                                        </button>
                                        <button
                                          type="button"
                                          className="t-atelier-btn-tonal"
                                          style={{ color: 'var(--alarm)' }}
                                          onClick={() => {
                                            setRejectTarget(r);
                                            setRejectNote('');
                                          }}
                                        >
                                          Reject
                                        </button>
                                      </>
                                    )}
                                    {rs === 'approved' && linkedUser && (
                                      <button
                                        type="button"
                                        className="t-atelier-btn-tonal"
                                        onClick={() => {
                                          navigateTo('/admin/users');
                                          openManageDrawer(linkedUser);
                                        }}
                                      >
                                        Manage User →
                                      </button>
                                    )}
                                    {rs === 'rejected' && (
                                      <>
                                        <button
                                          type="button"
                                          className="t-atelier-btn-tonal"
                                          onClick={() => void handleReopenRequest(r)}
                                        >
                                          Reopen
                                        </button>
                                        <button
                                          type="button"
                                          className="t-atelier-icon-btn"
                                          title="Delete request"
                                          aria-label={`Delete ${r.email}`}
                                          onClick={() => void handleDeleteWaitlistRow(r)}
                                        >
                                          <TailoredIcon name="trash" size={14} color="var(--alarm)" />
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* USERS & ACCESS PAGE */}
              {activeSection === 'users' && (
                <section className="t-dash-panel" style={{ padding: 20 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                    <input
                      className="t-input"
                      style={{ maxWidth: 320 }}
                      placeholder="Search users by name, email, or ID..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <select className="t-input" style={{ width: 'auto' }} value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as 'all' | 'user' | 'admin')}>
                        <option value="all">All Roles</option>
                        <option value="user">User</option>
                        <option value="admin">Admin</option>
                      </select>
                      <select className="t-input" style={{ width: 'auto' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'locked')}>
                        <option value="all">All Status</option>
                        <option value="active">Active</option>
                        <option value="locked">Locked</option>
                      </select>
                      <select className="t-input" style={{ width: 'auto' }} value={planFilter} onChange={(e) => setPlanFilter(e.target.value as 'all' | PlanTier)}>
                        <option value="all">All Plans</option>
                        {PLAN_TIER_OPTIONS.map((p) => (
                          <option key={p.id} value={p.id}>{p.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
                      <thead>
                        <tr style={{ textAlign: 'left', borderBottom: '1.5px solid var(--n300)', color: 'var(--n500)', fontSize: 12 }}>
                          <th style={{ padding: '10px 8px' }}>User</th>
                          <th style={{ padding: '10px 8px' }}>Role</th>
                          <th style={{ padding: '10px 8px' }}>Status</th>
                          <th style={{ padding: '10px 8px' }}>Plan &amp; Threads</th>
                          <th style={{ padding: '10px 8px' }}>Blocked Services</th>
                          <th style={{ padding: '10px 8px', textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredUsers.length === 0 ? (
                          <tr>
                            <td colSpan={6} style={{ padding: 28, textAlign: 'center', color: 'var(--n500)' }}>
                              No users match your current filters.
                            </td>
                          </tr>
                        ) : (
                          filteredUsers.map((u) => {
                            const w = walletsByUser[u.id];
                            const plan = w?.plan_tier || 'free';
                            const credits = w?.available_credits ?? 0;
                            return (
                              <tr
                                key={u.id}
                                style={{ borderBottom: '1px solid rgba(26, 20, 18, 0.06)', cursor: 'pointer' }}
                                onClick={() => openManageDrawer(u)}
                              >
                                <td style={{ padding: '12px 8px' }}>
                                  <div style={{ fontWeight: 600, color: 'var(--ink)' }}>{u.full_name || '—'}</div>
                                  <div className="t-mono" style={{ fontSize: 12, color: 'var(--n500)' }}>{u.email}</div>
                                </td>
                                <td style={{ padding: '12px 8px' }}>
                                  <span className={`t-dash-tag ${u.role === 'admin' ? 't-dash-tag--green' : 't-dash-tag--paper'}`}>
                                    {u.role}
                                  </span>
                                </td>
                                <td style={{ padding: '12px 8px' }}>
                                  <span
                                    className="t-dash-tag"
                                    style={{
                                      background: u.status === 'locked' ? 'rgba(143, 29, 44, 0.1)' : 'rgba(22, 101, 52, 0.09)',
                                      color: u.status === 'locked' ? 'var(--alarm)' : 'var(--green)',
                                    }}
                                  >
                                    {u.status}
                                  </span>
                                </td>
                                <td style={{ padding: '12px 8px' }}>
                                  <span className="t-mono" style={{ fontWeight: 600, textTransform: 'capitalize' }}>{plan}</span>
                                  <span style={{ color: 'var(--n500)' }}> · {credits} th</span>
                                </td>
                                <td style={{ padding: '12px 8px' }}>
                                  {u.blocked_services.length === 0 ? (
                                    <span style={{ fontSize: 12, color: 'var(--n500)' }}>None</span>
                                  ) : (
                                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                      {u.blocked_services.map((sk) => (
                                        <span
                                          key={sk}
                                          className="t-dash-tag"
                                          style={{ background: 'rgba(143, 29, 44, 0.08)', color: 'var(--alarm)', fontSize: 11 }}
                                        >
                                          {services.find((s) => s.key === sk)?.label || sk}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </td>
                                <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                                  <button
                                    type="button"
                                    className="t-atelier-btn-tonal"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openManageDrawer(u);
                                    }}
                                  >
                                    Manage
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {/* PLANS & THREADS PAGE */}
              {activeSection === 'plans' && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                    {PLAN_TIER_OPTIONS.map((tier) => {
                      const count =
                        planSummary[tier.id] ??
                        users.filter((u) => (walletsByUser[u.id]?.plan_tier || 'free') === tier.id).length;
                      return (
                        <div key={tier.id} className="t-dash-panel" style={{ padding: '14px 18px' }}>
                          <div style={{ fontSize: 12, color: 'var(--n500)', fontWeight: 600 }}>{tier.label}</div>
                          <div className="t-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--ink)', marginTop: 4 }}>
                            {count}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <section className="t-dash-panel" style={{ padding: 20 }}>
                    <h2 style={{ fontSize: 17, margin: '0 0 14px' }}>User Wallets &amp; Thread Balances</h2>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13.5 }}>
                        <thead>
                          <tr style={{ textAlign: 'left', borderBottom: '1.5px solid var(--n300)', color: 'var(--n500)', fontSize: 12 }}>
                            <th style={{ padding: '10px 8px' }}>User</th>
                            <th style={{ padding: '10px 8px' }}>Plan Tier</th>
                            <th style={{ padding: '10px 8px' }}>Available</th>
                            <th style={{ padding: '10px 8px' }}>Held</th>
                            <th style={{ padding: '10px 8px', textAlign: 'right' }}>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {users.map((u) => {
                            const w = walletsByUser[u.id];
                            return (
                              <tr key={u.id} style={{ borderBottom: '1px solid rgba(26, 20, 18, 0.06)' }}>
                                <td style={{ padding: '12px 8px' }}>
                                  <div style={{ fontWeight: 600 }}>{u.full_name || '—'}</div>
                                  <div className="t-mono" style={{ fontSize: 12, color: 'var(--n500)' }}>{u.email}</div>
                                </td>
                                <td style={{ padding: '12px 8px', textTransform: 'capitalize' }}>
                                  <span className="t-dash-tag t-dash-tag--paper">{w?.plan_tier || 'free'}</span>
                                </td>
                                <td className="t-mono" style={{ padding: '12px 8px', fontWeight: 600 }}>
                                  {w?.available_credits ?? 0} th
                                </td>
                                <td className="t-mono" style={{ padding: '12px 8px', color: 'var(--n500)' }}>
                                  {w?.held_credits ?? 0} th
                                </td>
                                <td style={{ padding: '12px 8px', textAlign: 'right' }}>
                                  <button type="button" className="t-atelier-btn-tonal" onClick={() => openManageDrawer(u)}>
                                    Adjust Plan / Threads
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </>
              )}

              {/* FEATURE FLAGS PAGE */}
              {activeSection === 'flags' && (
                <>
                  <section className="t-dash-panel" style={{ padding: 20 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                      <div>
                        <span className="t-eyebrow">Landing Page Switch</span>
                        <h2 style={{ fontSize: 18, margin: '4px 0 4px' }}>Early Access Waitlist is Active</h2>
                        <p style={{ fontSize: 13, color: 'var(--n500)', margin: 0 }}>
                          The original landing page (`LandingPage.tsx`) is kept intact. To roll back, rebuild with <code>VITE_LANDING_MODE=full</code>.
                        </p>
                      </div>
                      <span className="t-dash-tag t-dash-tag--green">Waitlist Live</span>
                    </div>
                  </section>

                  <section className="t-dash-panel" style={{ padding: 20 }}>
                    <h2 style={{ fontSize: 17, margin: '0 0 14px' }}>Platform Feature Flags</h2>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {Object.keys(flags).length === 0 ? (
                        <p style={{ fontSize: 13.5, color: 'var(--n500)', margin: 0 }}>No feature flags returned.</p>
                      ) : (
                        Object.keys(flags).map((key) => {
                          const d = flagDrafts[key] || {
                            enabled: Boolean(flags[key]?.enabled),
                            rollout_percent: Number(flags[key]?.rollout_percent ?? 100),
                            description: flags[key]?.description || '',
                          };
                          return (
                            <div
                              key={key}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                flexWrap: 'wrap',
                                gap: 12,
                                padding: '12px 14px',
                                borderRadius: 10,
                                background: 'var(--paper)',
                              }}
                            >
                              <div style={{ minWidth: 220, flex: 1 }}>
                                <div className="t-mono" style={{ fontSize: 13, fontWeight: 600 }}>{key}</div>
                                <div style={{ fontSize: 12, color: 'var(--n500)', marginTop: 2 }}>{d.description || '—'}</div>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                                  <input
                                    type="checkbox"
                                    checked={d.enabled}
                                    onChange={(e) =>
                                      setFlagDrafts((prev) => ({
                                        ...prev,
                                        [key]: { ...d, enabled: e.target.checked },
                                      }))
                                    }
                                  />
                                  <span>{d.enabled ? 'Enabled' : 'Disabled'}</span>
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  className="t-atelier-inline-input"
                                  style={{ width: 76 }}
                                  value={d.rollout_percent}
                                  onChange={(e) =>
                                    setFlagDrafts((prev) => ({
                                      ...prev,
                                      [key]: { ...d, rollout_percent: Number(e.target.value) || 0 },
                                    }))
                                  }
                                />
                                <button
                                  type="button"
                                  className="t-atelier-btn-primary"
                                  disabled={savingFlagKey === key}
                                  onClick={() => void handleSaveFlag(key)}
                                >
                                  {savingFlagKey === key ? 'Saving...' : 'Save'}
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </section>
                </>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* Approve Registration Modal */}
      {approveTarget && (
        <div
          className="t-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => {
            setApproveTarget(null);
            setApproveResult(null);
          }}
        >
          <div className="t-atelier-modal" style={{ width: 490, padding: 24 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
              <div>
                <span className="t-eyebrow">Approve Registration</span>
                <h3 style={{ fontSize: 21, margin: '4px 0 0' }}>
                  {approveResult ? 'Account Approved & Ready' : approveTarget.email}
                </h3>
              </div>
              <button
                type="button"
                className="t-atelier-icon-btn"
                aria-label="Close"
                onClick={() => {
                  setApproveTarget(null);
                  setApproveResult(null);
                }}
              >
                <TailoredIcon name="close" size={14} />
              </button>
            </div>

            {!approveResult ? (
              <form onSubmit={handleConfirmApprove} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ fontSize: 12.5, color: 'var(--n700)', background: 'var(--paper)', borderRadius: 10, padding: '10px 12px' }}>
                  {COUNTRY_LABELS[approveTarget.country] || approveTarget.country}
                  {approveTarget.status ? ` · ${STATUS_LABELS[approveTarget.status] || approveTarget.status}` : ''}
                  {approveTarget.university ? ` · ${approveTarget.university}` : ''}
                  {` · src: ${approveTarget.source || 'direct'}`}
                </div>

                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Full Name (optional)</label>
                  <input className="t-atelier-inline-input" value={approveName} onChange={(e) => setApproveName(e.target.value)} />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 120px', gap: 10 }}>
                  <div>
                    <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Initial Plan</label>
                    <select className="t-atelier-inline-input" value={approvePlan} onChange={(e) => setApprovePlan(e.target.value as PlanTier)}>
                      {PLAN_TIER_OPTIONS.map((p) => (
                        <option key={p.id} value={p.id}>{p.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Threads</label>
                    <input className="t-atelier-inline-input" type="number" min={0} value={approveCredits} onChange={(e) => setApproveCredits(Math.max(0, Number(e.target.value) || 0))} />
                  </div>
                </div>

                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>
                    Custom Password (leave blank to auto-generate)
                  </label>
                  <input className="t-atelier-inline-input" type="text" placeholder="Auto-generated secure password" value={approvePassword} onChange={(e) => setApprovePassword(e.target.value)} />
                </div>

                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Admin Note (optional)</label>
                  <input className="t-atelier-inline-input" value={approveNote} onChange={(e) => setApproveNote(e.target.value)} />
                </div>

                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <input type="checkbox" checked={approveSendEmail} onChange={(e) => setApproveSendEmail(e.target.checked)} />
                  <span>Send welcome email if SMTP is configured</span>
                </label>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
                  <button type="button" className="t-atelier-btn-tonal" onClick={() => setApproveTarget(null)}>Cancel</button>
                  <button type="submit" className="t-atelier-btn-primary" disabled={approveBusy}>
                    {approveBusy ? 'Approving...' : 'Approve & Create Account'}
                  </button>
                </div>
              </form>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ background: 'var(--paper)', borderRadius: 10, padding: 14, fontSize: 13.5, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div><strong>Login URL:</strong> <span className="t-mono">https://tailored-job.com/login</span></div>
                  <div><strong>Email:</strong> <span className="t-mono">{approveResult.user.email}</span></div>
                  {approveResult.temporary_password ? (
                    <div><strong>Temp Password:</strong> <span className="t-mono">{approveResult.temporary_password}</span></div>
                  ) : (
                    <div style={{ color: 'var(--n500)' }}>Existing user account was activated &amp; verified.</div>
                  )}
                  <div style={{ fontSize: 12, color: 'var(--n500)' }}>
                    {approveResult.email_sent
                      ? 'Welcome email dispatched via SMTP.'
                      : 'SMTP is not configured on the server — copy and send the invite message below.'}
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="button" className="t-atelier-btn-tonal" onClick={handleCopyInvite}>
                    <TailoredIcon name="copy" size={13} />
                    <span>Copy Invite Message</span>
                  </button>
                  <button
                    type="button"
                    className="t-atelier-btn-primary"
                    onClick={() => {
                      setApproveTarget(null);
                      setApproveResult(null);
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Reject Registration Modal */}
      {rejectTarget && (
        <div className="t-backdrop" role="dialog" aria-modal="true" onClick={() => setRejectTarget(null)}>
          <form className="t-atelier-modal" style={{ width: 440, padding: 24 }} onSubmit={handleConfirmReject} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
              <div>
                <span className="t-eyebrow">Reject Registration</span>
                <h3 style={{ fontSize: 20, margin: '4px 0 0' }}>{rejectTarget.email}</h3>
              </div>
              <button type="button" className="t-atelier-icon-btn" aria-label="Close" onClick={() => setRejectTarget(null)}>
                <TailoredIcon name="close" size={14} />
              </button>
            </div>
            <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 5 }}>Reason / Note (optional)</label>
            <textarea
              className="t-atelier-inline-input"
              rows={3}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="Optional internal note..."
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="t-atelier-btn-tonal" onClick={() => setRejectTarget(null)}>Cancel</button>
              <button type="submit" className="t-atelier-btn-primary" disabled={rejectBusy}>
                {rejectBusy ? 'Rejecting...' : 'Reject Request'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add User Modal */}
      {addOpen && (
        <div
          className="t-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAddOpen(false);
          }}
        >
          <form className="t-atelier-modal" style={{ width: 470, padding: 24 }} onSubmit={handleCreateUser}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
              <div>
                <span className="t-eyebrow">Accounts</span>
                <h3 style={{ fontSize: 21, margin: '4px 0 0' }}>Add New User</h3>
              </div>
              <button type="button" className="t-atelier-icon-btn" aria-label="Close" onClick={() => setAddOpen(false)}>
                <TailoredIcon name="close" size={14} />
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, margin: '10px 0 18px' }}>
              <div>
                <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Full Name</label>
                <input className="t-atelier-inline-input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Full name" />
              </div>
              <div>
                <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Email Address</label>
                <input className="t-atelier-inline-input" type="email" required value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="user@example.com" />
              </div>
              <div>
                <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Temporary Password (6+ chars)</label>
                <input className="t-atelier-inline-input" type="password" required minLength={6} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Role</label>
                  <select className="t-atelier-inline-input" value={newRole} onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')}>
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Initial Plan</label>
                  <select className="t-atelier-inline-input" value={newPlan} onChange={(e) => setNewPlan(e.target.value as PlanTier)}>
                    {PLAN_TIER_OPTIONS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'center' }}>
                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Initial Threads</label>
                  <input className="t-atelier-inline-input" type="number" min={0} value={newCredits} onChange={(e) => setNewCredits(Number(e.target.value) || 0)} />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 18, fontSize: 13 }}>
                  <input type="checkbox" checked={newVerified} onChange={(e) => setNewVerified(e.target.checked)} />
                  <span>Mark email verified</span>
                </label>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="t-atelier-btn-tonal" onClick={() => setAddOpen(false)}>Cancel</button>
              <button type="submit" className="t-atelier-btn-primary" disabled={creating}>
                {creating ? 'Creating...' : 'Create User'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manage User Drawer */}
      {selectedUser && (
        <div className="t-drawer-backdrop" onClick={() => setSelectedUserId(null)}>
          <aside
            className="t-drawer t-drawer--right"
            style={{ width: 480, padding: 24, overflowY: 'auto', gap: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 14, borderBottom: '1.5px solid var(--n300)' }}>
              <div>
                <span className="t-eyebrow">Manage Account</span>
                <h2 style={{ fontSize: 21, margin: '4px 0 2px' }}>{selectedUser.full_name || 'User'}</h2>
                <div className="t-mono" style={{ fontSize: 12, color: 'var(--n500)' }}>{selectedUser.email}</div>
              </div>
              <button type="button" className="t-atelier-icon-btn" aria-label="Close" onClick={() => setSelectedUserId(null)}>
                <TailoredIcon name="close" size={14} />
              </button>
            </div>

            <section>
              <h3 style={{ fontSize: 14, marginBottom: 10 }}>Role &amp; Account Status</h3>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  disabled={savingAction}
                  onClick={() => void handleUpdateUserField({ role: selectedUser.role === 'admin' ? 'user' : 'admin' })}
                >
                  {selectedUser.role === 'admin' ? 'Demote to User' : 'Promote to Admin'}
                </button>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  disabled={savingAction}
                  onClick={() => void handleUpdateUserField({ status: selectedUser.status === 'locked' ? 'active' : 'locked' })}
                >
                  {selectedUser.status === 'locked' ? 'Activate Account' : 'Suspend / Lock Account'}
                </button>
              </div>
            </section>

            <section style={{ paddingTop: 14, borderTop: '1px solid var(--n300)' }}>
              <h3 style={{ fontSize: 14, marginBottom: 10 }}>Plan &amp; Threads</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Plan Tier</label>
                  <select className="t-atelier-inline-input" value={editPlanTier} onChange={(e) => setEditPlanTier(e.target.value as PlanTier)}>
                    {PLAN_TIER_OPTIONS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="t-atelier-popover-label" style={{ display: 'block', marginBottom: 4 }}>Available Threads</label>
                  <input className="t-atelier-inline-input" type="number" min={0} value={editCredits} onChange={(e) => setEditCredits(Math.max(0, Number(e.target.value) || 0))} />
                </div>
              </div>
              <input
                className="t-atelier-inline-input"
                style={{ marginBottom: 10 }}
                placeholder="Audit note (optional, e.g. Upgraded to Hunter)"
                value={planReason}
                onChange={(e) => setPlanReason(e.target.value)}
              />
              <button type="button" className="t-atelier-btn-primary" disabled={savingAction} onClick={() => void handleSavePlan()}>
                Save Plan &amp; Threads
              </button>
            </section>

            <section style={{ paddingTop: 14, borderTop: '1px solid var(--n300)' }}>
              <h3 style={{ fontSize: 14, marginBottom: 6 }}>Service Access Restrictions</h3>
              <p style={{ fontSize: 12.5, color: 'var(--n500)', margin: '0 0 12px' }}>
                Toggle off any service to block this user from accessing its APIs and UI.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {services.map((svc) => {
                  const blocked = selectedUser.blocked_services.includes(svc.key);
                  return (
                    <div
                      key={svc.key}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: blocked ? 'rgba(143, 29, 44, 0.06)' : 'var(--paper)',
                        border: '1px solid rgba(26, 20, 18, 0.08)',
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13.5 }}>{svc.label}</div>
                        <div style={{ fontSize: 12, color: 'var(--n500)' }}>{svc.description}</div>
                      </div>
                      <button
                        type="button"
                        disabled={savingAction}
                        className={blocked ? 't-atelier-btn-primary' : 't-atelier-btn-tonal'}
                        onClick={() => void handleToggleServiceBlock(svc.key)}
                      >
                        {blocked ? 'Unblock' : 'Block'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            <section style={{ paddingTop: 14, borderTop: '1px solid rgba(143, 29, 44, 0.25)' }}>
              <h3 style={{ fontSize: 14, color: 'var(--alarm)', marginBottom: 6 }}>Remove User</h3>
              <p style={{ fontSize: 12.5, color: 'var(--n500)', margin: '0 0 10px' }}>
                Permanently deletes this account and cascades data erasure across all services. Type <strong>{selectedUser.email}</strong> to confirm.
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="t-atelier-inline-input"
                  placeholder={selectedUser.email}
                  value={deleteConfirmEmail}
                  onChange={(e) => setDeleteConfirmEmail(e.target.value)}
                />
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  style={{ color: 'var(--alarm)', whiteSpace: 'nowrap' }}
                  disabled={savingAction}
                  onClick={() => void handleDeleteUser()}
                >
                  Delete User
                </button>
              </div>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
};
