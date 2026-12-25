import { API_BASE, generateTraceparent, getAccessToken } from './apiClient';

const FORBIDDEN_KEYS = new Set([
  'email',
  'phone',
  'phone_number',
  'raw_cv',
  'latex_content',
  'password',
  'notes',
  'message_text',
]);

interface QueuedTelemetryEvent {
  event_id: string;
  occurred_at: string;
  session_id: string;
  feature_key: string;
  event_name: string;
  route: string;
  persona_track: string;
  job_id?: string;
  doc_id?: string;
  duration_ms: number;
  scroll_depth_pct: number;
  numeric_value: number;
  properties: Record<string, unknown>;
}

const SESSION_ID = (() => {
  try {
    const existing = sessionStorage.getItem('tailored_tel_sid');
    if (existing) return existing;
    const sid = crypto.randomUUID ? crypto.randomUUID() : `sess_${Date.now()}`;
    sessionStorage.setItem('tailored_tel_sid', sid);
    return sid;
  } catch {
    return `sess_${Date.now()}`;
  }
})();

const FLUSH_INTERVAL_MS = 20_000;
const BATCH_FLUSH_THRESHOLD = 30;
const MAX_BATCH_PER_REQUEST = 50;
const MAX_BUFFER_SIZE = 200;
const BASE_BACKOFF_MS = 5_000;
const MAX_BACKOFF_MS = 60_000;

const COALESCIBLE_EVENTS = new Set(['ui.jd.scrolled', 'ui.job.dwelled']);

let buffer: QueuedTelemetryEvent[] = [];
let flushTimer: number | null = null;
let microSignalsEnabled = true;
let inFlight = false;
let backoffMs = 0;
let backoffUntil = 0;

function scrub(props: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (!FORBIDDEN_KEYS.has(k.toLowerCase())) {
      out[k] = v;
    }
  }
  return out;
}

function clearFlushTimer(): void {
  if (flushTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function scheduleFlush(delayMs = FLUSH_INTERVAL_MS): void {
  if (typeof window === 'undefined' || buffer.length === 0) return;
  if (flushTimer !== null) return;
  const now = Date.now();
  const waitMs = Math.max(delayMs, backoffUntil > now ? backoffUntil - now : 0);
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushQueue(false);
  }, waitMs);
}

function requeueBatch(batch: QueuedTelemetryEvent[]): void {
  if (batch.length === 0) return;
  const combined = [...batch, ...buffer];
  if (combined.length > MAX_BUFFER_SIZE) {
    // Keep newest events when buffer capacity is exceeded
    buffer = combined.slice(combined.length - MAX_BUFFER_SIZE);
  } else {
    buffer = combined;
  }
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, MAX_BACKOFF_MS);
  }
  return null;
}

function applyBackoff(retryAfterHeader: string | null = null): number {
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
  if (retryAfterMs !== null) {
    backoffMs = retryAfterMs;
  } else {
    backoffMs = backoffMs > 0 ? Math.min(backoffMs * 2, MAX_BACKOFF_MS) : BASE_BACKOFF_MS;
  }
  backoffUntil = Date.now() + backoffMs;
  return backoffMs;
}

async function flushQueue(isPageExit = false): Promise<void> {
  clearFlushTimer();
  if (buffer.length === 0) return;
  if (!isPageExit && (inFlight || Date.now() < backoffUntil)) {
    scheduleFlush();
    return;
  }

  const batch = buffer.splice(0, MAX_BATCH_PER_REQUEST);
  const body = JSON.stringify({ events: batch });
  const token = getAccessToken();

  // Prefer keepalive fetch when authenticated so Authorization header is preserved;
  // sendBeacon cannot attach custom headers and would drop user attribution.
  if (isPageExit && !token && typeof navigator !== 'undefined' && navigator.sendBeacon) {
    try {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon(`${API_BASE}/telemetry/events`, blob)) {
        return;
      }
    } catch {
      // fall through to keepalive fetch
    }
  }

  inFlight = true;
  try {
    const res = await fetch(`${API_BASE}/telemetry/events`, {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        traceparent: generateTraceparent(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body,
    });

    if (res.status === 429 || res.status >= 500) {
      if (!isPageExit) {
        requeueBatch(batch);
        const delay = applyBackoff(res.headers.get('Retry-After'));
        scheduleFlush(delay);
      }
      return;
    }

    if (res.ok) {
      backoffMs = 0;
      backoffUntil = 0;
      if (buffer.length > 0 && !isPageExit) {
        if (buffer.length >= BATCH_FLUSH_THRESHOLD) {
          void flushQueue(false);
        } else {
          scheduleFlush(FLUSH_INTERVAL_MS);
        }
      }
    }
  } catch {
    if (isPageExit && typeof navigator !== 'undefined' && navigator.sendBeacon) {
      try {
        const blob = new Blob([body], { type: 'application/json' });
        if (navigator.sendBeacon(`${API_BASE}/telemetry/events`, blob)) {
          return;
        }
      } catch {
        // non-fatal telemetry drop
      }
    } else if (!isPageExit) {
      requeueBatch(batch);
      const delay = applyBackoff();
      scheduleFlush(delay);
    }
  } finally {
    inFlight = false;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    void flushQueue(true);
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void flushQueue(true);
      }
    });
  }
}

export const TelemetrySDK = {
  setConsent(enabled: boolean): void {
    microSignalsEnabled = enabled;
  },

  track(
    eventName: string,
    featureKey: string,
    opts: {
      isMicroSignal?: boolean;
      route?: string;
      personaTrack?: string;
      jobId?: string | number;
      docId?: string;
      durationMs?: number;
      scrollDepthPct?: number;
      numericValue?: number;
      properties?: Record<string, unknown>;
    } = {}
  ): void {
    if (opts.isMicroSignal && !microSignalsEnabled) return;

    const jobIdStr = opts.jobId !== undefined ? String(opts.jobId) : undefined;
    const isUuid = jobIdStr ? /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(jobIdStr) : false;
    const resolvedRoute = opts.route || (typeof window !== 'undefined' ? window.location.pathname : '/');
    const resolvedJobId = isUuid ? jobIdStr : undefined;
    const nowIso = new Date().toISOString();
    const durationMs = opts.durationMs ?? 0;
    const scrollDepthPct = opts.scrollDepthPct ?? 0;
    const scrubbedProps = scrub(opts.properties);

    if (COALESCIBLE_EVENTS.has(eventName)) {
      const existing = buffer.find(
        (ev) =>
          ev.event_name === eventName &&
          ev.feature_key === featureKey &&
          ev.route === resolvedRoute &&
          ev.job_id === resolvedJobId
      );
      if (existing) {
        existing.occurred_at = nowIso;
        existing.duration_ms += durationMs;
        existing.scroll_depth_pct = Math.max(existing.scroll_depth_pct, scrollDepthPct);
        existing.properties = { ...existing.properties, ...scrubbedProps };
        return;
      }
    }

    if (buffer.length >= MAX_BUFFER_SIZE) {
      buffer.shift();
    }

    buffer.push({
      event_id: crypto.randomUUID ? crypto.randomUUID() : `ev_${Date.now()}_${Math.random()}`,
      occurred_at: nowIso,
      session_id: SESSION_ID,
      feature_key: featureKey,
      event_name: eventName,
      route: resolvedRoute,
      persona_track: opts.personaTrack || 'default',
      job_id: resolvedJobId,
      doc_id: opts.docId,
      duration_ms: durationMs,
      scroll_depth_pct: scrollDepthPct,
      numeric_value: opts.numericValue ?? 0,
      properties: scrubbedProps,
    });

    if (buffer.length >= BATCH_FLUSH_THRESHOLD && !inFlight && Date.now() >= backoffUntil) {
      void flushQueue(false);
    } else {
      scheduleFlush(FLUSH_INTERVAL_MS);
    }
  },

  flush(): Promise<void> {
    return flushQueue(false);
  },
};
