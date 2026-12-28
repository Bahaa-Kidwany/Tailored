export const NO_PROFILE_DAILY_SEARCH_LIMIT = 5;

const LS_KEY = 'tailored_radar_noprofile_searches_v1';
const COOKIE_KEY = 'tailored_radar_q_v1';

export interface NoProfileSearchQuota {
  used: number;
  limit: number;
  remaining: number;
  exhausted: boolean;
  date: string;
}

function getLocalDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseStoredPayload(raw: string | null | undefined, today: string): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as { date?: string; count?: number };
    if (parsed.date !== today) return 0;
    const count = Number(parsed.count ?? 0);
    return Number.isFinite(count) && count > 0 ? Math.min(NO_PROFILE_DAILY_SEARCH_LIMIT, Math.floor(count)) : 0;
  } catch {
    return 0;
  }
}

function readCookie(name: string): string | null {
  try {
    if (typeof document === 'undefined') return null;
    const parts = document.cookie ? document.cookie.split('; ') : [];
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const k = part.slice(0, idx);
      if (k === name) {
        return decodeURIComponent(part.slice(idx + 1));
      }
    }
    return null;
  } catch {
    return null;
  }
}

function writeStorage(date: string, count: number): void {
  const serialized = JSON.stringify({ date, count });
  try {
    localStorage.setItem(LS_KEY, serialized);
  } catch {
    // ignore storage quota errors
  }
  try {
    if (typeof document !== 'undefined') {
      document.cookie = `${COOKIE_KEY}=${encodeURIComponent(serialized)}; max-age=86400; path=/; SameSite=Lax`;
    }
  } catch {
    // ignore cookie errors
  }
}

export function getNoProfileSearchQuota(): NoProfileSearchQuota {
  const today = getLocalDateKey();
  let lsCount = 0;
  try {
    lsCount = parseStoredPayload(localStorage.getItem(LS_KEY), today);
  } catch {
    lsCount = 0;
  }
  const cookieCount = parseStoredPayload(readCookie(COOKIE_KEY), today);
  const used = Math.max(lsCount, cookieCount);
  if (used !== lsCount || used !== cookieCount) {
    writeStorage(today, used);
  }
  const remaining = Math.max(0, NO_PROFILE_DAILY_SEARCH_LIMIT - used);
  return {
    used,
    limit: NO_PROFILE_DAILY_SEARCH_LIMIT,
    remaining,
    exhausted: used >= NO_PROFILE_DAILY_SEARCH_LIMIT,
    date: today,
  };
}

export function consumeNoProfileSearchQuota(): NoProfileSearchQuota & { allowed: boolean } {
  const current = getNoProfileSearchQuota();
  if (current.exhausted) {
    return { ...current, allowed: false };
  }
  const nextUsed = Math.min(NO_PROFILE_DAILY_SEARCH_LIMIT, current.used + 1);
  writeStorage(current.date, nextUsed);
  const remaining = Math.max(0, NO_PROFILE_DAILY_SEARCH_LIMIT - nextUsed);
  return {
    allowed: true,
    used: nextUsed,
    limit: NO_PROFILE_DAILY_SEARCH_LIMIT,
    remaining,
    exhausted: nextUsed >= NO_PROFILE_DAILY_SEARCH_LIMIT,
    date: current.date,
  };
}

export function syncNoProfileSearchQuotaFromServer(used: number, limit?: number): NoProfileSearchQuota {
  const effectiveLimit = limit && limit > 0 ? limit : NO_PROFILE_DAILY_SEARCH_LIMIT;
  const current = getNoProfileSearchQuota();
  const clamped = Math.max(current.used, Math.min(effectiveLimit, Math.max(0, Math.floor(used))));
  writeStorage(current.date, clamped);
  const remaining = Math.max(0, effectiveLimit - clamped);
  return {
    used: clamped,
    limit: effectiveLimit,
    remaining,
    exhausted: clamped >= effectiveLimit,
    date: current.date,
  };
}
