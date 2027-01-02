import React, { useEffect, useRef, useState } from 'react';
import { useWorkspace } from '../context/WorkspaceContext';
import { AtelierFrenchCurveBackdrop, BrandLockup } from '../brand/BrandElements';
import { API_BASE } from '../services/apiClient';

const SOURCES = new Set(['ig', 'fb', 'li', 'tt', 'x', 'wa']);
const SHARE_TEXT =
  'حاجة بتتفصّل على مقاس اللي بيدوّروا على شغل في مصر والخليج.\nSomething is being made to measure for job seekers in Egypt and the Gulf.\nhttps://tailored-job.com/?src=wa';

function detectWaitlistSource(): string {
  if (typeof window === 'undefined') return 'direct';
  const q = new URLSearchParams(window.location.search);
  const firstSeg = window.location.pathname.split('/').filter(Boolean)[0] || '';
  const raw = (q.get('src') || firstSeg).toLowerCase();
  let source = SOURCES.has(raw) ? raw : raw && raw !== 'index.html' ? 'other' : 'direct';
  try {
    const kept = window.sessionStorage.getItem('tj_src');
    if (source === 'direct' && kept) {
      source = kept;
    } else {
      window.sessionStorage.setItem('tj_src', source);
    }
  } catch {
    // ignore storage access issues
  }
  return source;
}

export const EarlyAccessLandingPage: React.FC = () => {
  const { isAuthenticated, navigateTo } = useWorkspace();

  const [email, setEmail] = useState('');
  const [country, setCountry] = useState('');
  const [status, setStatus] = useState<'' | 'student' | 'fresh_graduate' | 'working'>('');
  const [university, setUniversity] = useState('');
  const [companyHoneypot, setCompanyHoneypot] = useState('');
  const [message, setMessage] = useState('');
  const [invalidField, setInvalidField] = useState<'email' | 'country' | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [source] = useState<string>(() => detectWaitlistSource());

  const emailRef = useRef<HTMLInputElement>(null);
  const countryRef = useRef<HTMLSelectElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = 'Tailored | تفصيل';
    return () => {
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    if (done) {
      doneRef.current?.focus();
    }
  }, [done]);

  const showUni = status === 'student' || status === 'fresh_graduate';

  const handleStatusClick = (val: 'student' | 'fresh_graduate' | 'working') => {
    setStatus((prev) => (prev === val ? '' : val));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;

    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setMessage('Check your email address. · اتأكد من الإيميل.');
      setInvalidField('email');
      emailRef.current?.focus();
      return;
    }
    if (!country) {
      setMessage('Choose your country. · اختار بلدك.');
      setInvalidField('country');
      countryRef.current?.focus();
      return;
    }

    setMessage('');
    setInvalidField(null);

    if (companyHoneypot.trim()) {
      setDone(true);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch(`${API_BASE}/waitlist`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          email: cleanEmail,
          country,
          status,
          university: showUni ? university.trim() : '',
          source,
          company: companyHoneypot,
        }),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      setDone(true);
    } catch (err) {
      console.error('[waitlist]', err);
      setMessage('Something went wrong. Please try again. · حصلت مشكلة، جرّب تاني.');
    } finally {
      setBusy(false);
    }
  };

  const waHref = `https://wa.me/?text=${encodeURIComponent(SHARE_TEXT)}`;

  return (
    <div className="t-waitlist-shell">
      <div className="t-waitlist-grid-pattern" aria-hidden="true" />
      <div className="t-waitlist-lamp" aria-hidden="true" />
      <AtelierFrenchCurveBackdrop />

      <div className="t-waitlist-page">
        <header className="t-waitlist-header">
          <BrandLockup variant="horizontal" mode="thread" size={26} color="var(--chalk)" />

          <div className="t-waitlist-header-right">
            {isAuthenticated && (
              <button
                type="button"
                className="t-landing-nav-link"
                onClick={() => navigateTo('/dashboard')}
              >
                Dashboard
              </button>
            )}
            <p className="t-waitlist-tag">Early access</p>
          </div>
        </header>

        <div className="t-atelier-ruler t-waitlist-ruler" aria-hidden="true">
          <svg width="100%" height="14">
            <defs>
              <pattern id="waitlistRulerTicks" width="80" height="14" patternUnits="userSpaceOnUse">
                <path
                  d="M0,14 V4 M16,14 V9 M32,14 V9 M48,14 V7 M64,14 V9"
                  stroke="var(--chalk)"
                  strokeOpacity="0.35"
                  strokeWidth="1"
                />
              </pattern>
            </defs>
            <rect width="100%" height="14" fill="url(#waitlistRulerTicks)" />
          </svg>
        </div>

        <main className="t-waitlist-main">
          <section className="t-waitlist-intro">
            <h1 className="t-waitlist-title">
              one cv.
              <br />
              a hundred jobs.
              <br />
              zero <span className="t-waitlist-u">fit</span>.
            </h1>

            <p className="t-waitlist-lede">
              Something is being made to measure for job seekers in Egypt and the Gulf. Get early access.
            </p>

            <div className="t-waitlist-stitch" aria-hidden="true" />

            <p className="t-waitlist-lede-ar" lang="ar" dir="rtl">
              حاجة بتتفصّل على مقاس اللي بيدوّروا على شغل في مصر والخليج. سجّل وخليك أول واحد يعرف.
            </p>
          </section>

          <section className="t-waitlist-panel">
            <div className="t-waitlist-card">
              <div className="t-waitlist-card-accent" aria-hidden="true" />

              {!done ? (
                <form className="t-waitlist-form" onSubmit={handleSubmit} noValidate>
                  <div>
                    <label className="t-waitlist-lbl" htmlFor="wl-email">
                      <span>Email</span>
                      <span className="t-waitlist-ar" lang="ar" dir="rtl">
                        الإيميل
                      </span>
                    </label>
                    <input
                      ref={emailRef}
                      id="wl-email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      autoCapitalize="off"
                      spellCheck={false}
                      required
                      maxLength={160}
                      placeholder="you@example.com"
                      className="t-waitlist-input"
                      aria-invalid={invalidField === 'email' ? 'true' : undefined}
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (invalidField === 'email') {
                          setInvalidField(null);
                          setMessage('');
                        }
                      }}
                    />
                  </div>

                  <div>
                    <label className="t-waitlist-lbl" htmlFor="wl-country">
                      <span>Country</span>
                      <span className="t-waitlist-ar" lang="ar" dir="rtl">
                        البلد
                      </span>
                    </label>
                    <select
                      ref={countryRef}
                      id="wl-country"
                      name="country"
                      required
                      className="t-waitlist-select"
                      aria-invalid={invalidField === 'country' ? 'true' : undefined}
                      value={country}
                      onChange={(e) => {
                        setCountry(e.target.value);
                        if (invalidField === 'country') {
                          setInvalidField(null);
                          setMessage('');
                        }
                      }}
                    >
                      <option value="" disabled>
                        Choose your country · اختار بلدك
                      </option>
                      <option value="egypt">Egypt · مصر</option>
                      <option value="saudi_arabia">Saudi Arabia · السعودية</option>
                      <option value="uae">UAE · الإمارات</option>
                      <option value="other">Other · بلد تاني</option>
                    </select>
                  </div>

                  <div role="radiogroup" aria-labelledby="wl-status-label">
                    <p className="t-waitlist-lbl" id="wl-status-label">
                      <span>I am (optional)</span>
                      <span className="t-waitlist-ar" lang="ar" dir="rtl">
                        أنا (اختياري)
                      </span>
                    </p>
                    <div className="t-waitlist-chips">
                      {(
                        [
                          { value: 'student', en: 'Student', ar: 'طالب' },
                          { value: 'fresh_graduate', en: 'Fresh graduate', ar: 'لسه متخرّج' },
                          { value: 'working', en: 'Working', ar: 'بشتغل' },
                        ] as const
                      ).map((opt) => {
                        const checked = status === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={checked}
                            className={`t-waitlist-chip ${checked ? 't-waitlist-chip--active' : ''}`}
                            onClick={() => handleStatusClick(opt.value)}
                          >
                            <span>
                              {opt.en} ·{' '}
                              <span className="t-waitlist-ar" lang="ar">
                                {opt.ar}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {showUni && (
                    <div>
                      <label className="t-waitlist-lbl" htmlFor="wl-university">
                        <span>University (optional)</span>
                        <span className="t-waitlist-ar" lang="ar" dir="rtl">
                          الجامعة (اختياري)
                        </span>
                      </label>
                      <input
                        id="wl-university"
                        name="university"
                        type="text"
                        autoComplete="organization"
                        maxLength={120}
                        dir="auto"
                        placeholder="Your university · جامعتك"
                        className="t-waitlist-input"
                        value={university}
                        onChange={(e) => setUniversity(e.target.value)}
                      />
                    </div>
                  )}

                  <div className="t-waitlist-hp" aria-hidden="true">
                    <label>
                      Company{' '}
                      <input
                        name="company"
                        type="text"
                        tabIndex={-1}
                        autoComplete="off"
                        value={companyHoneypot}
                        onChange={(e) => setCompanyHoneypot(e.target.value)}
                      />
                    </label>
                  </div>

                  <button type="submit" className="t-waitlist-submit" disabled={busy}>
                    <span>{busy ? 'Sending…' : 'Get early access'}</span>
                    <span className="t-waitlist-ar" lang="ar">
                      {busy ? 'ثواني' : 'سجّلني'}
                    </span>
                  </button>

                  {message && (
                    <p className="t-waitlist-msg" role="status" aria-live="polite">
                      {message}
                    </p>
                  )}

                  <p className="t-waitlist-privacy">
                    We’ll only email you about Tailored’s early access. Unsubscribe anytime.
                    <span className="t-waitlist-ar t-waitlist-privacy-ar" lang="ar" dir="rtl">
                      مش هنبعتلك غير إيميلات عن التسجيل المبكر في Tailored، وتقدر تلغي في أي وقت.
                    </span>
                  </p>
                </form>
              ) : (
                <div ref={doneRef} className="t-waitlist-done" tabIndex={-1}>
                  <div className="t-waitlist-done-tag">
                    <span className="t-signal-up" aria-hidden="true" />
                    <span>On the list</span>
                  </div>
                  <h2 className="t-waitlist-done-title">You’re on the list.</h2>
                  <p className="t-waitlist-done-copy">You’ll hear before anyone else.</p>
                  <p className="t-waitlist-done-copy-ar" lang="ar" dir="rtl">
                    إيميلك على اللستة. هتعرف قبل أي حد.
                  </p>
                  <a className="t-waitlist-wa" href={waHref} target="_blank" rel="noopener noreferrer">
                    <span>Send it to a friend on WhatsApp</span>
                    <span className="t-waitlist-ar" lang="ar">
                      ابعتها لصاحبك على واتساب
                    </span>
                  </a>
                </div>
              )}
            </div>
          </section>
        </main>

        <footer className="t-waitlist-footer">
          <span className="t-waitlist-footer-brand">
            <BrandLockup variant="symbol" mode="knock" size={16} color="var(--chalk)" />
            <span>TAILORED-JOB.COM</span>
          </span>
          <a href="mailto:hello@tailored-job.com">hello@tailored-job.com</a>
        </footer>
      </div>
    </div>
  );
};
