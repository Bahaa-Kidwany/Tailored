import type { BehavioralMemoryFact } from '../services/agentApi';

const STORAGE_KEY = 'tailored_user_memories_v1';

export type UserMemoryCategory =
  | 'user_experience'
  | 'user_project'
  | 'user_skill'
  | 'user_title'
  | 'user_achievement'
  | 'user_fact';

export function extractUserFactsClient(prompt: string): Array<{ category: UserMemoryCategory; fact_text: string }> {
  const text = (prompt || '').trim();
  if (!text || text.length < 10) return [];
  const low = text.toLowerCase();

  if (
    low.endsWith('?') &&
    !/(i worked|i built|i led|i know|i have |my title|remember)/i.test(low)
  ) {
    return [];
  }
  if (
    /^(?:hi|hello|hey|thanks|ok|okay|show|list|open|go to|take me|navigate|tighten|shorten|rewrite|compare)\b/i.test(
      low
    ) &&
    !/(i worked|i built|i developed|i led|i know|i used|i have|my title|remember|%)/i.test(low)
  ) {
    return [];
  }

  const out: Array<{ category: UserMemoryCategory; fact_text: string }> = [];
  const seen = new Set<string>();
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const sent of sentences) {
    const sl = sent.toLowerCase();
    if (sent.length < 10 || (sent.endsWith('?') && !sl.includes('remember'))) continue;
    let cat: UserMemoryCategory | null = null;
    if (/\b(?:my title is|i am a|i'm a|i work as|i worked as)\b/i.test(sl)) {
      cat = 'user_title';
    } else if (/\b(?:i worked at|at\s+[A-Z][A-Za-z0-9_&\-. ]{1,30}\s+i\s+|i led|i managed|i spearheaded|my role at)\b/i.test(sent)) {
      cat = 'user_experience';
    } else if (/\b(?:i built|i developed|i created|i designed|i architected|my project|i deployed)\b/i.test(sl)) {
      cat = 'user_project';
    } else if (/\b(?:i know|i have experience (?:with|in)|i'm skilled in|i am skilled in|i used|i use|add skill|my skills include)\b/i.test(sl)) {
      cat = 'user_skill';
    } else if (/\b\d+(?:\.\d+)?%|\$\d+|\b\d+(?:\.\d+)?x\b/i.test(sl) && /\b(?:i|we|my|reduced|improved|increased|achieved|cut|grew|saved|delivered)\b/i.test(sl)) {
      cat = 'user_achievement';
    } else if (/\b(?:remember that|note that i|for my profile|i graduated|i have a|i hold a|certified in)\b/i.test(sl)) {
      cat = 'user_fact';
    }

    if (cat) {
      const cleaned = sent.slice(0, 400);
      const norm = cleaned.toLowerCase();
      if (!seen.has(norm)) {
        seen.add(norm);
        out.push({ category: cat, fact_text: cleaned });
      }
    }
  }
  return out;
}

export function loadLocalMemories(): BehavioralMemoryFact[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalMemories(facts: BehavioralMemoryFact[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(facts));
  } catch {
    // ignore quota errors
  }
}

export function recordUserPromptMemories(prompt: string, sourceRef: string): BehavioralMemoryFact[] {
  const extracted = extractUserFactsClient(prompt);
  if (extracted.length === 0) return [];
  const current = loadLocalMemories();
  const now = new Date().toISOString();
  const added: BehavioralMemoryFact[] = [];

  for (const item of extracted) {
    const norm = item.fact_text.trim().toLowerCase();
    const existingIdx = current.findIndex((f) => f.fact_text.trim().toLowerCase() === norm);
    if (existingIdx >= 0) {
      const existing = current[existingIdx];
      const srcs = Array.from(new Set([...(existing.source_event_ids || []), sourceRef])).slice(-20);
      current[existingIdx] = { ...existing, last_reinforced_at: now, source_event_ids: srcs };
      added.push(current[existingIdx]);
    } else {
      const created: BehavioralMemoryFact = {
        id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        category: item.category,
        fact_text: item.fact_text,
        confidence: 1.0,
        source_event_ids: [sourceRef],
        last_reinforced_at: now,
      };
      current.unshift(created);
      added.push(created);
    }
  }
  saveLocalMemories(current);
  return added;
}

export function addLocalMemory(fact_text: string, category: string = 'user_fact'): BehavioralMemoryFact {
  const current = loadLocalMemories();
  const created: BehavioralMemoryFact = {
    id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    category,
    fact_text: fact_text.trim(),
    confidence: 1.0,
    source_event_ids: ['manual:user'],
    last_reinforced_at: new Date().toISOString(),
  };
  current.unshift(created);
  saveLocalMemories(current);
  return created;
}

export function updateLocalMemory(id: string, fact_text: string, category?: string): BehavioralMemoryFact | null {
  const current = loadLocalMemories();
  const idx = current.findIndex((f) => f.id === id);
  if (idx === -1) return null;
  const updated: BehavioralMemoryFact = {
    ...current[idx],
    fact_text: fact_text.trim(),
    ...(category ? { category } : {}),
    last_reinforced_at: new Date().toISOString(),
  };
  current[idx] = updated;
  saveLocalMemories(current);
  return updated;
}

export function deleteLocalMemory(id: string): void {
  const current = loadLocalMemories().filter((f) => f.id !== id);
  saveLocalMemories(current);
}

export function mergeServerAndLocalMemories(serverFacts: BehavioralMemoryFact[]): BehavioralMemoryFact[] {
  const local = loadLocalMemories();
  const byNorm = new Map<string, BehavioralMemoryFact>();
  for (const f of serverFacts) {
    byNorm.set(f.fact_text.trim().toLowerCase(), f);
  }
  for (const lf of local) {
    const key = lf.fact_text.trim().toLowerCase();
    if (!byNorm.has(key)) {
      byNorm.set(key, lf);
    }
  }
  return Array.from(byNorm.values()).sort(
    (a, b) => new Date(b.last_reinforced_at).getTime() - new Date(a.last_reinforced_at).getTime()
  );
}

export function getActiveMemoryTexts(): string[] {
  return loadLocalMemories().map((f) => f.fact_text).filter(Boolean);
}
