/**
 * Cover Letter API Service
 * Handles generation and persistence of targeted cover letters
 */

import { apiFetchRaw } from './apiClient';

export interface CoverLetterItem {
  doc_id: string;
  job_id?: number | null;
  subject_line: string;
  body_markdown: string;
  company_name?: string | null;
  job_title?: string | null;
  recipient_email?: string | null;
  source_label?: string | null;
  created_at: string;
}

export interface GenerateCoverLetterParams {
  base_cv_text: string;
  job_id?: number;
  job_title?: string;
  company_name?: string;
  job_description_text?: string;
  company_website_url?: string;
  tone?: string;
}

export type EmailProvider = 'google_oauth' | 'gmail' | 'outlook' | 'yahoo' | 'icloud' | 'custom';

export interface SentEmailLogItem {
  id: string | number;
  from_email: string;
  to_email: string;
  cc_email?: string | null;
  subject: string;
  attachment_name?: string | null;
  provider_message_id?: string;
  status: string;
  error_message?: string | null;
  sent_at?: string | null;
}

export interface EmailConnectionStatus {
  connected: boolean;
  verified: boolean;
  email_address?: string | null;
  display_name?: string;
  provider?: EmailProvider | string | null;
  smtp_host?: string | null;
  smtp_port?: number | null;
  use_tls?: boolean;
  last_verified_at?: string | null;
  last_error?: string | null;
  google_oauth_configured?: boolean;
  recent_sent: SentEmailLogItem[];
}

export interface ConnectEmailParams {
  email_address: string;
  password: string;
  provider: EmailProvider;
  display_name?: string;
  smtp_host?: string;
  smtp_port?: number;
  use_tls?: boolean;
  smtp_username?: string;
}

export interface SendCoverLetterEmailParams {
  to_email: string;
  subject: string;
  body_text: string;
  cc_self?: boolean;
  cv_doc_id?: string;
  cover_letter_doc_id?: string;
  attachment_filename?: string;
  attachment_base64?: string;
}

export interface SendCoverLetterEmailResult {
  ok: boolean;
  message_id: string;
  from_email: string;
  to_email: string;
  cc_email?: string | null;
  attachment_name?: string | null;
  sent_at: string;
}

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === 'string') return data.detail;
    if (typeof data?.message === 'string') return data.message;
  } catch {
    // ignore JSON parse error
  }
  return `Request failed (HTTP ${res.status})`;
}

export const CoverLetterAPI = {
  async generateCoverLetter(params: GenerateCoverLetterParams): Promise<{ coverLetter: CoverLetterItem; isOffline: boolean }> {
    try {
      const res = await apiFetchRaw('/cover-letter', {
        method: 'POST',
        body: params,
        featureKey: 'studio.cover_letter.generate',
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return { coverLetter: data, isOffline: false };
    } catch (err) {
      console.warn('Backend cover letter generation unavailable, using local synthesizer:', err);
      const doc_id = `cl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      const role = params.job_title || 'Target Role';
      const company = params.company_name || 'Hiring Team';

      const subject_line = `Application for ${role} - ${company}`;
      const body_markdown = `Subject: ${subject_line}

Dear ${company} Hiring Team,

I am writing to express my enthusiastic interest in the ${role} position at ${company}. With a strong background in software engineering and data systems, I have built a career delivering measurable technical outcomes and scalable solutions.

Having reviewed the requirements for this role, I am particularly drawn to your team's technical vision. In my previous work, I have consistently applied core engineering principles—optimizing architectures, improving data throughput, and collaborating closely with cross-functional stakeholders to solve mission-critical problems.

Key highlights of my qualification for this role:
• Proven track record architecting and deploying resilient production systems.
• Deep hands-on proficiency aligned with ${role} core competencies.
• A commitment to verifiable code quality, high-impact collaboration, and iterative delivery.

I would welcome the opportunity to discuss how my technical expertise and problem-solving mindset can contribute directly to ${company}'s milestones. Please find my tailored CV attached for your review.

Thank you for your time and consideration.

Sincerely,
Candidate`;

      const fallbackItem: CoverLetterItem = {
        doc_id,
        job_id: params.job_id || null,
        subject_line,
        body_markdown,
        company_name: company,
        job_title: role,
        created_at: new Date().toISOString(),
      };

      return { coverLetter: fallbackItem, isOffline: true };
    }
  },

  async listCoverLetters(): Promise<{ coverLetters: CoverLetterItem[]; isOffline: boolean }> {
    try {
      const res = await apiFetchRaw('/cover-letter');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return { coverLetters: data, isOffline: false };
    } catch {
      return { coverLetters: [], isOffline: true };
    }
  },

  async getEmailConnection(): Promise<EmailConnectionStatus> {
    const res = await apiFetchRaw('/cover-letter/email/connection');
    if (!res.ok) throw new Error(await parseErrorDetail(res));
    return res.json();
  },

  async connectEmail(params: ConnectEmailParams): Promise<EmailConnectionStatus> {
    const res = await apiFetchRaw('/cover-letter/email/connect', {
      method: 'POST',
      body: params,
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res));
    return res.json();
  },

  async verifyEmailConnection(): Promise<EmailConnectionStatus> {
    const res = await apiFetchRaw('/cover-letter/email/verify', {
      method: 'POST',
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res));
    return res.json();
  },

  async sendTestEmail(): Promise<{ ok: boolean; message_id: string; from_email: string; to_email: string; sent_at: string }> {
    const res = await apiFetchRaw('/cover-letter/email/test', {
      method: 'POST',
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res));
    return res.json();
  },

  async disconnectEmail(): Promise<{ ok: boolean }> {
    const res = await apiFetchRaw('/cover-letter/email/connection', {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res));
    return res.json();
  },

  async startGoogleOAuth(returnOrigin: string): Promise<{ auth_url: string; redirect_uri: string }> {
    const res = await apiFetchRaw(
      `/cover-letter/email/oauth/google/start?return_origin=${encodeURIComponent(returnOrigin)}`
    );
    if (!res.ok) throw new Error(await parseErrorDetail(res));
    return res.json();
  },

  async sendCoverLetterEmail(params: SendCoverLetterEmailParams): Promise<SendCoverLetterEmailResult> {
    const res = await apiFetchRaw('/cover-letter/email/send', {
      method: 'POST',
      body: params,
      featureKey: 'studio.cl.send',
    });
    if (!res.ok) throw new Error(await parseErrorDetail(res));
    return res.json();
  },
};

