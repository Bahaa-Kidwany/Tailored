import { apiFetch } from './apiClient';

export type PlanTier = 'free' | 'starter' | 'hunter' | 'sprint' | 'enterprise';

export const PLAN_TIER_OPTIONS: { id: PlanTier; label: string }[] = [
  { id: 'free', label: 'Free Starter' },
  { id: 'starter', label: 'Starter' },
  { id: 'hunter', label: 'Hunter' },
  { id: 'sprint', label: 'Sprint' },
  { id: 'enterprise', label: 'Enterprise' },
];

export interface AdminServiceMeta {
  key: string;
  label: string;
  description: string;
  prefixes: string[];
}

export interface AdminUserItem {
  id: string;
  email: string;
  full_name: string;
  role: 'user' | 'admin';
  status: 'active' | 'locked' | string;
  email_verified: boolean;
  blocked_services: string[];
  created_at: string;
  updated_at: string;
}

export interface AdminWalletSummary {
  user_id: string;
  plan_tier: PlanTier;
  available_credits: number;
  held_credits: number;
  updated_at: string;
}

export interface AdminCreateUserPayload {
  email: string;
  full_name: string;
  password: string;
  role: 'user' | 'admin';
  email_verified: boolean;
  blocked_services?: string[];
}

export interface AdminUpdateUserPayload {
  full_name?: string;
  role?: 'user' | 'admin';
  status?: 'active' | 'locked';
  email_verified?: boolean;
}

export interface AdminUpdatePlanPayload {
  plan_tier?: PlanTier;
  credit_delta?: number;
  set_credits?: number;
  reason?: string;
}

export type WaitlistReviewStatus = 'pending' | 'approved' | 'rejected';

export interface AdminWaitlistItem {
  id: string;
  email: string;
  country: string;
  status: string;
  university: string;
  source: string;
  ip_prefix: string;
  review_status: WaitlistReviewStatus;
  review_note: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  approved_user_id: string | null;
  account_exists: boolean;
  created_at: string;
  updated_at: string;
}

export interface AdminWaitlistResponse {
  total: number;
  pending_count: number;
  approved_count: number;
  rejected_count: number;
  signups: AdminWaitlistItem[];
}

export interface AdminApproveWaitlistResponse {
  ok: boolean;
  signup: AdminWaitlistItem;
  user: AdminUserItem;
  temporary_password: string | null;
  email_sent: boolean;
}

export interface AdminFeatureFlagItem {
  enabled: boolean;
  rollout_percent: number;
  description?: string;
}

export const AdminAPI = {
  async listServices(): Promise<{ services: AdminServiceMeta[] }> {
    return apiFetch('/admin/services');
  },

  async listUsers(params: {
    q?: string;
    role?: string;
    status?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<{ total: number; users: AdminUserItem[] }> {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.role && params.role !== 'all') qs.set('role', params.role);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const query = qs.toString();
    return apiFetch(`/admin/users${query ? `?${query}` : ''}`);
  },

  async createUser(payload: AdminCreateUserPayload): Promise<AdminUserItem> {
    return apiFetch('/admin/users', {
      method: 'POST',
      body: payload,
      featureKey: 'admin.users.create',
    });
  },

  async updateUser(userId: string, payload: AdminUpdateUserPayload): Promise<AdminUserItem> {
    return apiFetch(`/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: payload,
      featureKey: 'admin.users.update',
    });
  },

  async deleteUser(userId: string): Promise<{ deleted: boolean; user_id: string }> {
    return apiFetch(`/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      featureKey: 'admin.users.delete',
    });
  },

  async setBlockedServices(
    userId: string,
    blockedServices: string[]
  ): Promise<{ user_id: string; blocked_services: string[] }> {
    return apiFetch(`/admin/users/${encodeURIComponent(userId)}/blocked-services`, {
      method: 'PUT',
      body: { blocked_services: blockedServices },
      featureKey: 'admin.users.block_services',
    });
  },

  async listWallets(): Promise<{
    wallets: AdminWalletSummary[];
    summary_by_plan: Record<string, number>;
  }> {
    return apiFetch('/admin/billing/wallets');
  },

  async updateUserPlan(
    userId: string,
    payload: AdminUpdatePlanPayload
  ): Promise<AdminWalletSummary> {
    return apiFetch(`/admin/billing/users/${encodeURIComponent(userId)}/plan`, {
      method: 'PUT',
      body: payload,
      featureKey: 'admin.billing.update_plan',
    });
  },

  async listWaitlist(
    params: { review_status?: string; country?: string; q?: string } = {}
  ): Promise<AdminWaitlistResponse> {
    const qs = new URLSearchParams();
    if (params.review_status && params.review_status !== 'all') qs.set('review_status', params.review_status);
    if (params.country && params.country !== 'all') qs.set('country', params.country);
    if (params.q) qs.set('q', params.q);
    const query = qs.toString();
    return apiFetch(`/admin/waitlist${query ? `?${query}` : ''}`);
  },

  async approveWaitlist(
    signupId: string,
    payload: { full_name?: string; password?: string; note?: string; send_email?: boolean } = {}
  ): Promise<AdminApproveWaitlistResponse> {
    return apiFetch(`/admin/waitlist/${encodeURIComponent(signupId)}/approve`, {
      method: 'POST',
      body: payload,
    });
  },

  async rejectWaitlist(
    signupId: string,
    note = ''
  ): Promise<{ ok: boolean; signup: AdminWaitlistItem }> {
    return apiFetch(`/admin/waitlist/${encodeURIComponent(signupId)}/reject`, {
      method: 'POST',
      body: { note },
    });
  },

  async reopenWaitlist(signupId: string): Promise<{ ok: boolean; signup: AdminWaitlistItem }> {
    return apiFetch(`/admin/waitlist/${encodeURIComponent(signupId)}/reopen`, {
      method: 'POST',
    });
  },

  async deleteWaitlist(signupId: string): Promise<{ deleted: boolean; id: string }> {
    return apiFetch(`/admin/waitlist/${encodeURIComponent(signupId)}`, {
      method: 'DELETE',
    });
  },

  async listFlags(): Promise<Record<string, AdminFeatureFlagItem>> {
    return apiFetch('/flags');
  },

  async updateFlag(
    key: string,
    payload: { enabled: boolean; rollout_percent: number; description?: string }
  ): Promise<{ key: string; flag: AdminFeatureFlagItem }> {
    return apiFetch(`/admin/flags/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: payload,
    });
  },
};
