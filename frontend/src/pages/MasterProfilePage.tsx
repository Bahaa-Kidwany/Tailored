import React, { useState, useEffect } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { AtelierFrenchCurveBackdrop } from '../brand/BrandElements';
import { TailoredIcon } from '../brand/TailoredIcons';
import {
  ProfileAPI,
  createEmptyProfile,
  type CareerPersona,
  type UserProfilePayload,
} from '../services/profileApi';
import { AgentAPI, type BehavioralMemoryFact } from '../services/agentApi';
import { getAccessToken } from '../services/apiClient';
import {
  addLocalMemory,
  deleteLocalMemory,
  loadLocalMemories,
  mergeServerAndLocalMemories,
  updateLocalMemory,
} from '../utils/userMemoryStore';

type VaultSection =
  | 'personas'
  | 'experience'
  | 'projects'
  | 'identity'
  | 'mobility'
  | 'education'
  | 'certifications'
  | 'custom_sections'
  | 'memories';

interface TagListEditorProps {
  label: string;
  items: string[];
  placeholder: string;
  onChange: (next: string[]) => void;
}

const TagListEditor: React.FC<TagListEditorProps> = ({ label, items, placeholder, onChange }) => {
  const [draftTag, setDraftTag] = useState('');

  const commitDraft = () => {
    const incoming = draftTag
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (incoming.length === 0) return;
    const seen = new Set(items.map((x) => x.toLowerCase()));
    const next = [...items];
    for (const tag of incoming) {
      if (!seen.has(tag.toLowerCase())) {
        seen.add(tag.toLowerCase());
        next.push(tag);
      }
    }
    onChange(next);
    setDraftTag('');
  };

  return (
    <div>
      <label className="t-label" style={{ display: 'block', marginBottom: 6 }}>
        {label}
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: items.length > 0 ? 8 : 0 }}>
        {items.map((item, idx) => (
          <span
            key={`${item}-${idx}`}
            className="t-chip t-chip--notch"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <span>{item}</span>
            <button
              type="button"
              aria-label={`Remove ${item}`}
              onClick={() => onChange(items.filter((_, i) => i !== idx))}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'inherit',
                cursor: 'pointer',
                padding: 0,
                fontSize: 13,
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          className="t-input"
          value={draftTag}
          placeholder={placeholder}
          onChange={(e) => setDraftTag(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitDraft();
            }
          }}
        />
        <button type="button" className="t-atelier-btn-tonal" onClick={commitDraft}>
          + Add
        </button>
      </div>
    </div>
  );
};

export const MasterProfilePage: React.FC = () => {
  const {
    currentProfile,
    userFullName,
    userEmail,
    saveProfile,
    activePersonaId,
    setActivePersonaId,
    navigateTo,
    pushToast,
  } = useWorkspace();

  const [draft, setDraft] = useState<UserProfilePayload>(() => {
    if (currentProfile?.profile) {
      return JSON.parse(JSON.stringify(currentProfile.profile));
    }
    const empty = createEmptyProfile({ includeBlankPersona: true });
    empty.personal_info.full_name = userFullName || '';
    empty.personal_info.primary_email = userEmail || '';
    return empty;
  });
  const [section, setSection] = useState<VaultSection>('personas');
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [memories, setMemories] = useState<BehavioralMemoryFact[]>(() => loadLocalMemories());
  const [newMemText, setNewMemText] = useState('');
  const [newMemCategory, setNewMemCategory] = useState('user_fact');
  const [editingMemId, setEditingMemId] = useState<string | null>(null);
  const [editingMemText, setEditingMemText] = useState('');

  useEffect(() => {
    if (currentProfile?.profile) {
      if (!isDirty) {
        setDraft(JSON.parse(JSON.stringify(currentProfile.profile)));
      }
      return;
    }
    if (!isDirty && (userFullName || userEmail)) {
      setDraft((prev) => ({
        ...prev,
        personal_info: {
          ...prev.personal_info,
          full_name: prev.personal_info.full_name || userFullName || '',
          primary_email: prev.personal_info.primary_email || userEmail || '',
        },
      }));
    }
  }, [currentProfile?.profile, userFullName, userEmail, isDirty]);

  useEffect(() => {
    if (!getAccessToken()) {
      setMemories(loadLocalMemories());
      return;
    }
    void AgentAPI.getMemory()
      .then((res) => setMemories(mergeServerAndLocalMemories(res.memory_facts || [])))
      .catch(() => setMemories(loadLocalMemories()));
  }, [section]);
  const [previewDrawerOpen, setPreviewDrawerOpen] = useState(false);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [mergeSourceText, setMergeSourceText] = useState('');
  const [parsedMergeCandidate, setParsedMergeCandidate] = useState<Partial<UserProfilePayload> | null>(null);
  const [mergeFields, setMergeFields] = useState({
    personal_info: true,
    experience_highlights: true,
    featured_projects: false,
    skills_and_tools: false,
    education: false,
    languages: false,
    certifications: false,
  });

  useEffect(() => {
    if (!isDirty && currentProfile?.profile) {
      setDraft(JSON.parse(JSON.stringify(currentProfile.profile)));
    }
  }, [currentProfile, isDirty]);

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  const activeIdx = Math.max(
    0,
    draft.career_personas.findIndex((p) => p.persona_id === activePersonaId)
  );
  const activePersona = draft.career_personas[activeIdx] || draft.career_personas[0];

  const mutate = (updater: (prev: UserProfilePayload) => UserProfilePayload) => {
    setDraft((prev) => updater(prev));
    setIsDirty(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveProfile(draft);
      setIsDirty(false);
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    setDraft(
      currentProfile?.profile
        ? JSON.parse(JSON.stringify(currentProfile.profile))
        : createEmptyProfile({ includeBlankPersona: true })
    );
    setIsDirty(false);
    pushToast('Discarded unsaved changes.');
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirty) handleSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const duplicateActivePersona = () => {
    if (!activePersona) return;
    const cloneId = `p_${Date.now()}`;
    const clone: CareerPersona = {
      ...JSON.parse(JSON.stringify(activePersona)),
      persona_id: cloneId,
      target_title: `${activePersona.target_title} (Copy)`,
      is_primary: false,
    };
    mutate((p) => ({ ...p, career_personas: [...p.career_personas, clone] }));
    setActivePersonaId(cloneId);
    pushToast('Duplicated persona for specialization.');
  };

  const createBlankPersona = () => {
    const newId = `p_${Date.now()}`;
    const blank: CareerPersona = {
      persona_id: newId,
      target_title: 'New Target Role',
      alternative_titles: [],
      is_primary: draft.career_personas.length === 0,
      seniority_level: 'Mid-Level',
      years_of_experience: 3,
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
    mutate((p) => ({ ...p, career_personas: [...p.career_personas, blank] }));
    setActivePersonaId(newId);
    pushToast('Created new blank persona.');
  };

  const setActiveAsPrimary = () => {
    if (!activePersona || activePersona.is_primary) return;
    mutate((p) => ({
      ...p,
      career_personas: p.career_personas.map((cp) => ({
        ...cp,
        is_primary: cp.persona_id === activePersona.persona_id,
      })),
    }));
    pushToast(`Set "${activePersona.target_title}" as primary persona.`);
  };

  const deleteActivePersona = () => {
    if (!activePersona || draft.career_personas.length <= 1) return;
    const remaining = draft.career_personas.filter((cp) => cp.persona_id !== activePersona.persona_id);
    if (!remaining.some((cp) => cp.is_primary) && remaining[0]) {
      remaining[0] = { ...remaining[0], is_primary: true };
    }
    mutate((p) => ({ ...p, career_personas: remaining }));
    if (remaining[0]) setActivePersonaId(remaining[0].persona_id);
    pushToast('Deleted persona.');
  };

  const handleParseMerge = async () => {
    if (!mergeSourceText.trim()) return;
    try {
      const res = await ProfileAPI.parseLatex(mergeSourceText);
      setParsedMergeCandidate(res.profile);
    } catch {
      pushToast('Could not parse resume text. Check formatting and try again.', { variant: 'error' });
    }
  };

  const applySafeMerge = () => {
    if (!parsedMergeCandidate) return;
    const candPersona = parsedMergeCandidate.career_personas?.[0];
    mutate((prev) => ({
      ...prev,
      personal_info: mergeFields.personal_info
        ? { ...prev.personal_info, ...(parsedMergeCandidate.personal_info || {}) }
        : prev.personal_info,
      education:
        mergeFields.education && parsedMergeCandidate.education
          ? parsedMergeCandidate.education
          : prev.education,
      languages:
        mergeFields.languages && parsedMergeCandidate.languages
          ? parsedMergeCandidate.languages
          : prev.languages,
      career_personas: prev.career_personas.map((cp, i) => {
        if (i !== activeIdx || !candPersona) return cp;
        return {
          ...cp,
          experience_highlights: mergeFields.experience_highlights
            ? candPersona.experience_highlights || cp.experience_highlights
            : cp.experience_highlights,
          featured_projects: mergeFields.featured_projects
            ? candPersona.featured_projects || cp.featured_projects
            : cp.featured_projects,
          skills_and_tools: mergeFields.skills_and_tools
            ? candPersona.skills_and_tools || cp.skills_and_tools
            : cp.skills_and_tools,
          certifications: mergeFields.certifications
            ? candPersona.certifications || cp.certifications
            : cp.certifications,
        };
      }),
    }));
    setMergeModalOpen(false);
    setParsedMergeCandidate(null);
    pushToast('Merged selected resume fields without discarding existing edits.', { variant: 'success' });
  };

  const exps = activePersona?.experience_highlights || [];
  const projs = activePersona?.featured_projects || [];
  const certs = activePersona?.certifications || [];
  const primaryContact =
    draft.personal_info.contact_numbers.find((c) => c.is_primary) ||
    draft.personal_info.contact_numbers[0];
  const phoneText = primaryContact
    ? `${primaryContact.dial_code} ${primaryContact.phone_number}`
    : '+20 100 482 9102';

  const skillTotal =
    (activePersona?.skills_and_tools.core_skills.length || 0) +
    (activePersona?.skills_and_tools.programming_languages.length || 0) +
    (activePersona?.skills_and_tools.frameworks_and_libraries.length || 0) +
    (activePersona?.skills_and_tools.tools_and_platforms.length || 0);

  return (
    <div className="t-dash-shell">
      {/* Dark Atelier Command Bar */}
      <header className="t-dash-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', minWidth: 0 }}>
          <h1 style={{ fontSize: 21, lineHeight: 1.15, color: 'var(--paper)', margin: 0 }}>
            {draft.personal_info.full_name}
          </h1>
          <button
            type="button"
            className="t-dash-kpi-pill"
            onClick={() => setSection('personas')}
            title="Active Career Persona"
          >
            <span className="t-mono" style={{ fontSize: 11, color: 'var(--kraft)' }}>Master Profile</span>
            <span>·</span>
            <span>{activePersona?.target_title}</span>
          </button>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="t-atelier-topbar-ghost"
            onClick={() => setPreviewDrawerOpen(true)}
          >
            <TailoredIcon name="eye" size={14} color="currentColor" />
            Preview Base CV (0 threads)
          </button>
          <button
            type="button"
            className="t-atelier-topbar-ghost"
            onClick={() => setMergeModalOpen(true)}
          >
            <TailoredIcon name="upload" size={14} color="currentColor" />
            Re-Upload &amp; Safe Merge
          </button>
        </div>
      </header>

      {/* Dark Atelier Stage with French-Curve Backdrop */}
      <div className="t-dash-stage">
        <AtelierFrenchCurveBackdrop />

        <div className="t-vault-grid">
          <nav className="t-vault-nav" aria-label="Master Profile sections">
            <div>
              <div className="t-vault-nav-heading">Persona-Scoped</div>
              <div className="t-vault-nav-group">
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'personas' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('personas')}
                >
                  <span>Personas &amp; Stack</span>
                  <span className="t-vault-nav-count">{draft.career_personas.length}</span>
                </button>
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'experience' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('experience')}
                >
                  <span>Work Experience</span>
                  <span className="t-vault-nav-count">{exps.length}</span>
                </button>
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'projects' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('projects')}
                >
                  <span>Projects</span>
                  <span className="t-vault-nav-count">{projs.length}</span>
                </button>
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'certifications' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('certifications')}
                >
                  <span>Certifications</span>
                  <span className="t-vault-nav-count">{certs.length}</span>
                </button>
              </div>
            </div>

            <div className="t-vault-nav-divider">
              <div className="t-vault-nav-heading">Global Shared Truth</div>
              <div className="t-vault-nav-group">
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'identity' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('identity')}
                >
                  <span>Identity &amp; Phones</span>
                </button>
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'mobility' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('mobility')}
                >
                  <span>Mobility &amp; Locations</span>
                  <span className="t-vault-nav-count">{draft.residence_and_mobility.target_locations.length}</span>
                </button>
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'education' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('education')}
                >
                  <span>Education &amp; Languages</span>
                </button>
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'custom_sections' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('custom_sections')}
                >
                  <span>Custom Sections</span>
                  <span className="t-vault-nav-count">{draft.custom_sections?.length || 0}</span>
                </button>
                <button
                  type="button"
                  className={`t-vault-nav-item ${section === 'memories' ? 't-vault-nav-item--active' : ''}`}
                  onClick={() => setSection('memories')}
                >
                  <span>Saved AI Memories</span>
                  <span className="t-vault-nav-count">{memories.length}</span>
                </button>
              </div>
            </div>
          </nav>

        {/* Center Fluid Editor */}
        <div style={{ minWidth: 0 }}>
          {section === 'personas' && (
            <div className="t-vault-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <span className="t-eyebrow">Persona-Scoped Truth</span>
                  <h2 style={{ fontSize: 22, marginTop: 4 }}>Career Personas</h2>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="t-atelier-btn-tonal" onClick={createBlankPersona}>
                    + New Persona
                  </button>
                  <button type="button" className="t-atelier-btn-tonal" onClick={duplicateActivePersona}>
                    <TailoredIcon name="copy" size={13} />
                    Duplicate
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
                {draft.career_personas.map((p) => (
                  <button
                    key={p.persona_id}
                    type="button"
                    className={`t-chip ${p.persona_id === activePersona?.persona_id ? 't-chip--notch' : ''}`}
                    style={{
                      cursor: 'pointer',
                      padding: '7px 12px',
                      background: p.persona_id === activePersona?.persona_id ? 'var(--ink)' : 'var(--chalk)',
                      color: p.persona_id === activePersona?.persona_id ? 'var(--chalk)' : 'var(--ink)',
                    }}
                    onClick={() => setActivePersonaId(p.persona_id)}
                  >
                    {p.target_title}
                    {p.is_primary ? ' ★' : ''}
                  </button>
                ))}
              </div>

              {activePersona && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, paddingBottom: 10, borderBottom: '1px solid var(--n300)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      {activePersona.is_primary ? (
                        <span className="t-chip t-chip--strong">Primary Persona</span>
                      ) : (
                        <button type="button" className="t-atelier-btn-tonal" onClick={setActiveAsPrimary}>
                          Set as Primary
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className="t-atelier-btn-ghost"
                      disabled={draft.career_personas.length <= 1}
                      onClick={deleteActivePersona}
                    >
                      Delete Persona
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 160px 130px', gap: 10 }}>
                    <div>
                      <label className="t-label" style={{ display: 'block', marginBottom: 6 }}>Persona Headline Title</label>
                      <input
                        className="t-input"
                        value={activePersona.target_title}
                        onChange={(e) =>
                          mutate((prev) => ({
                            ...prev,
                            career_personas: prev.career_personas.map((cp) =>
                              cp.persona_id === activePersona.persona_id ? { ...cp, target_title: e.target.value } : cp
                            ),
                          }))
                        }
                      />
                    </div>
                    <div>
                      <label className="t-label" style={{ display: 'block', marginBottom: 6 }}>Seniority Level</label>
                      <select
                        className="t-select"
                        value={activePersona.seniority_level}
                        onChange={(e) =>
                          mutate((prev) => ({
                            ...prev,
                            career_personas: prev.career_personas.map((cp) =>
                              cp.persona_id === activePersona.persona_id ? { ...cp, seniority_level: e.target.value } : cp
                            ),
                          }))
                        }
                      >
                        <option value="Entry-Level">Entry-Level</option>
                        <option value="Mid-Level">Mid-Level</option>
                        <option value="Senior">Senior</option>
                        <option value="Lead">Lead</option>
                        <option value="Principal / Staff">Principal / Staff</option>
                      </select>
                    </div>
                    <div>
                      <label className="t-label" style={{ display: 'block', marginBottom: 6 }}>Years Exp.</label>
                      <input
                        type="number"
                        min={0}
                        max={50}
                        className="t-input"
                        value={activePersona.years_of_experience}
                        onChange={(e) =>
                          mutate((prev) => ({
                            ...prev,
                            career_personas: prev.career_personas.map((cp) =>
                              cp.persona_id === activePersona.persona_id
                                ? { ...cp, years_of_experience: Math.max(0, Number(e.target.value) || 0) }
                                : cp
                            ),
                          }))
                        }
                      />
                    </div>
                  </div>

                  <TagListEditor
                    label="Alternative Target Titles (used by Radar & Fit Engine)"
                    items={activePersona.alternative_titles || []}
                    placeholder="e.g. Staff ML Engineer, AI Tech Lead"
                    onChange={(next) =>
                      mutate((prev) => ({
                        ...prev,
                        career_personas: prev.career_personas.map((cp) =>
                          cp.persona_id === activePersona.persona_id ? { ...cp, alternative_titles: next } : cp
                        ),
                      }))
                    }
                  />

                  <div>
                    <label className="t-label" style={{ display: 'block', marginBottom: 6 }}>Persona Summary Bio</label>
                    <textarea
                      className="t-textarea"
                      rows={4}
                      value={activePersona.summary_bio}
                      onChange={(e) =>
                        mutate((prev) => ({
                          ...prev,
                          career_personas: prev.career_personas.map((cp) =>
                            cp.persona_id === activePersona.persona_id
                              ? { ...cp, summary_bio: e.target.value }
                              : cp
                          ),
                        }))
                      }
                    />
                  </div>

                  <TagListEditor
                    label="Core Skills"
                    items={activePersona.skills_and_tools.core_skills || []}
                    placeholder="Add core skill (comma-separated or Enter)"
                    onChange={(next) =>
                      mutate((prev) => ({
                        ...prev,
                        career_personas: prev.career_personas.map((cp) =>
                          cp.persona_id === activePersona.persona_id
                            ? { ...cp, skills_and_tools: { ...cp.skills_and_tools, core_skills: next } }
                            : cp
                        ),
                      }))
                    }
                  />

                  <TagListEditor
                    label="Programming Languages"
                    items={activePersona.skills_and_tools.programming_languages || []}
                    placeholder="e.g. Python, TypeScript, SQL"
                    onChange={(next) =>
                      mutate((prev) => ({
                        ...prev,
                        career_personas: prev.career_personas.map((cp) =>
                          cp.persona_id === activePersona.persona_id
                            ? { ...cp, skills_and_tools: { ...cp.skills_and_tools, programming_languages: next } }
                            : cp
                        ),
                      }))
                    }
                  />

                  <TagListEditor
                    label="Frameworks & Libraries"
                    items={activePersona.skills_and_tools.frameworks_and_libraries || []}
                    placeholder="e.g. PyTorch, FastAPI, React"
                    onChange={(next) =>
                      mutate((prev) => ({
                        ...prev,
                        career_personas: prev.career_personas.map((cp) =>
                          cp.persona_id === activePersona.persona_id
                            ? { ...cp, skills_and_tools: { ...cp.skills_and_tools, frameworks_and_libraries: next } }
                            : cp
                        ),
                      }))
                    }
                  />

                  <TagListEditor
                    label="Tools & Platforms"
                    items={activePersona.skills_and_tools.tools_and_platforms || []}
                    placeholder="e.g. Docker, PostgreSQL, AWS"
                    onChange={(next) =>
                      mutate((prev) => ({
                        ...prev,
                        career_personas: prev.career_personas.map((cp) =>
                          cp.persona_id === activePersona.persona_id
                            ? { ...cp, skills_and_tools: { ...cp.skills_and_tools, tools_and_platforms: next } }
                            : cp
                        ),
                      }))
                    }
                  />
                </div>
              )}
            </div>
          )}

          {section === 'identity' && (
            <div className="t-vault-panel">
              <span className="t-eyebrow">Global Shared Truth</span>
              <h2 style={{ fontSize: 22, marginTop: 4, marginBottom: 16 }}>Personal &amp; Regional Dual-SIM Phones</h2>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 18 }}>
                <div>
                  <label className="t-label" style={{ display: 'block', marginBottom: 5 }}>Full Name</label>
                  <input
                    className="t-input"
                    value={draft.personal_info.full_name}
                    onChange={(e) =>
                      mutate((p) => ({ ...p, personal_info: { ...p.personal_info, full_name: e.target.value } }))
                    }
                  />
                </div>
                <div>
                  <label className="t-label" style={{ display: 'block', marginBottom: 5 }}>Primary Email</label>
                  <input
                    className="t-input"
                    value={draft.personal_info.primary_email}
                    onChange={(e) =>
                      mutate((p) => ({ ...p, personal_info: { ...p.personal_info, primary_email: e.target.value } }))
                    }
                  />
                </div>
                <div>
                  <label className="t-label" style={{ display: 'block', marginBottom: 5 }}>LinkedIn</label>
                  <input
                    className="t-input"
                    value={draft.personal_info.links.linkedin || ''}
                    onChange={(e) =>
                      mutate((p) => ({
                        ...p,
                        personal_info: { ...p.personal_info, links: { ...p.personal_info.links, linkedin: e.target.value } },
                      }))
                    }
                  />
                </div>
                <div>
                  <label className="t-label" style={{ display: 'block', marginBottom: 5 }}>GitHub</label>
                  <input
                    className="t-input"
                    value={draft.personal_info.links.github || ''}
                    onChange={(e) =>
                      mutate((p) => ({
                        ...p,
                        personal_info: { ...p.personal_info, links: { ...p.personal_info.links, github: e.target.value } },
                      }))
                    }
                  />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="t-label" style={{ display: 'block', marginBottom: 5 }}>Portfolio / Website</label>
                  <input
                    className="t-input"
                    placeholder="https://..."
                    value={draft.personal_info.links.portfolio || ''}
                    onChange={(e) =>
                      mutate((p) => ({
                        ...p,
                        personal_info: { ...p.personal_info, links: { ...p.personal_info.links, portfolio: e.target.value } },
                      }))
                    }
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <div className="t-label">Regional Phone Numbers</div>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      personal_info: {
                        ...p.personal_info,
                        contact_numbers: [
                          ...p.personal_info.contact_numbers,
                          {
                            country_code: 'EG',
                            dial_code: '+20',
                            phone_number: '',
                            is_primary: p.personal_info.contact_numbers.length === 0,
                            label: 'Secondary',
                          },
                        ],
                      },
                    }))
                  }
                >
                  + Add Phone
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.personal_info.contact_numbers.map((cn, idx) => (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: '120px 80px 1fr auto auto', gap: 8, alignItems: 'center' }}>
                    <input
                      className="t-input"
                      value={cn.label}
                      placeholder="Label"
                      onChange={(e) =>
                        mutate((p) => {
                          const nums = [...p.personal_info.contact_numbers];
                          nums[idx] = { ...nums[idx], label: e.target.value };
                          return { ...p, personal_info: { ...p.personal_info, contact_numbers: nums } };
                        })
                      }
                    />
                    <input
                      className="t-input"
                      value={cn.dial_code}
                      placeholder="+20"
                      onChange={(e) =>
                        mutate((p) => {
                          const nums = [...p.personal_info.contact_numbers];
                          nums[idx] = { ...nums[idx], dial_code: e.target.value };
                          return { ...p, personal_info: { ...p.personal_info, contact_numbers: nums } };
                        })
                      }
                    />
                    <input
                      className="t-input"
                      value={cn.phone_number}
                      placeholder="100 000 0000"
                      onChange={(e) =>
                        mutate((p) => {
                          const nums = [...p.personal_info.contact_numbers];
                          nums[idx] = { ...nums[idx], phone_number: e.target.value };
                          return { ...p, personal_info: { ...p.personal_info, contact_numbers: nums } };
                        })
                      }
                    />
                    <button
                      type="button"
                      className={`t-chip ${cn.is_primary ? 't-chip--strong' : ''}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() =>
                        mutate((p) => ({
                          ...p,
                          personal_info: {
                            ...p.personal_info,
                            contact_numbers: p.personal_info.contact_numbers.map((n, j) => ({
                              ...n,
                              is_primary: j === idx,
                            })),
                          },
                        }))
                      }
                    >
                      {cn.is_primary ? 'Primary' : 'Set Primary'}
                    </button>
                    <button
                      type="button"
                      className="t-atelier-btn-ghost"
                      disabled={draft.personal_info.contact_numbers.length <= 1}
                      onClick={() =>
                        mutate((p) => {
                          const filtered = p.personal_info.contact_numbers.filter((_, j) => j !== idx);
                          if (filtered.length > 0 && !filtered.some((n) => n.is_primary)) {
                            filtered[0] = { ...filtered[0], is_primary: true };
                          }
                          return { ...p, personal_info: { ...p.personal_info, contact_numbers: filtered } };
                        })
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'mobility' && (
            <div className="t-vault-panel">
              <span className="t-eyebrow">Radar &amp; Fit Engine Location Truth</span>
              <h2 style={{ fontSize: 22, marginTop: 4, marginBottom: 16 }}>Residence &amp; Target Locations</h2>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 14 }}>
                <div>
                  <label className="t-label" style={{ display: 'block', marginBottom: 5 }}>Current City</label>
                  <input
                    className="t-input"
                    value={draft.residence_and_mobility.current_residence.city}
                    onChange={(e) =>
                      mutate((p) => ({
                        ...p,
                        residence_and_mobility: {
                          ...p.residence_and_mobility,
                          current_residence: { ...p.residence_and_mobility.current_residence, city: e.target.value },
                        },
                      }))
                    }
                  />
                </div>
                <div>
                  <label className="t-label" style={{ display: 'block', marginBottom: 5 }}>Current Country</label>
                  <input
                    className="t-input"
                    value={draft.residence_and_mobility.current_residence.country}
                    onChange={(e) =>
                      mutate((p) => ({
                        ...p,
                        residence_and_mobility: {
                          ...p.residence_and_mobility,
                          current_residence: { ...p.residence_and_mobility.current_residence, country: e.target.value },
                        },
                      }))
                    }
                  />
                </div>
              </div>

              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 20, fontSize: 13.5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={draft.residence_and_mobility.willing_to_relocate}
                  onChange={(e) =>
                    mutate((p) => ({
                      ...p,
                      residence_and_mobility: {
                        ...p.residence_and_mobility,
                        willing_to_relocate: e.target.checked,
                      },
                    }))
                  }
                />
                Willing to relocate for the right role
              </label>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div className="t-label">Target Search Locations ({draft.residence_and_mobility.target_locations.length})</div>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      residence_and_mobility: {
                        ...p.residence_and_mobility,
                        target_locations: [
                          ...p.residence_and_mobility.target_locations,
                          {
                            location_id: `loc_${Date.now()}`,
                            city: '',
                            country: '',
                            work_modes: ['Remote', 'Hybrid'],
                            is_active_for_search: true,
                          },
                        ],
                      },
                    }))
                  }
                >
                  + Add Target Location
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {draft.residence_and_mobility.target_locations.map((loc, idx) => (
                  <div key={loc.location_id || idx} className="t-vault-subcard">
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, marginBottom: 10, alignItems: 'center' }}>
                      <input
                        className="t-input"
                        placeholder="City (e.g. Dubai, Riyadh, Remote)"
                        value={loc.city}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            residence_and_mobility: {
                              ...p.residence_and_mobility,
                              target_locations: p.residence_and_mobility.target_locations.map((l, j) =>
                                j === idx ? { ...l, city: e.target.value } : l
                              ),
                            },
                          }))
                        }
                      />
                      <input
                        className="t-input"
                        placeholder="Country (e.g. UAE, Saudi Arabia)"
                        value={loc.country}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            residence_and_mobility: {
                              ...p.residence_and_mobility,
                              target_locations: p.residence_and_mobility.target_locations.map((l, j) =>
                                j === idx ? { ...l, country: e.target.value } : l
                              ),
                            },
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="t-atelier-btn-ghost"
                        onClick={() =>
                          mutate((p) => ({
                            ...p,
                            residence_and_mobility: {
                              ...p.residence_and_mobility,
                              target_locations: p.residence_and_mobility.target_locations.filter((_, j) => j !== idx),
                            },
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="t-label" style={{ fontSize: 10 }}>Work Modes:</span>
                        {(['Remote', 'Hybrid', 'On-site'] as const).map((mode) => {
                          const active = loc.work_modes.includes(mode);
                          return (
                            <button
                              key={mode}
                              type="button"
                              className={`t-chip ${active ? 't-chip--strong' : ''}`}
                              style={{ cursor: 'pointer' }}
                              onClick={() =>
                                mutate((p) => ({
                                  ...p,
                                  residence_and_mobility: {
                                    ...p.residence_and_mobility,
                                    target_locations: p.residence_and_mobility.target_locations.map((l, j) => {
                                      if (j !== idx) return l;
                                      const nextModes = active
                                        ? l.work_modes.filter((m) => m !== mode)
                                        : [...l.work_modes, mode];
                                      return { ...l, work_modes: nextModes };
                                    }),
                                  },
                                }))
                              }
                            >
                              {mode}
                            </button>
                          );
                        })}
                      </div>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={loc.is_active_for_search}
                          onChange={(e) =>
                            mutate((p) => ({
                              ...p,
                              residence_and_mobility: {
                                ...p.residence_and_mobility,
                                target_locations: p.residence_and_mobility.target_locations.map((l, j) =>
                                  j === idx ? { ...l, is_active_for_search: e.target.checked } : l
                                ),
                              },
                            }))
                          }
                        />
                        Active for Radar Search
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'experience' && (
            <div className="t-vault-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <div>
                  <span className="t-eyebrow">{activePersona?.target_title}</span>
                  <h2 style={{ fontSize: 22, marginTop: 4 }}>Work Experience Highlights</h2>
                </div>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      career_personas: p.career_personas.map((cp, i) =>
                        i === activeIdx
                          ? {
                              ...cp,
                              experience_highlights: [
                                ...cp.experience_highlights,
                                {
                                  company: '',
                                  role: '',
                                  start_date: 'Jan 2024',
                                  end_date: 'Present',
                                  location: 'Cairo, Egypt',
                                  achievements: ['Owned production architecture and measurable KPIs.'],
                                },
                              ],
                            }
                          : cp
                      ),
                    }))
                  }
                >
                  + Add Role
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {exps.map((exp, idx) => (
                  <div key={idx} className="t-vault-subcard">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 }}>
                      <span className="t-mono" style={{ fontSize: 11, color: 'var(--n500)' }}>Role #{idx + 1}</span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          className="t-atelier-btn-ghost"
                          disabled={idx === 0}
                          onClick={() =>
                            mutate((p) => ({
                              ...p,
                              career_personas: p.career_personas.map((cp, i) => {
                                if (i !== activeIdx) return cp;
                                const list = [...cp.experience_highlights];
                                [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
                                return { ...cp, experience_highlights: list };
                              }),
                            }))
                          }
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="t-atelier-btn-ghost"
                          disabled={idx === exps.length - 1}
                          onClick={() =>
                            mutate((p) => ({
                              ...p,
                              career_personas: p.career_personas.map((cp, i) => {
                                if (i !== activeIdx) return cp;
                                const list = [...cp.experience_highlights];
                                [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
                                return { ...cp, experience_highlights: list };
                              }),
                            }))
                          }
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="t-atelier-btn-ghost"
                          onClick={() =>
                            mutate((p) => ({
                              ...p,
                              career_personas: p.career_personas.map((cp, i) =>
                                i === activeIdx
                                  ? { ...cp, experience_highlights: cp.experience_highlights.filter((_, j) => j !== idx) }
                                  : cp
                              ),
                            }))
                          }
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 100px 100px', gap: 8, marginBottom: 8 }}>
                      <input
                        className="t-input"
                        value={exp.role}
                        placeholder="Role"
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? {
                                    ...cp,
                                    experience_highlights: cp.experience_highlights.map((x, j) =>
                                      j === idx ? { ...x, role: e.target.value } : x
                                    ),
                                  }
                                : cp
                            ),
                          }))
                        }
                      />
                      <input
                        className="t-input"
                        value={exp.company}
                        placeholder="Company"
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? {
                                    ...cp,
                                    experience_highlights: cp.experience_highlights.map((x, j) =>
                                      j === idx ? { ...x, company: e.target.value } : x
                                    ),
                                  }
                                : cp
                            ),
                          }))
                        }
                      />
                      <input
                        className="t-input"
                        value={exp.location}
                        placeholder="Location"
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? {
                                    ...cp,
                                    experience_highlights: cp.experience_highlights.map((x, j) =>
                                      j === idx ? { ...x, location: e.target.value } : x
                                    ),
                                  }
                                : cp
                            ),
                          }))
                        }
                      />
                      <input
                        className="t-input"
                        value={exp.start_date}
                        placeholder="Start"
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? {
                                    ...cp,
                                    experience_highlights: cp.experience_highlights.map((x, j) =>
                                      j === idx ? { ...x, start_date: e.target.value } : x
                                    ),
                                  }
                                : cp
                            ),
                          }))
                        }
                      />
                      <input
                        className="t-input"
                        value={exp.end_date}
                        placeholder="End"
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? {
                                    ...cp,
                                    experience_highlights: cp.experience_highlights.map((x, j) =>
                                      j === idx ? { ...x, end_date: e.target.value } : x
                                    ),
                                  }
                                : cp
                            ),
                          }))
                        }
                      />
                    </div>
                    <textarea
                      className="t-textarea"
                      rows={3}
                      value={exp.achievements.join('\n')}
                      onChange={(e) =>
                        mutate((p) => ({
                          ...p,
                          career_personas: p.career_personas.map((cp, i) =>
                            i === activeIdx
                              ? {
                                  ...cp,
                                  experience_highlights: cp.experience_highlights.map((x, j) =>
                                    j === idx ? { ...x, achievements: e.target.value.split('\n') } : x
                                  ),
                                }
                              : cp
                          ),
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'projects' && (
            <div className="t-vault-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <div>
                  <span className="t-eyebrow">{activePersona?.target_title}</span>
                  <h2 style={{ fontSize: 22, marginTop: 4 }}>Featured Projects</h2>
                </div>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      career_personas: p.career_personas.map((cp, i) =>
                        i === activeIdx
                          ? {
                              ...cp,
                              featured_projects: [
                                ...cp.featured_projects,
                                { name: '', tech_stack: [], summary: '', link: '' },
                              ],
                            }
                          : cp
                      ),
                    }))
                  }
                >
                  + Add Project
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {projs.map((pr, idx) => (
                  <div key={idx} className="t-vault-subcard" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'center' }}>
                      <input
                        className="t-input"
                        placeholder="Project Name"
                        value={pr.name}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? {
                                    ...cp,
                                    featured_projects: cp.featured_projects.map((x, j) =>
                                      j === idx ? { ...x, name: e.target.value } : x
                                    ),
                                  }
                                : cp
                            ),
                          }))
                        }
                        style={{ fontWeight: 600 }}
                      />
                      <input
                        className="t-input"
                        placeholder="Project Link (optional)"
                        value={pr.link || ''}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? {
                                    ...cp,
                                    featured_projects: cp.featured_projects.map((x, j) =>
                                      j === idx ? { ...x, link: e.target.value } : x
                                    ),
                                  }
                                : cp
                            ),
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="t-atelier-btn-ghost"
                        onClick={() =>
                          mutate((p) => ({
                            ...p,
                            career_personas: p.career_personas.map((cp, i) =>
                              i === activeIdx
                                ? { ...cp, featured_projects: cp.featured_projects.filter((_, j) => j !== idx) }
                                : cp
                            ),
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                    <textarea
                      className="t-textarea"
                      rows={2}
                      placeholder="Concise project summary & measurable outcome..."
                      value={pr.summary}
                      onChange={(e) =>
                        mutate((p) => ({
                          ...p,
                          career_personas: p.career_personas.map((cp, i) =>
                            i === activeIdx
                              ? {
                                  ...cp,
                                  featured_projects: cp.featured_projects.map((x, j) =>
                                    j === idx ? { ...x, summary: e.target.value } : x
                                  ),
                                }
                              : cp
                          ),
                        }))
                      }
                    />
                    <TagListEditor
                      label="Tech Stack"
                      items={pr.tech_stack || []}
                      placeholder="e.g. FastAPI, PyTorch, Docker"
                      onChange={(next) =>
                        mutate((p) => ({
                          ...p,
                          career_personas: p.career_personas.map((cp, i) =>
                            i === activeIdx
                              ? {
                                  ...cp,
                                  featured_projects: cp.featured_projects.map((x, j) =>
                                    j === idx ? { ...x, tech_stack: next } : x
                                  ),
                                }
                              : cp
                          ),
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'education' && (
            <div className="t-vault-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <div>
                  <span className="t-eyebrow">Credentials &amp; Fluency</span>
                  <h2 style={{ fontSize: 22, marginTop: 4 }}>Education &amp; Languages</h2>
                </div>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      education: [
                        ...p.education,
                        { institution: '', degree: '', field_of_study: '', graduation_year: undefined, grade_or_gpa: '' },
                      ],
                    }))
                  }
                >
                  + Add Education
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 20 }}>
                {draft.education.map((ed, i) => (
                  <div key={i} className="t-vault-subcard">
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                      <input
                        className="t-input"
                        placeholder="Institution"
                        value={ed.institution}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            education: p.education.map((x, j) => (j === i ? { ...x, institution: e.target.value } : x)),
                          }))
                        }
                      />
                      <input
                        className="t-input"
                        placeholder="Degree (e.g. B.Sc. Computer Science)"
                        value={ed.degree}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            education: p.education.map((x, j) => (j === i ? { ...x, degree: e.target.value } : x)),
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="t-atelier-btn-ghost"
                        onClick={() =>
                          mutate((p) => ({
                            ...p,
                            education: p.education.filter((_, j) => j !== i),
                          }))
                        }
                      >
                        Remove
                      </button>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px 140px', gap: 8 }}>
                      <input
                        className="t-input"
                        placeholder="Field of Study (optional)"
                        value={ed.field_of_study || ''}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            education: p.education.map((x, j) => (j === i ? { ...x, field_of_study: e.target.value } : x)),
                          }))
                        }
                      />
                      <input
                        type="number"
                        className="t-input"
                        placeholder="Grad Year"
                        value={ed.graduation_year ?? ''}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            education: p.education.map((x, j) =>
                              j === i
                                ? { ...x, graduation_year: e.target.value ? Number(e.target.value) : undefined }
                                : x
                            ),
                          }))
                        }
                      />
                      <input
                        className="t-input"
                        placeholder="GPA / Grade"
                        value={ed.grade_or_gpa || ''}
                        onChange={(e) =>
                          mutate((p) => ({
                            ...p,
                            education: p.education.map((x, j) => (j === i ? { ...x, grade_or_gpa: e.target.value } : x)),
                          }))
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div className="t-label">Spoken Languages</div>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      languages: [...p.languages, { language: '', proficiency: 'Professional' }],
                    }))
                  }
                >
                  + Add Language
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {draft.languages.map((l, i) => (
                  <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 180px auto', gap: 8, alignItems: 'center' }}>
                    <input
                      className="t-input"
                      placeholder="Language (e.g. Arabic, English)"
                      value={l.language}
                      onChange={(e) =>
                        mutate((p) => ({
                          ...p,
                          languages: p.languages.map((x, j) => (j === i ? { ...x, language: e.target.value } : x)),
                        }))
                      }
                    />
                    <select
                      className="t-select"
                      value={l.proficiency}
                      onChange={(e) =>
                        mutate((p) => ({
                          ...p,
                          languages: p.languages.map((x, j) => (j === i ? { ...x, proficiency: e.target.value } : x)),
                        }))
                      }
                    >
                      <option value="Native">Native</option>
                      <option value="Fluent">Fluent</option>
                      <option value="Professional">Professional</option>
                      <option value="Intermediate">Intermediate</option>
                      <option value="Basic">Basic</option>
                    </select>
                    <button
                      type="button"
                      className="t-atelier-btn-ghost"
                      onClick={() =>
                        mutate((p) => ({
                          ...p,
                          languages: p.languages.filter((_, j) => j !== i),
                        }))
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'certifications' && (
            <div className="t-vault-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <div>
                  <span className="t-eyebrow">Verified Credentials</span>
                  <h2 style={{ fontSize: 22, marginTop: 4 }}>Certifications</h2>
                </div>
                <button
                  type="button"
                  className="t-atelier-btn-tonal"
                  onClick={() =>
                    mutate((p) => ({
                      ...p,
                      career_personas: p.career_personas.map((cp, i) =>
                        i === activeIdx
                          ? { ...cp, certifications: [...cp.certifications, { name: '', issuer: '', issue_date: '' }] }
                          : cp
                      ),
                    }))
                  }
                >
                  + Add Certification
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {certs.map((c, i) => (
                  <div key={i} className="t-vault-subcard" style={{ padding: 12, display: 'grid', gridTemplateColumns: '1fr 1fr 130px auto', gap: 8, alignItems: 'center' }}>
                    <input
                      className="t-input"
                      placeholder="Certification Name"
                      value={c.name}
                      onChange={(e) =>
                        mutate((p) => ({
                          ...p,
                          career_personas: p.career_personas.map((cp, idx) =>
                            idx === activeIdx
                              ? {
                                  ...cp,
                                  certifications: cp.certifications.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                                }
                              : cp
                          ),
                        }))
                      }
                    />
                    <input
                      className="t-input"
                      placeholder="Issuer (e.g. AWS, Coursera)"
                      value={c.issuer}
                      onChange={(e) =>
                        mutate((p) => ({
                          ...p,
                          career_personas: p.career_personas.map((cp, idx) =>
                            idx === activeIdx
                              ? {
                                  ...cp,
                                  certifications: cp.certifications.map((x, j) => (j === i ? { ...x, issuer: e.target.value } : x)),
                                }
                              : cp
                          ),
                        }))
                      }
                    />
                    <input
                      className="t-input"
                      placeholder="Date (e.g. 2025)"
                      value={c.issue_date || ''}
                      onChange={(e) =>
                        mutate((p) => ({
                          ...p,
                          career_personas: p.career_personas.map((cp, idx) =>
                            idx === activeIdx
                              ? {
                                  ...cp,
                                  certifications: cp.certifications.map((x, j) => (j === i ? { ...x, issue_date: e.target.value } : x)),
                                }
                              : cp
                          ),
                        }))
                      }
                    />
                    <button
                      type="button"
                      className="t-atelier-btn-ghost"
                      onClick={() =>
                        mutate((p) => ({
                          ...p,
                          career_personas: p.career_personas.map((cp, idx) =>
                            idx === activeIdx
                              ? { ...cp, certifications: cp.certifications.filter((_, j) => j !== i) }
                              : cp
                          ),
                        }))
                      }
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'custom_sections' && (
            <div className="t-vault-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <span className="t-eyebrow">Extensible CV Structure (cv(1)(1).tex Style)</span>
                  <h2 style={{ fontSize: 22, marginTop: 4 }}>Custom Sections</h2>
                </div>
                <button
                  type="button"
                  className="t-atelier-btn-primary"
                  onClick={() =>
                    mutate((prev) => ({
                      ...prev,
                      custom_sections: [
                        ...(prev.custom_sections || []),
                        {
                          id: `cs_${Date.now()}`,
                          section_title: 'Publications',
                          section_type: 'items',
                          items: [
                            {
                              id: `csi_${Date.now()}`,
                              title: '',
                              subtitle: '',
                              date: '',
                              bullet_points: [''],
                            },
                          ],
                        },
                      ],
                    }))
                  }
                >
                  + Add Custom Section
                </button>
              </div>

              {(draft.custom_sections || []).length === 0 ? (
                <p style={{ fontSize: 13.5, color: 'var(--n500)' }}>
                  Add extra sections such as Publications, Awards &amp; Honors, Leadership, Volunteering, or Open Source.
                  They will render in the exact cv(1)(1).tex style with anti-page-split guards.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {(draft.custom_sections || []).map((cs, csIdx) => (
                    <div key={cs.id || csIdx} className="t-vault-subcard">
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                        <input
                          className="t-input"
                          placeholder="Section Title (e.g. Publications, Awards)"
                          value={cs.section_title}
                          onChange={(e) =>
                            mutate((prev) => ({
                              ...prev,
                              custom_sections: (prev.custom_sections || []).map((s, idx) =>
                                idx === csIdx ? { ...s, section_title: e.target.value } : s
                              ),
                            }))
                          }
                          style={{ fontWeight: 600 }}
                        />
                        <select
                          className="t-select"
                          style={{ width: 130 }}
                          value={cs.section_type}
                          onChange={(e) =>
                            mutate((prev) => ({
                              ...prev,
                              custom_sections: (prev.custom_sections || []).map((s, idx) =>
                                idx === csIdx
                                  ? { ...s, section_type: e.target.value as 'items' | 'text' }
                                  : s
                              ),
                            }))
                          }
                        >
                          <option value="items">Items List</option>
                          <option value="text">Free Text</option>
                        </select>
                        <button
                          type="button"
                          className="t-atelier-btn-ghost"
                          onClick={() =>
                            mutate((prev) => ({
                              ...prev,
                              custom_sections: (prev.custom_sections || []).filter((_, idx) => idx !== csIdx),
                            }))
                          }
                        >
                          Remove
                        </button>
                      </div>

                      {cs.section_type === 'text' ? (
                        <textarea
                          className="t-textarea"
                          rows={4}
                          placeholder="Section text content..."
                          value={cs.content_text || ''}
                          onChange={(e) =>
                            mutate((prev) => ({
                              ...prev,
                              custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                sIdx === csIdx ? { ...s, content_text: e.target.value } : s
                              ),
                            }))
                          }
                        />
                      ) : (
                        <>
                          {cs.items.map((item, itIdx) => (
                            <div key={item.id || itIdx} style={{ borderTop: '1px dashed var(--n300)', paddingTop: 10, marginTop: 8 }}>
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px auto', gap: 8, marginBottom: 6, alignItems: 'center' }}>
                                <input
                                  className="t-input"
                                  placeholder="Entry Title (e.g. Best Paper Award)"
                                  value={item.title}
                                  onChange={(e) =>
                                    mutate((prev) => ({
                                      ...prev,
                                      custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                        sIdx === csIdx
                                          ? {
                                              ...s,
                                              items: s.items.map((it, j) => (j === itIdx ? { ...it, title: e.target.value } : it)),
                                            }
                                          : s
                                      ),
                                    }))
                                  }
                                />
                                <input
                                  className="t-input"
                                  placeholder="Date (e.g. 2025)"
                                  value={item.date || ''}
                                  onChange={(e) =>
                                    mutate((prev) => ({
                                      ...prev,
                                      custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                        sIdx === csIdx
                                          ? {
                                              ...s,
                                              items: s.items.map((it, j) => (j === itIdx ? { ...it, date: e.target.value } : it)),
                                            }
                                          : s
                                      ),
                                    }))
                                  }
                                />
                                <button
                                  type="button"
                                  className="t-atelier-btn-ghost"
                                  onClick={() =>
                                    mutate((prev) => ({
                                      ...prev,
                                      custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                        sIdx === csIdx
                                          ? { ...s, items: s.items.filter((_, j) => j !== itIdx) }
                                          : s
                                      ),
                                    }))
                                  }
                                >
                                  Remove
                                </button>
                              </div>
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 6 }}>
                                <input
                                  className="t-input"
                                  placeholder="Subtitle / Organization (optional)"
                                  value={item.subtitle || ''}
                                  onChange={(e) =>
                                    mutate((prev) => ({
                                      ...prev,
                                      custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                        sIdx === csIdx
                                          ? {
                                              ...s,
                                              items: s.items.map((it, j) => (j === itIdx ? { ...it, subtitle: e.target.value } : it)),
                                            }
                                          : s
                                      ),
                                    }))
                                  }
                                />
                                <input
                                  className="t-input"
                                  placeholder="Location or Link (optional)"
                                  value={item.location_or_link || ''}
                                  onChange={(e) =>
                                    mutate((prev) => ({
                                      ...prev,
                                      custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                        sIdx === csIdx
                                          ? {
                                              ...s,
                                              items: s.items.map((it, j) =>
                                                j === itIdx ? { ...it, location_or_link: e.target.value } : it
                                              ),
                                            }
                                          : s
                                      ),
                                    }))
                                  }
                                />
                              </div>
                              <textarea
                                className="t-textarea"
                                rows={2}
                                placeholder="Bullet points (one per line)"
                                value={(item.bullet_points || []).join('\n')}
                                onChange={(e) =>
                                  mutate((prev) => ({
                                    ...prev,
                                    custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                      sIdx === csIdx
                                        ? {
                                            ...s,
                                            items: s.items.map((it, j) =>
                                              j === itIdx
                                                ? { ...it, bullet_points: e.target.value.split('\n') }
                                                : it
                                            ),
                                          }
                                        : s
                                    ),
                                  }))
                                }
                              />
                            </div>
                          ))}

                          <button
                            type="button"
                            className="t-atelier-btn-tonal"
                            style={{ marginTop: 8 }}
                            onClick={() =>
                              mutate((prev) => ({
                                ...prev,
                                custom_sections: (prev.custom_sections || []).map((s, sIdx) =>
                                  sIdx === csIdx
                                    ? {
                                        ...s,
                                        items: [
                                          ...s.items,
                                          { id: `csi_${Date.now()}`, title: '', subtitle: '', date: '', bullet_points: [''] },
                                        ],
                                      }
                                    : s
                                ),
                              }))
                            }
                          >
                            + Add Entry
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {section === 'memories' && (
            <div className="t-vault-panel">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <span className="t-eyebrow">Always-On Grounded Memory</span>
                  <h2 style={{ fontSize: 22, marginTop: 4 }}>Saved AI Memories</h2>
                </div>
                <span className="t-chip t-chip--strong">Always Active (Cannot Be Disabled)</span>
              </div>
              <p style={{ fontSize: 13, color: 'var(--n500)', marginBottom: 14 }}>
                New experiences, projects, skills, or titles you share with the agent are traced here and recalled during CV tailoring so CV Studio never invents unverified claims.
              </p>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const clean = newMemText.trim();
                  if (clean.length < 3) return;
                  let created = addLocalMemory(clean, newMemCategory);
                  if (getAccessToken()) {
                    const srv = await AgentAPI.createMemoryFact({ fact_text: clean, category: newMemCategory }).catch(() => null);
                    if (srv) created = srv;
                  }
                  setMemories((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
                  setNewMemText('');
                  pushToast('Added verified memory.', { variant: 'success' });
                }}
                style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}
              >
                <select
                  className="t-select"
                  style={{ width: 155 }}
                  value={newMemCategory}
                  onChange={(e) => setNewMemCategory(e.target.value)}
                >
                  <option value="user_fact">General Fact</option>
                  <option value="user_experience">Experience</option>
                  <option value="user_project">Project</option>
                  <option value="user_skill">Skill</option>
                  <option value="user_title">Job Title</option>
                  <option value="user_achievement">Achievement</option>
                </select>
                <input
                  className="t-input"
                  style={{ flex: 1, minWidth: 200 }}
                  placeholder="Add a verified career fact..."
                  value={newMemText}
                  onChange={(e) => setNewMemText(e.target.value)}
                />
                <button type="submit" className="t-atelier-btn-primary" disabled={newMemText.trim().length < 3}>
                  + Add Memory
                </button>
              </form>

              {memories.length === 0 ? (
                <p style={{ fontSize: 13.5, color: 'var(--n500)' }}>
                  No memories collected yet. Share any new career info in CV Studio or add one above.
                </p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {memories.map((m) => (
                    <div
                      key={m.id}
                      className="t-vault-subcard"
                      style={{
                        padding: 12,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 10,
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4, flexWrap: 'wrap' }}>
                          <span className="t-chip">{m.category}</span>
                          {m.source_event_ids?.length > 0 && (
                            <span className="t-mono" style={{ fontSize: 10.5, color: 'var(--n500)' }}>
                              src: {m.source_event_ids[m.source_event_ids.length - 1]}
                            </span>
                          )}
                        </div>
                        {editingMemId === m.id ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <textarea
                              className="t-textarea"
                              rows={2}
                              value={editingMemText}
                              onChange={(e) => setEditingMemText(e.target.value)}
                            />
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                type="button"
                                className="t-atelier-btn-primary"
                                onClick={async () => {
                                  const clean = editingMemText.trim();
                                  if (clean.length < 3) return;
                                  updateLocalMemory(m.id, clean);
                                  if (getAccessToken() && !m.id.startsWith('mem_')) {
                                    await AgentAPI.updateMemoryFact(m.id, { fact_text: clean }).catch(() => {});
                                  }
                                  setMemories((prev) =>
                                    prev.map((x) => (x.id === m.id ? { ...x, fact_text: clean } : x))
                                  );
                                  setEditingMemId(null);
                                  setEditingMemText('');
                                  pushToast('Updated memory.', { variant: 'success' });
                                }}
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                className="t-atelier-btn-ghost"
                                onClick={() => {
                                  setEditingMemId(null);
                                  setEditingMemText('');
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div style={{ fontSize: 13.5 }}>{m.fact_text}</div>
                        )}
                      </div>
                      {editingMemId !== m.id && (
                        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                          <button
                            type="button"
                            className="t-atelier-btn-tonal"
                            onClick={() => {
                              setEditingMemId(m.id);
                              setEditingMemText(m.fact_text);
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="t-atelier-btn-tonal"
                            onClick={async () => {
                              deleteLocalMemory(m.id);
                              if (getAccessToken() && !m.id.startsWith('mem_')) {
                                await AgentAPI.deleteMemoryFact(m.id).catch(() => {});
                              }
                              setMemories((prev) => prev.filter((x) => x.id !== m.id));
                              pushToast('Deleted memory.');
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Sticky Live Base CV Readiness & ATS Header Snapshot */}
        <aside className="t-vault-panel t-vault-aside">
          <span className="t-eyebrow">Live Base Snapshot</span>
          <h3 style={{ fontSize: 19, marginTop: 4, marginBottom: 12 }}>ATS Readiness Card</h3>

          <div className="t-vault-subcard" style={{ marginBottom: 14 }}>
            <div style={{ fontFamily: 'var(--font-voice)', fontSize: 18, fontWeight: 600 }}>
              {draft.personal_info.full_name}
            </div>
            <div className="t-mono" style={{ fontSize: 11, color: 'var(--n700)', marginTop: 3 }}>
              {activePersona?.target_title}
            </div>
            <div className="t-mono" style={{ fontSize: 10.5, color: 'var(--n500)', marginTop: 4, wordBreak: 'break-word' }}>
              {draft.personal_info.primary_email} · {phoneText}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14 }}>
            <div className="t-vault-stat">
              <div className="t-label" style={{ fontSize: 9.5, color: 'var(--n500)' }}>Verified Roles</div>
              <div style={{ fontFamily: 'var(--font-voice)', fontSize: 20, fontWeight: 600 }}>{exps.length}</div>
            </div>
            <div className="t-vault-stat">
              <div className="t-label" style={{ fontSize: 9.5, color: 'var(--n500)' }}>Indexed Skills</div>
              <div style={{ fontFamily: 'var(--font-voice)', fontSize: 20, fontWeight: 600 }}>{skillTotal}</div>
            </div>
          </div>

          <div className="t-label" style={{ marginBottom: 6 }}>Persona Stack Preview</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 14 }}>
            {activePersona?.skills_and_tools.core_skills.slice(0, 6).map((sk) => (
              <span key={sk} className="t-chip t-chip--notch">{sk}</span>
            ))}
          </div>

          <button
            type="button"
            className="t-atelier-btn-primary"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={saving}
            onClick={async () => {
              if (isDirty) await handleSave();
              navigateTo('/studio');
            }}
          >
            {isDirty ? 'Save & Open in Studio →' : 'Open Active Persona in Studio →'}
          </button>
        </aside>
        </div>
      </div>

      {/* Sticky Dirty Save Bar */}
      {isDirty && (
        <div className="t-vault-savebar">
          <span className="t-mono" style={{ fontSize: 12 }}>
            Unsaved edits in Master Truth · Press Cmd/Ctrl+S
          </span>
          <button
            type="button"
            className="t-atelier-topbar-ghost"
            disabled={saving}
            onClick={handleDiscard}
          >
            Discard
          </button>
          <button type="button" className="t-atelier-btn-primary" disabled={saving} onClick={handleSave}>
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      )}

      {/* Preview Base CV Slide-Over Drawer */}
      {previewDrawerOpen && (
        <div className="t-drawer-backdrop" onClick={() => setPreviewDrawerOpen(false)}>
          <aside className="t-drawer t-drawer--right" style={{ width: 540, padding: 26, overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 12, borderBottom: '1.5px solid var(--ink)', marginBottom: 16 }}>
              <div>
                <span className="t-eyebrow">Canonical Base Preview (0 threads)</span>
                <h3 style={{ fontSize: 20, marginTop: 3 }}>{activePersona?.target_title}</h3>
              </div>
              <button
                type="button"
                className="t-atelier-icon-btn"
                aria-label="Close"
                onClick={() => setPreviewDrawerOpen(false)}
              >
                <TailoredIcon name="close" size={14} />
              </button>
            </div>
            <div className="t-cv-sheet" style={{ padding: 22, minHeight: 540 }}>
              <div style={{ fontFamily: 'var(--font-voice)', fontSize: 21, fontWeight: 600 }}>
                {draft.personal_info.full_name}
              </div>
              <div className="t-mono" style={{ fontSize: 11, color: 'var(--n700)', marginTop: 2 }}>
                {activePersona?.target_title}
                {activePersona?.seniority_level ? ` · ${activePersona.seniority_level}` : ''}
              </div>
              <div className="t-mono" style={{ fontSize: 10.5, color: 'var(--n500)', marginTop: 4, marginBottom: 12 }}>
                {[
                  draft.personal_info.primary_email,
                  phoneText,
                  draft.residence_and_mobility.current_residence.city
                    ? `${draft.residence_and_mobility.current_residence.city}, ${draft.residence_and_mobility.current_residence.country}`
                    : '',
                  draft.personal_info.links.linkedin,
                  draft.personal_info.links.github,
                  draft.personal_info.links.portfolio,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>

              {activePersona?.summary_bio && (
                <>
                  <div className="t-label" style={{ marginTop: 10, marginBottom: 4 }}>Summary</div>
                  <p style={{ fontSize: 12.5, lineHeight: 1.5, margin: 0 }}>{activePersona.summary_bio}</p>
                </>
              )}

              {skillTotal > 0 && (
                <>
                  <div className="t-label" style={{ marginTop: 12, marginBottom: 4 }}>Technical Stack</div>
                  <div style={{ fontSize: 12, lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {activePersona?.skills_and_tools.core_skills.length ? (
                      <div><strong>Core:</strong> {activePersona.skills_and_tools.core_skills.join(', ')}</div>
                    ) : null}
                    {activePersona?.skills_and_tools.programming_languages.length ? (
                      <div><strong>Languages:</strong> {activePersona.skills_and_tools.programming_languages.join(', ')}</div>
                    ) : null}
                    {activePersona?.skills_and_tools.frameworks_and_libraries.length ? (
                      <div><strong>Frameworks:</strong> {activePersona.skills_and_tools.frameworks_and_libraries.join(', ')}</div>
                    ) : null}
                    {activePersona?.skills_and_tools.tools_and_platforms.length ? (
                      <div><strong>Tools:</strong> {activePersona.skills_and_tools.tools_and_platforms.join(', ')}</div>
                    ) : null}
                  </div>
                </>
              )}

              {exps.length > 0 && (
                <>
                  <div className="t-label" style={{ marginTop: 12, marginBottom: 4 }}>Experience</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {exps.map((exp, idx) => (
                      <div key={idx}>
                        <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                          {exp.role} — {exp.company}
                        </div>
                        <div className="t-mono" style={{ fontSize: 10.5, color: 'var(--n500)' }}>
                          {exp.start_date} – {exp.end_date}{exp.location ? ` · ${exp.location}` : ''}
                        </div>
                        <ul style={{ margin: '4px 0 0 16px', padding: 0, fontSize: 12, lineHeight: 1.45 }}>
                          {exp.achievements.filter(Boolean).map((a, j) => (
                            <li key={j}>{a}</li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {projs.length > 0 && (
                <>
                  <div className="t-label" style={{ marginTop: 12, marginBottom: 4 }}>Projects</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {projs.map((pr, idx) => (
                      <div key={idx} style={{ fontSize: 12 }}>
                        <strong>{pr.name}</strong>
                        {pr.tech_stack?.length ? ` (${pr.tech_stack.join(', ')})` : ''}
                        {pr.link ? ` · ${pr.link}` : ''}
                        {pr.summary ? <div style={{ color: 'var(--n700)' }}>{pr.summary}</div> : null}
                      </div>
                    ))}
                  </div>
                </>
              )}

              {(draft.education.length > 0 || draft.languages.length > 0) && (
                <>
                  <div className="t-label" style={{ marginTop: 12, marginBottom: 4 }}>Education &amp; Languages</div>
                  {draft.education.map((ed, i) => (
                    <div key={i} style={{ fontSize: 12 }}>
                      <strong>{ed.degree}</strong>{ed.field_of_study ? ` in ${ed.field_of_study}` : ''} · {ed.institution}
                      {ed.graduation_year ? ` (${ed.graduation_year})` : ''}
                    </div>
                  ))}
                  {draft.languages.length > 0 && (
                    <div style={{ fontSize: 12, marginTop: 4 }}>
                      <strong>Languages:</strong> {draft.languages.map((l) => `${l.language} (${l.proficiency})`).join(', ')}
                    </div>
                  )}
                </>
              )}

              {certs.length > 0 && (
                <>
                  <div className="t-label" style={{ marginTop: 12, marginBottom: 4 }}>Certifications</div>
                  {certs.map((c, i) => (
                    <div key={i} style={{ fontSize: 12 }}>
                      {c.name} — {c.issuer}{c.issue_date ? ` (${c.issue_date})` : ''}
                    </div>
                  ))}
                </>
              )}

              {(draft.custom_sections || []).map((cs, csIdx) => (
                <div key={cs.id || csIdx}>
                  <div className="t-label" style={{ marginTop: 12, marginBottom: 4 }}>{cs.section_title}</div>
                  {cs.section_type === 'text' ? (
                    <p style={{ fontSize: 12, margin: 0 }}>{cs.content_text}</p>
                  ) : (
                    cs.items.map((it, j) => (
                      <div key={it.id || j} style={{ fontSize: 12, marginBottom: 4 }}>
                        <strong>{it.title}</strong>
                        {it.subtitle ? ` — ${it.subtitle}` : ''}
                        {it.date ? ` (${it.date})` : ''}
                      </div>
                    ))
                  )}
                </div>
              ))}
            </div>
          </aside>
        </div>
      )}

      {/* Safe CV Re-Upload Field-by-Field Merge Modal */}
      {mergeModalOpen && (
        <div className="t-backdrop" onClick={() => setMergeModalOpen(false)}>
          <div className="t-atelier-modal" style={{ width: 560, padding: 26 }} onClick={(e) => e.stopPropagation()}>
            <span className="t-eyebrow">Safe Re-Upload &amp; Diff Merge</span>
            <h3 style={{ fontSize: 24, marginTop: 6, marginBottom: 8 }}>Select fields to update</h3>
            <p style={{ fontSize: 13.5, color: 'var(--n500)', marginBottom: 12 }}>
              Upload a `.tex`/`.txt` file or paste updated resume text below. Custom personas and unselected sections stay untouched.
            </p>
            <div style={{ marginBottom: 10 }}>
              <input
                type="file"
                accept=".tex,.txt"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const text = await file.text();
                  setMergeSourceText(text);
                  setParsedMergeCandidate(null);
                }}
              />
            </div>
            <textarea
              className="t-textarea"
              rows={4}
              placeholder="Paste updated CV text or LaTeX snippet..."
              value={mergeSourceText}
              onChange={(e) => setMergeSourceText(e.target.value)}
            />
            {!parsedMergeCandidate ? (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button type="button" className="t-atelier-btn-ghost" onClick={() => setMergeModalOpen(false)}>
                  Cancel
                </button>
                <button type="button" className="t-atelier-btn-primary" onClick={handleParseMerge}>
                  Inspect Diffs
                </button>
              </div>
            ) : (
              <div style={{ marginTop: 14 }}>
                <div className="t-label" style={{ marginBottom: 8 }}>Choose Which Extracted Sections to Merge</div>
                {(
                  [
                    ['personal_info', 'Update Contact Info & Links'],
                    ['experience_highlights', 'Merge Extracted Experience Roles'],
                    ['featured_projects', 'Overwrite Extracted Projects'],
                    ['skills_and_tools', 'Update Skills & Technical Stack'],
                    ['education', 'Update Education Entries'],
                    ['languages', 'Update Spoken Languages'],
                    ['certifications', 'Update Certifications'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 13.5 }}>
                    <input
                      type="checkbox"
                      checked={mergeFields[key]}
                      onChange={(e) => setMergeFields((f) => ({ ...f, [key]: e.target.checked }))}
                    />
                    {label}
                  </label>
                ))}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                  <button type="button" className="t-atelier-btn-ghost" onClick={() => setParsedMergeCandidate(null)}>
                    Back
                  </button>
                  <button type="button" className="t-atelier-btn-primary" onClick={applySafeMerge}>
                    Apply Checked Fields
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
