/**
 * Jobs API Client for Tailored Job Radar & Automated Ingestion
 */

import { ApiError, apiFetchRaw, getAccessToken } from './apiClient';

export interface JobItem {
  id: number;
  server_id?: string;
  source_id: string;
  title: string;
  company_name: string;
  location: string;
  url: string;
  raw_description: string;
  fit_score: number;
  is_high_match: boolean;
  source_type: string;
  parsed_skills: string[];
  responsibilities: string[];
  location_type: string;
  created_at: string;
  recruiter_email?: string | null;
}

const JOB_ID_MAP_KEY = 'tailored_job_uuid_map_v1';

function hashToSafeInt(val: string): number {
  let h = 2166136261;
  for (let i = 0; i < val.length; i += 1) {
    h ^= val.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 1) % 90000000 + 10000;
}

function loadIdMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(JOB_ID_MAP_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveIdMapping(numId: number, serverId: string): void {
  try {
    const m = loadIdMap();
    m[String(numId)] = serverId;
    localStorage.setItem(JOB_ID_MAP_KEY, JSON.stringify(m));
  } catch {
    // ignore storage quota
  }
}

export function resolveServerJobId(jobId: number | string, explicitServerId?: string): string {
  if (explicitServerId) return explicitServerId;
  const s = String(jobId);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s)) return s;
  const map = loadIdMap();
  return map[s] || s;
}

export function normalizeServerJob(raw: any): JobItem {
  const rawId = raw?.id ?? raw?.source_id ?? Date.now();
  const isDigits = typeof rawId === 'number' || /^\d+$/.test(String(rawId));
  const numericId = isDigits ? Number(rawId) : hashToSafeInt(String(rawId));
  const serverId = typeof rawId === 'string' && !/^\d+$/.test(rawId) ? rawId : raw?.server_id;
  if (serverId) {
    saveIdMapping(numericId, serverId);
  }
  return {
    id: numericId,
    server_id: serverId || (isDigits ? undefined : String(rawId)),
    source_id: String(raw?.source_id || rawId),
    title: String(raw?.title || 'Engineering Role'),
    company_name: String(raw?.company_name || 'Company'),
    location: String(raw?.location || 'MENA / Remote'),
    url: String(raw?.url || ''),
    raw_description: String(raw?.raw_description || ''),
    fit_score: Number(raw?.fit_score ?? 80),
    is_high_match: Boolean(raw?.is_high_match ?? (Number(raw?.fit_score ?? 80) >= 80)),
    source_type: String(raw?.source_type || 'web'),
    parsed_skills: Array.isArray(raw?.parsed_skills) ? raw.parsed_skills : [],
    responsibilities: Array.isArray(raw?.responsibilities) ? raw.responsibilities : [],
    location_type: String(raw?.location_type || raw?.work_mode || 'Hybrid'),
    created_at: String(raw?.created_at || new Date().toISOString()),
    recruiter_email: raw?.recruiter_email ?? null,
  };
}

export function extractEmail(text: string): string | null {
  if (!text) return null;
  const match = text.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/);
  if (match) {
    const email = match[0];
    if (!/\.(png|jpg|jpeg|gif|svg|webp)$/i.test(email)) {
      return email;
    }
  }
  return null;
}

export interface AutoSearchParams {
  profile_id?: number;
  persona_id?: string;
  query?: string;
  location?: string;
  min_score?: number;
  enable_live_apify?: boolean;
  source?: string;
}

export interface IngestUrlParams {
  url: string;
  profile_id?: number;
  persona_id?: string;
}

export interface ExtractDescriptionParams {
  description: string;
  company_name?: string;
  title?: string;
  url?: string;
  profile_id?: number;
  persona_id?: string;
}

export interface JobFilters {
  query?: string;
  location?: string;
  min_score?: number;
  source?: string;
  limit?: number;
  skip?: number;
}

export interface RadarSearchQuotaInfo {
  limit: number | null;
  used: number;
  remaining: number | null;
  unlimited: boolean;
}

export const JobsAPI = {
  /**
   * Automatically derives queries from user profile and runs scraping + fit scoring
   */
  async triggerAutoSearch(
    params: AutoSearchParams
  ): Promise<{ jobs: JobItem[]; isOffline: boolean; quota?: RadarSearchQuotaInfo }> {
    try {
      const hasToken = Boolean(getAccessToken());
      const res = await apiFetchRaw(hasToken ? '/jobs/auto-search' : '/explore/search', {
        method: 'POST',
        body: params,
        featureKey: 'jobs.radar.search',
        skipAuth: !hasToken,
      });

      if (res.status === 429) {
        let payload: Record<string, unknown> = {};
        try {
          payload = await res.json();
        } catch {
          // ignore
        }
        throw new ApiError(
          429,
          (typeof payload.detail === 'string' && payload.detail) ||
            'Daily search limit reached (5/5) for accounts without a Master Profile.',
          {
            error_code: 'RADAR_DAILY_LIMIT_REACHED',
            ...payload,
          }
        );
      }

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rawJobs = Array.isArray(data) ? data : Array.isArray(data?.jobs) ? data.jobs : [];
      const jobs = rawJobs.map(normalizeServerJob);
      return {
        jobs,
        isOffline: false,
        quota: data && !Array.isArray(data) && data.quota ? (data.quota as RadarSearchQuotaInfo) : undefined,
      };
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        throw err;
      }
      console.warn('Backend auto-search unreachable:', err);
      return { jobs: [], isOffline: true };
    }
  },

  /**
   * Ingests and scores a job posting directly from a provided URL (LinkedIn, Wuzzuf, etc.)
   */
  async ingestJobFromUrl(params: IngestUrlParams): Promise<{ job: JobItem; isOffline: boolean }> {
    try {
      const res = await apiFetchRaw('/jobs/ingest-url', {
        method: 'POST',
        body: params,
        featureKey: 'jobs.ingest.url',
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return { job: normalizeServerJob(data), isOffline: false };
    } catch (err) {
      console.warn('Backend URL ingestion unavailable, resolving via local heuristics:', err);

      const clean = params.url.toLowerCase();
      // Synthesize clean fallback job item
      const isLinkedinPost =
        clean.includes('/posts/') ||
        clean.includes('/feed/update/') ||
        clean.includes('activity-') ||
        clean.includes('activity:');
      const isLinkedin = clean.includes('linkedin.com') || clean.includes('lnkd.in');
      const isWuzzuf = clean.includes('wuzzuf.net');
      const domain = clean.replace(/https?:\/\//, '').split('/')[0].replace('www.', '');
      const pathParts = clean.split('/').filter(Boolean);
      const slug = pathParts[pathParts.length - 1] || 'opportunity';
      const titleWords = slug
        .replace(/[-_]+/g, ' ')
        .replace(/activity\s*\d+/gi, '')
        .replace(/\d+/g, '')
        .trim();
      const baseTitle =
        titleWords.length > 3
          ? titleWords
              .split(' ')
              .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
              .join(' ')
          : isLinkedinPost
          ? 'Recruiter Hiring Opportunity'
          : 'Ingested Career Opportunity';

      const title = isLinkedinPost && !baseTitle.toLowerCase().includes('recruiter post')
        ? `${baseTitle} (Recruiter Post)`
        : baseTitle;

      const fallbackJob: JobItem = {
        id: Math.floor(Math.random() * 90000) + 10000,
        source_id: isLinkedinPost ? `linkedin_post_${Date.now()}` : `url_ingested_${Date.now()}`,
        title,
        company_name: isLinkedinPost
          ? 'LinkedIn Recruiter'
          : isLinkedin
          ? 'LinkedIn Job Role'
          : isWuzzuf
          ? 'Wuzzuf Employer'
          : domain.split('.')[0].toUpperCase(),
        location: isWuzzuf ? 'Cairo, Egypt' : 'Global / Remote',
        url: params.url,
        raw_description: `Position: ${title}. Ingested directly from URL: ${params.url}. Tailored has extracted key requirements for candidate alignment.`,
        fit_score: 88.5,
        is_high_match: true,
        source_type: isLinkedinPost ? 'linkedin_posts' : isLinkedin ? 'linkedin' : isWuzzuf ? 'wuzzuf' : 'web',
        parsed_skills: ['Python', 'SQL', 'FastAPI', 'Docker', 'PostgreSQL'],
        responsibilities: [
          `Execute high-stakes engineering requirements as a ${title}.`,
          'Collaborate cross-functionally to achieve architectural and product goals.',
        ],
        location_type: 'Hybrid',
        created_at: new Date().toISOString(),
      };
      return { job: fallbackJob, isOffline: true };
    }
  },

  /**
   * Auto-extracts structured job requirements and recruiter contact from a pasted raw description.
   */
  async extractJobFromDescription(params: ExtractDescriptionParams): Promise<{ job: JobItem; isOffline: boolean }> {
    try {
      const res = await apiFetchRaw('/jobs/extract-description', {
        method: 'POST',
        body: params,
        featureKey: 'jobs.ingest.description',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      return { job: normalizeServerJob(raw), isOffline: false };
    } catch {
      // Offline fallback heuristic
      const email = extractEmail(params.description);
      const titleMatch = params.description.match(
        /(?:hiring(?:\s+for)?|looking\s+for\s+(?:a|an)?|position\s*:|role\s*:|title\s*:)\s*([A-Za-z0-9\s/&+\-_()]{3,60})/i
      );
      const inferredTitle = params.title || (titleMatch ? titleMatch[1].trim() : 'Senior Technical Engineer');
      const companyMatch = params.description.match(
        /(?:at|@|company\s*:?)\s*([A-Z][A-Za-z0-9&.\-_]{2,30})/
      );
      const inferredCompany =
        params.company_name ||
        (companyMatch
          ? companyMatch[1].trim()
          : email
          ? email.split('@')[1].split('.')[0].toUpperCase()
          : 'Target Organization');

      const fallbackJob: JobItem = {
        id: Date.now(),
        source_id: `offline_recruiter_${Date.now()}`,
        title: inferredTitle,
        company_name: inferredCompany,
        location: 'Remote / Hybrid',
        url: params.url || '',
        raw_description: params.description,
        fit_score: 88.0,
        is_high_match: true,
        source_type: 'recruiter_post',
        parsed_skills: ['Python', 'SQL', 'FastAPI', 'Docker'],
        responsibilities: ['Architect scalable systems', 'Collaborate with cross-functional teams'],
        location_type: 'Hybrid',
        created_at: new Date().toISOString(),
        recruiter_email: email,
      };
      return { job: fallbackJob, isOffline: true };
    }
  },

  /**
   * Fetches saved jobs with query, location, and min_score filters
   */
  async listJobs(filters: JobFilters = {}): Promise<{ jobs: JobItem[]; isOffline: boolean }> {
    try {
      const queryParams = new URLSearchParams();
      if (filters.query) queryParams.set('query', filters.query);
      if (filters.location) queryParams.set('location', filters.location);
      if (filters.min_score) queryParams.set('min_score', filters.min_score.toString());
      if (filters.source) queryParams.set('source', filters.source);
      if (filters.limit) queryParams.set('limit', filters.limit.toString());
      if (filters.skip) queryParams.set('skip', filters.skip.toString());

      const qs = queryParams.toString();
      const hasToken = Boolean(getAccessToken());
      const endpoint = hasToken ? `/jobs${qs ? `?${qs}` : ''}` : '/explore/jobs';
      const res = await apiFetchRaw(endpoint, { skipAuth: !hasToken });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const jobs = Array.isArray(data) ? data.map(normalizeServerJob) : [];
      return { jobs, isOffline: false };
    } catch {
      return { jobs: [], isOffline: true };
    }
  },

  /**
   * Retrieves single job detail
   */
  async getJobDetail(id: number): Promise<JobItem | null> {
    try {
      const serverId = resolveServerJobId(id);
      const res = await apiFetchRaw(`/jobs/${serverId}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = await res.json();
      return normalizeServerJob(raw);
    } catch {
      return null;
    }
  },

  async listInterest(): Promise<JobItem[]> {
    if (!getAccessToken()) return [];
    try {
      const res = await apiFetchRaw('/interest');
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data) ? data.map(normalizeServerJob) : [];
    } catch {
      return [];
    }
  },

  async saveInterestRemote(jobId: number, serverId?: string): Promise<void> {
    if (!getAccessToken()) return;
    const target = resolveServerJobId(jobId, serverId);
    await apiFetchRaw(`/interest/${target}`, { method: 'POST', featureKey: 'jobs.interest.save' }).catch(() => {});
  },

  async removeInterestRemote(jobId: number, serverId?: string): Promise<void> {
    if (!getAccessToken()) return;
    const target = resolveServerJobId(jobId, serverId);
    await apiFetchRaw(`/interest/${target}`, { method: 'DELETE', featureKey: 'jobs.interest.remove' }).catch(() => {});
  },

  async hideJobRemote(jobId: number, serverId?: string): Promise<void> {
    if (!getAccessToken()) return;
    const target = resolveServerJobId(jobId, serverId);
    await apiFetchRaw(`/jobs/${target}/hide`, { method: 'POST', featureKey: 'jobs.radar.hide' }).catch(() => {});
  },

  async unhideJobRemote(jobId: number, serverId?: string): Promise<void> {
    if (!getAccessToken()) return;
    const target = resolveServerJobId(jobId, serverId);
    await apiFetchRaw(`/jobs/${target}/hide`, { method: 'DELETE', featureKey: 'jobs.radar.unhide' }).catch(() => {});
  },
};
