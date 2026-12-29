import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { AtelierFrenchCurveBackdrop, EmptyState } from '../brand/BrandElements';
import { TailoredIcon } from '../brand/TailoredIcons';
import {
  AdminAPI,
  PLAN_TIER_OPTIONS,
  type AdminServiceMeta,
  type AdminUserItem,
  type AdminWalletSummary,
  type PlanTier,
} from '../services/adminApi';

const DEFAULT_SERVICES_CATALOG: AdminServiceMeta[] = [
  { key: 'job_radar', label: 'Job Radar', description: 'Search jobs, shortlist, and URL ingest.', prefixes: ['/api/v1/jobs', '/api/v1/interest'] },
  { key: 'cv_studio', label: 'CV Studio', description: 'Tailor CVs, compile LaTeX, export PDFs.', prefixes: ['/api/v1/cv-fit'] },
  { key: 'cover_letters', label: 'Cover Letters', description: 'Generate cover letters and outreach.', prefixes: ['/api/v1/cover-letters', '/api/v1/email'] },
  { key: 'pipeline', label: 'Application Pipeline', description: 'Track applications and follow-ups.', prefixes: ['/api/v1/pipeline'] },
  { key: 'ai_coach', label: 'Tailored AI Coach', description: 'Workspace AI copilot.', prefixes: ['/api/v1/agent'] },
  { key: 'master_profile', label: 'Master Profile', description: 'Edit profile, personas, and LaTeX.', prefixes: ['/api/v1/profiles'] },
  { key: 'billing', label: 'Plans & Billing', description: 'Wallet balance and credit packs.', prefixes: ['/api/v1/credits'] },
];

export const AdminDashboardPage: React.FC = () => {
  const { userRole, userEmail, navigateTo, pushToast } = useWorkspace();

  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [walletsByUser, setWalletsByUser] = useState<Record<string, AdminWalletSummary>>({});
  const [services, setServices] = useState<AdminServiceMeta[]>(DEFAULT_SERVICES_CATALOG);
  const [loading, setLoading] = useState(false);

  // Filters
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

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    try {
      const [usersRes, walletsRes, svcRes] = await Promise.all([
        AdminAPI.listUsers({ limit: 200 }),
        AdminAPI.listWallets().catch(() => ({ wallets: [] as AdminWalletSummary[], summary_by_plan: {} })),
        AdminAPI.listServices().catch(() => ({ services: DEFAULT_SERVICES_CATALOG })),
      ]);
      setUsers(usersRes.users);
      const map: Record<string, AdminWalletSummary> = {};
      for (const w of walletsRes.wallets) {
        map[w.user_id] = w;
      }
      setWalletsByUser(map);
      if (svcRes.services.length > 0) setServices(svcRes.services);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load admin data.';
      pushToast(msg, { variant: 'error' });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (userRole === 'admin') {
      void loadAdminData();
    }
  }, [userRole, loadAdminData]);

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

  if (userRole !== 'admin') {
    return (
      <div className="t-studio-shell t-cv-studio-v2" style={{ padding: 48 }}>
        <EmptyState
          icon="lock"
          headline="Administrator access required"
          subtext="Only accounts with the administrator role can access the Tailored Admin Console."
          ctaLabel="Return to Dashboard"
          onCta={() => navigateTo('/dashboard')}
        />
      </div>
    );
  }

  const totalActive = users.filter((u) => u.status === 'active').length;
  const totalLocked = users.filter((u) => u.status === 'locked').length;
  const totalRestricted = users.filter((u) => u.blocked_services.length > 0).length;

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
      pushToast(`Updated plan (${updated.plan_tier}) & credits (${updated.available_credits}) for ${selectedUser.email}.`, {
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

  return (
    <div className="t-dash-shell">
      {/* Admin Top Command Bar */}
      <header className="t-dash-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <h1 style={{ fontSize: 20, margin: 0, color: 'var(--paper)' }}>Admin Console</h1>
          <span className="t-dash-tag t-dash-tag--green">
            <span className="t-signal-up" aria-hidden="true" />
            <span>{userEmail || 'Administrator'}</span>
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="t-atelier-topbar-ghost"
            disabled={loading}
            onClick={() => void loadAdminData()}
          >
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            className="t-atelier-btn-primary"
            onClick={() => setAddOpen(true)}
          >
            <TailoredIcon name="plus" size={13} color="var(--paper)" />
            <span>Add User</span>
          </button>
        </div>
      </header>

      <div className="t-dash-stage">
        <AtelierFrenchCurveBackdrop />

        <div style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* KPI Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
            {[
              { label: 'Total Users', value: users.length },
              { label: 'Active Accounts', value: totalActive },
              { label: 'Locked / Suspended', value: totalLocked },
              { label: 'With Service Blocks', value: totalRestricted },
            ].map((kpi) => (
              <div key={kpi.label} className="t-dash-panel" style={{ padding: '14px 18px' }}>
                <div style={{ fontSize: 12, color: 'var(--n500)', fontWeight: 600 }}>{kpi.label}</div>
                <div className="t-mono" style={{ fontSize: 26, fontWeight: 700, color: 'var(--ink)', marginTop: 4 }}>
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* Users Directory Panel */}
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
        </div>
      </div>

      {/* Add User Modal */}
      {addOpen && (
        <div
          className="t-atelier-gate-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAddOpen(false);
          }}
        >
          <form className="t-atelier-gate-modal" style={{ maxWidth: 460 }} onSubmit={handleCreateUser}>
            <h3 style={{ marginTop: 0 }}>Add New User</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, margin: '14px 0 18px' }}>
              <div>
                <label className="t-label">Full Name</label>
                <input className="t-input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Full name" />
              </div>
              <div>
                <label className="t-label">Email Address</label>
                <input className="t-input" type="email" required value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="user@example.com" />
              </div>
              <div>
                <label className="t-label">Temporary Password (6+ chars)</label>
                <input className="t-input" type="password" required minLength={6} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label className="t-label">Role</label>
                  <select className="t-input" value={newRole} onChange={(e) => setNewRole(e.target.value as 'user' | 'admin')}>
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div>
                  <label className="t-label">Initial Plan</label>
                  <select className="t-input" value={newPlan} onChange={(e) => setNewPlan(e.target.value as PlanTier)}>
                    {PLAN_TIER_OPTIONS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'center' }}>
                <div>
                  <label className="t-label">Initial Threads</label>
                  <input className="t-input" type="number" min={0} value={newCredits} onChange={(e) => setNewCredits(Number(e.target.value) || 0)} />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 18, fontSize: 13 }}>
                  <input type="checkbox" checked={newVerified} onChange={(e) => setNewVerified(e.target.checked)} />
                  <span>Mark email verified</span>
                </label>
              </div>
            </div>
            <div className="t-atelier-gate-actions">
              <button type="submit" className="t-atelier-btn-primary" disabled={creating}>
                {creating ? 'Creating...' : 'Create User'}
              </button>
              <button type="button" className="t-atelier-btn-tonal" onClick={() => setAddOpen(false)}>
                Cancel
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
              <button type="button" className="t-btn t-btn--ghost t-btn--sm" onClick={() => setSelectedUserId(null)}>
                <TailoredIcon name="close" size={16} />
              </button>
            </div>

            {/* Role & Status */}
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

            {/* Plan & Credits */}
            <section style={{ paddingTop: 14, borderTop: '1px solid var(--n300)' }}>
              <h3 style={{ fontSize: 14, marginBottom: 10 }}>Plan &amp; Threads</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 10 }}>
                <div>
                  <label className="t-label">Plan Tier</label>
                  <select className="t-input" value={editPlanTier} onChange={(e) => setEditPlanTier(e.target.value as PlanTier)}>
                    {PLAN_TIER_OPTIONS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="t-label">Available Threads</label>
                  <input className="t-input" type="number" min={0} value={editCredits} onChange={(e) => setEditCredits(Math.max(0, Number(e.target.value) || 0))} />
                </div>
              </div>
              <input
                className="t-input"
                style={{ marginBottom: 10 }}
                placeholder="Audit note (optional, e.g. Upgraded to Hunter)"
                value={planReason}
                onChange={(e) => setPlanReason(e.target.value)}
              />
              <button type="button" className="t-atelier-btn-primary" disabled={savingAction} onClick={() => void handleSavePlan()}>
                Save Plan &amp; Threads
              </button>
            </section>

            {/* Service Access Controls */}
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

            {/* Danger Zone: Remove User */}
            <section style={{ paddingTop: 14, borderTop: '1px solid rgba(143, 29, 44, 0.25)' }}>
              <h3 style={{ fontSize: 14, color: 'var(--alarm)', marginBottom: 6 }}>Remove User</h3>
              <p style={{ fontSize: 12.5, color: 'var(--n500)', margin: '0 0 10px' }}>
                Permanently deletes this account and cascades data erasure across all services. Type <strong>{selectedUser.email}</strong> to confirm.
              </p>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="t-input"
                  placeholder={selectedUser.email}
                  value={deleteConfirmEmail}
                  onChange={(e) => setDeleteConfirmEmail(e.target.value)}
                />
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  style={{ color: 'var(--alarm)', borderColor: 'var(--alarm)', whiteSpace: 'nowrap' }}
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
