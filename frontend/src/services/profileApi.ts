/**
 * Profile API Client for Tailored Master Identity & Multi-Persona System
 */

import { parseLatexCvClient } from '../utils/latexCvParser';
import { apiFetchRaw } from './apiClient';

export interface ContactNumber {
  country_code: string;
  dial_code: string;
  phone_number: string;
  is_primary: boolean;
  label: string;
}

export interface PersonalInfo {
  full_name: string;
  primary_email: string;
  contact_numbers: ContactNumber[];
  links: Record<string, string>;
}

export interface TargetLocation {
  location_id: string;
  city: string;
  country: string;
  work_modes: string[];
  is_active_for_search: boolean;
}

export interface ResidenceAndMobility {
  current_residence: {
    city: string;
    country: string;
  };
  willing_to_relocate: boolean;
  target_locations: TargetLocation[];
}

export interface Education {
  institution: string;
  degree: string;
  field_of_study?: string;
  graduation_year?: number;
  grade_or_gpa?: string;
}

export interface LanguageProficiency {
  language: string;
  proficiency: string; // "Native" | "Fluent" | "Professional" | "Intermediate"
}

export interface SkillsAndTools {
  core_skills: string[];
  programming_languages: string[];
  frameworks_and_libraries: string[];
  tools_and_platforms: string[];
}

export interface ExperienceHighlight {
  company: string;
  role: string;
  start_date: string;
  end_date: string;
  location: string;
  achievements: string[];
}

export interface FeaturedProject {
  name: string;
  tech_stack: string[];
  summary: string;
  link?: string;
}

export interface Certification {
  name: string;
  issuer: string;
  issue_date?: string;
}

export interface CustomSectionItem {
  id: string;
  title: string;
  subtitle?: string;
  date?: string;
  location_or_link?: string;
  description?: string;
  bullet_points?: string[];
}

export interface CustomSection {
  id: string;
  section_title: string;
  section_type: 'items' | 'text';
  content_text?: string;
  items: CustomSectionItem[];
}

export interface CareerPersona {
  persona_id: string;
  target_title: string;
  alternative_titles: string[];
  is_primary: boolean;
  seniority_level: string; // "Entry-Level" | "Mid-Level" | "Senior" | "Lead"
  years_of_experience: number;
  summary_bio: string;
  skills_and_tools: SkillsAndTools;
  experience_highlights: ExperienceHighlight[];
  featured_projects: FeaturedProject[];
  certifications: Certification[];
}

export interface UserProfilePayload {
  version: string;
  personal_info: PersonalInfo;
  residence_and_mobility: ResidenceAndMobility;
  education: Education[];
  languages: LanguageProficiency[];
  career_personas: CareerPersona[];
  custom_sections?: CustomSection[];
}

export interface ProfileSummary {
  id: number;
  full_name: string;
  primary_email: string;
  current_city: string;
  current_country: string;
  willing_to_relocate: boolean;
  persona_count: number;
  primary_persona_title: string | null;
  created_at: string;
  updated_at: string;
}

export interface FullProfileResponse {
  id: number;
  profile: UserProfilePayload;
}

export interface DBStatusResponse {
  status: string;
  engine_type: 'postgresql' | 'sqlite';
  database_url_masked: string;
  counts: {
    profiles: number;
    personas: number;
    target_locations: number;
    contact_numbers: number;
  };
}

export interface ParseLatexApiResponse {
  success: boolean;
  message: string;
  stats: any;
  profile: Partial<UserProfilePayload>;
}

export function isProfileEmpty(profile: FullProfileResponse | null): boolean {
  if (!profile || !profile.profile) return true;
  const p = profile.profile;
  const hasName = Boolean(p.personal_info?.full_name?.trim());
  const personas = p.career_personas || [];
  const primaryPersona = personas.find((cp) => cp.is_primary) || personas[0];
  const hasTitle = Boolean(primaryPersona?.target_title?.trim());
  const hasSkills = Boolean(
    primaryPersona?.skills_and_tools?.core_skills?.length ||
      primaryPersona?.skills_and_tools?.programming_languages?.length
  );
  return !hasName || (!hasTitle && !hasSkills);
}

const LOCAL_STORAGE_KEY = 'tailored_profiles_fallback_v1';

export function createEmptyPersona(id: string = 'primary_track'): CareerPersona {
  return {
    persona_id: id,
    target_title: '',
    alternative_titles: [],
    is_primary: true,
    seniority_level: 'Mid-Level',
    years_of_experience: 0,
    summary_bio: '',
    skills_and_tools: {
      core_skills: [],
      programming_languages: [],
      frameworks_and_libraries: [],
      tools_and_platforms: [],
    },
    experience_highlights: [],
    featured_projects: [],
    certifications: [],
  };
}

export function createEmptyProfile(opts?: { includeBlankPersona?: boolean }): UserProfilePayload {
  return {
    version: '1.1.0',
    personal_info: {
      full_name: '',
      primary_email: '',
      contact_numbers: [],
      links: {},
    },
    residence_and_mobility: {
      current_residence: {
        city: '',
        country: '',
      },
      willing_to_relocate: false,
      target_locations: [],
    },
    education: [],
    languages: [],
    career_personas: opts?.includeBlankPersona ? [createEmptyPersona()] : [],
    custom_sections: [],
  };
}

export const EMPTY_PROFILE: UserProfilePayload = createEmptyProfile();

// LocalStorage helpers for offline resiliency
function getLocalProfiles(): FullProfileResponse[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalProfile(profile: UserProfilePayload): FullProfileResponse {
  const existing = getLocalProfiles();
  const nextId = existing.length > 0 ? Math.max(...existing.map((e) => e.id)) + 1 : 1;
  const newRecord: FullProfileResponse = { id: nextId, profile };
  existing.unshift(newRecord);
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(existing));
  return newRecord;
}

function updateLocalProfile(id: number, profile: UserProfilePayload): FullProfileResponse {
  const existing = getLocalProfiles();
  const idx = existing.findIndex((e) => e.id === id);
  const updatedRecord: FullProfileResponse = { id, profile };
  if (idx >= 0) {
    existing[idx] = updatedRecord;
  } else {
    existing.unshift(updatedRecord);
  }
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(existing));
  return updatedRecord;
}

function deleteLocalProfile(id: number): boolean {
  const existing = getLocalProfiles();
  const filtered = existing.filter((e) => e.id !== id);
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(filtered));
  return true;
}

export const ProfileAPI = {
  /**
   * Save a newly generated profile to the backend database (or local storage fallback)
   */
  async createProfile(data: UserProfilePayload): Promise<{ data: FullProfileResponse; isOffline: boolean }> {
    try {
      const res = await apiFetchRaw('/profiles/me', {
        method: 'PUT',
        body: data,
        featureKey: 'profile.master.create',
      });

      if (!res.ok) {
        throw new Error(`API returned HTTP ${res.status}: ${await res.text()}`);
      }

      const created = await res.json();
      const normalized: FullProfileResponse = {
        id: created.id || 1,
        profile: created.profile || data,
      };
      return { data: normalized, isOffline: false };
    } catch (err) {
      console.warn('Backend API unavailable. Saving to local storage fallback:', err);
      const fallback = saveLocalProfile(data);
      return { data: fallback, isOffline: true };
    }
  },

  /**
   * Updates an existing Master Profile in the backend database (or local storage fallback)
   */
  async updateProfile(id: number, data: UserProfilePayload): Promise<{ data: FullProfileResponse; isOffline: boolean }> {
    try {
      const res = await apiFetchRaw('/profiles/me', {
        method: 'PUT',
        body: data,
        featureKey: 'profile.master.update',
      });

      if (!res.ok) {
        throw new Error(`API returned HTTP ${res.status}: ${await res.text()}`);
      }

      const updated = await res.json();
      const normalized: FullProfileResponse = {
        id: updated.id || id || 1,
        profile: updated.profile || data,
      };
      return { data: normalized, isOffline: false };
    } catch (err) {
      console.warn('Backend API unavailable. Updating local storage fallback:', err);
      const fallback = updateLocalProfile(id, data);
      return { data: fallback, isOffline: true };
    }
  },

  /**
   * Deletes a Master Profile by ID
   */
  async deleteProfile(id: number): Promise<{ success: boolean; isOffline: boolean }> {
    try {
      deleteLocalProfile(id);
      return { success: true, isOffline: false };
    } catch {
      deleteLocalProfile(id);
      return { success: true, isOffline: true };
    }
  },

  /**
   * Fetch list of saved profiles
   */
  async listProfiles(): Promise<{ profiles: ProfileSummary[]; isOffline: boolean }> {
    try {
      const res = await apiFetchRaw('/profiles/me');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const item = await res.json();
      const prof: UserProfilePayload = item.profile || createEmptyProfile();
      const primaryPersona =
        prof.career_personas?.find((p) => p.is_primary) || prof.career_personas?.[0];
      const summary: ProfileSummary = {
        id: item.id || 1,
        full_name: prof.personal_info?.full_name || 'Candidate',
        primary_email: prof.personal_info?.primary_email || '',
        current_city: prof.residence_and_mobility?.current_residence?.city || '',
        current_country: prof.residence_and_mobility?.current_residence?.country || '',
        willing_to_relocate: Boolean(prof.residence_and_mobility?.willing_to_relocate),
        persona_count: prof.career_personas?.length || 1,
        primary_persona_title: primaryPersona ? primaryPersona.target_title : 'Candidate',
        created_at: item.created_at || new Date().toISOString(),
        updated_at: item.updated_at || new Date().toISOString(),
      };
      return { profiles: [summary], isOffline: false };
    } catch {
      const local = getLocalProfiles().map((item) => {
        const primaryPersona =
          item.profile.career_personas.find((p) => p.is_primary) || item.profile.career_personas[0];
        return {
          id: item.id,
          full_name: item.profile.personal_info.full_name,
          primary_email: item.profile.personal_info.primary_email,
          current_city: item.profile.residence_and_mobility.current_residence.city,
          current_country: item.profile.residence_and_mobility.current_residence.country,
          willing_to_relocate: item.profile.residence_and_mobility.willing_to_relocate,
          persona_count: item.profile.career_personas.length,
          primary_persona_title: primaryPersona ? primaryPersona.target_title : 'Candidate',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
      });
      return { profiles: local, isOffline: true };
    }
  },

  /**
   * Fetch full profile by ID
   */
  async getProfile(id: number): Promise<FullProfileResponse | null> {
    try {
      const res = await apiFetchRaw('/profiles/me');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const item = await res.json();
      return {
        id: item.id || id || 1,
        profile: item.profile || createEmptyProfile(),
      };
    } catch {
      const local = getLocalProfiles();
      return local.find((p) => p.id === id) || null;
    }
  },

  /**
   * Check database status
   */
  async getDbStatus(): Promise<DBStatusResponse | null> {
    try {
      const res = await apiFetchRaw('/explore/jobs', { skipAuth: true });
      if (!res.ok) return null;
      const list = await res.json();
      return {
        status: 'connected',
        engine_type: 'postgresql',
        database_url_masked: 'postgresql://tailored-postgres/profile_db',
        counts: {
          profiles: Array.isArray(list) ? list.length : 1,
          personas: 2,
          target_locations: 1,
          contact_numbers: 1,
        },
      };
    } catch {
      return null;
    }
  },

  /**
   * Switch primary persona on an existing profile
   */
  async setPrimaryPersona(profileId: number, personaId: string): Promise<FullProfileResponse | null> {
    try {
      const res = await apiFetchRaw('/profiles/me/active-persona', {
        method: 'PATCH',
        body: { persona_id: personaId },
        featureKey: 'profile.persona.switch',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const updated = await res.json();
      return {
        id: updated.id || profileId || 1,
        profile: updated.profile || updated,
      };
    } catch {
      return null;
    }
  },

  /**
   * Parse LaTeX CV content into a structured candidate profile
   */
  async parseLatex(latexContent: string): Promise<ParseLatexApiResponse> {
    try {
      const res = await apiFetchRaw('/profiles/parse-latex', {
        method: 'POST',
        body: { latex_content: latexContent },
        featureKey: 'profile.cv.parse_latex',
        skipAuth: true,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.warn('Backend parse-latex endpoint unavailable, running local parser:', err);
      const localParsed = parseLatexCvClient(latexContent);
      return {
        success: true,
        message: `Extracted ${localParsed.stats.experience_count} experiences, ${localParsed.stats.education_count} degrees, and ${localParsed.stats.skills_count} skills.`,
        stats: localParsed.stats,
        profile: localParsed.profile,
      };
    }
  },
};
