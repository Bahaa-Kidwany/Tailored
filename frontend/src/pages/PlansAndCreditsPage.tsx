import React, { useState } from 'react';
import { CREDIT_PACKS, useWorkspace, type CreditPackOption } from '../context/WorkspaceContext';
import { AtelierFrenchCurveBackdrop } from '../brand/BrandElements';
import { TailoredIcon } from '../brand/TailoredIcons';
import { BillingAPI } from '../services/billingApi';

export const PlansAndCreditsPage: React.FC = () => {
  const {
    creditBalance,
    creditCurrency,
    setCreditCurrency,
    lowBalanceThreshold,
    setLowBalanceThreshold,
    creditLedger,
    purchaseCreditPack,
    pushToast,
  } = useWorkspace();

  const [checkoutPack, setCheckoutPack] = useState<CreditPackOption | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'card' | 'meeza' | 'fawry'>('card');
  const [downloadingOrderId, setDownloadingOrderId] = useState<string | null>(null);

  const completeCheckout = () => {
    if (!checkoutPack) return;
    void purchaseCreditPack(checkoutPack.id, paymentMethod);
    setCheckoutPack(null);
  };

  const handleDownloadInvoice = async (orderId: string) => {
    setDownloadingOrderId(orderId);
    try {
      const blob = await BillingAPI.downloadInvoicePdf(orderId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tailored_invoice_${orderId}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast('Downloaded PDF receipt.', { variant: 'success' });
    } catch {
      pushToast('Receipt PDF unavailable for this order.', { variant: 'error' });
    } finally {
      setDownloadingOrderId(null);
    }
  };

  return (
    <div className="t-dash-shell">
      <header className="t-dash-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h1 style={{ fontSize: 21, lineHeight: 1.15, color: 'var(--paper)', margin: 0 }}>
            Plans &amp; Threads
          </h1>
          <span className="t-dash-kpi-pill" style={{ cursor: 'default' }}>
            <TailoredIcon name="credit" size={13} color="var(--kraft)" />
            <span className="t-mono" style={{ fontWeight: 600 }}>{creditBalance} threads</span>
          </span>
        </div>
        <span className="t-mono" style={{ fontSize: 11, color: 'var(--n300)' }}>
          Pay-As-You-Go · Threads Never Expire
        </span>
      </header>

      <div className="t-atelier-stage">
        <AtelierFrenchCurveBackdrop />
        <div className="t-atelier-container" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* 1. Thread Wallet Hero Banner */}
      <section
        className="t-atelier-card--dark"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 20,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <span className="t-mono" style={{ fontSize: 11, color: 'var(--kraft)', letterSpacing: '0.12em' }}>
            PAY-AS-YOU-GO WALLET · THREADS NEVER EXPIRE
          </span>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginTop: 6 }}>
            <span style={{ fontFamily: 'var(--font-voice)', fontSize: 48, fontWeight: 600, color: 'var(--chalk)' }}>
              {creditBalance}
            </span>
            <span className="t-mono" style={{ fontSize: 14, color: 'var(--n300)' }}>
              AVAILABLE THREADS (~{Math.max(1, Math.floor(creditBalance / 2))} full job applications)
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          <div>
            <div className="t-mono" style={{ fontSize: 10.5, color: 'var(--n300)', marginBottom: 4 }}>
              LOW-BALANCE ALERT
            </div>
            <select
              className="t-select"
              style={{ width: 140, background: 'var(--ink-elevated)', color: 'var(--chalk)', borderColor: 'var(--n700)' }}
              value={lowBalanceThreshold}
              onChange={(e) => setLowBalanceThreshold(Number(e.target.value))}
            >
              <option value={1}>Below 1 thread</option>
              <option value={3}>Below 3 threads</option>
              <option value={5}>Below 5 threads</option>
            </select>
          </div>

          <div>
            <div className="t-mono" style={{ fontSize: 10.5, color: 'var(--n300)', marginBottom: 4 }}>CURRENCY</div>
            <div style={{ display: 'flex', border: '1px solid var(--n700)' }}>
              {(['EGP', 'SAR', 'AED', 'USD'] as const).map((cur) => (
                <button
                  key={cur}
                  type="button"
                  onClick={() => setCreditCurrency(cur)}
                  className="t-mono"
                  style={{
                    padding: '6px 11px',
                    fontSize: 11,
                    border: 'none',
                    cursor: 'pointer',
                    background: creditCurrency === cur ? 'var(--thread)' : 'transparent',
                    color: creditCurrency === cur ? 'var(--ink)' : 'var(--chalk)',
                    fontWeight: creditCurrency === cur ? 700 : 400,
                  }}
                >
                  {cur}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 2. Top-Up Thread Packs */}
      <div>
        <h2 style={{ fontSize: 22, color: 'var(--paper)', marginBottom: 14 }}>Purchase Non-Expiring Thread Packs</h2>
        <div className="t-atelier-grid-4">
          {CREDIT_PACKS.map((pack) => {
            const price = pack.prices[creditCurrency];
            const isPopular = pack.popular;
            return (
              <div
                key={pack.id}
                className={isPopular ? 't-atelier-card--dark' : 't-atelier-card'}
                style={{
                  padding: '22px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 14,
                  border: isPopular ? '1px solid rgba(233, 69, 63, 0.5)' : undefined,
                }}
              >
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="t-label" style={{ color: isPopular ? 'var(--kraft)' : 'var(--n500)' }}>
                    {pack.name}
                  </span>
                  {isPopular && (
                    <span className="t-chip" style={{ background: 'var(--thread)', color: 'var(--ink)', borderColor: 'var(--thread)' }}>
                      Popular
                    </span>
                  )}
                </div>
                <div style={{ fontFamily: 'var(--font-voice)', fontSize: 32, fontWeight: 600, marginTop: 8 }}>
                  {price.label}
                </div>
                <div className="t-mono" style={{ fontSize: 12, marginTop: 4 }}>
                  {pack.credits} threads · {price.perCredit}
                </div>
                <div style={{ fontSize: 13, color: isPopular ? 'var(--n300)' : 'var(--n500)', marginTop: 6 }}>
                  {pack.appsEquiv}
                </div>
              </div>
              {pack.isFree ? (
                <span className="t-mono" style={{ fontSize: 11, color: 'var(--green)' }}>
                  Granted at registration
                </span>
              ) : (
                <button
                  type="button"
                  className={isPopular ? 't-atelier-btn-primary' : 't-atelier-btn-tonal'}
                  onClick={() => setCheckoutPack(pack)}
                >
                  Select {pack.name}
                </button>
              )}
            </div>
          );
        })}
        </div>
      </div>

      {/* 3. Action Cost Schedule */}
      <section className="t-atelier-card">
        <div className="t-label" style={{ marginBottom: 10 }}>What Costs Threads vs What Is Always Free</div>
        <div className="t-atelier-grid-4">
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Job Radar & 9-Pillar Audit</div>
            <div className="t-mono" style={{ fontSize: 12, color: 'var(--green)' }}>0 Threads · Always Free</div>
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Generate Tailored CV</div>
            <div className="t-mono" style={{ fontSize: 12 }}>1 Thread / Target Role</div>
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Chat Refinements & Re-PDF</div>
            <div className="t-mono" style={{ fontSize: 12, color: 'var(--green)' }}>0 Threads (Unlocked Forever)</div>
          </div>
          <div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>Generate Cover Letter</div>
            <div className="t-mono" style={{ fontSize: 12 }}>1 Thread / Target Role</div>
          </div>
        </div>
      </section>

      {/* 4. Transparent Usage Ledger */}
      <section className="t-atelier-card">
        <div className="t-label" style={{ marginBottom: 12 }}>Thread Ledger & Receipt History</div>
        <table className="t-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Action</th>
              <th>Target Role / Pack</th>
              <th>Threads</th>
              <th>Balance After</th>
              <th>Receipt</th>
            </tr>
          </thead>
          <tbody>
            {creditLedger.map((row) => (
              <tr key={row.id}>
                <td className="t-mono" style={{ fontSize: 12 }}>{row.date}</td>
                <td style={{ fontWeight: 600 }}>{row.action}</td>
                <td style={{ color: 'var(--n700)' }}>{row.jobTarget}</td>
                <td className="t-mono" style={{ fontWeight: 600, color: row.delta >= 0 ? 'var(--green)' : 'var(--ink)' }}>
                  {row.delta >= 0 ? `+${row.delta}` : row.delta}
                </td>
                <td className="t-mono">{row.balanceAfter}</td>
                <td>
                  {row.orderId ? (
                    <button
                      type="button"
                      className="t-atelier-btn-tonal"
                      disabled={downloadingOrderId === row.orderId}
                      onClick={() => void handleDownloadInvoice(row.orderId!)}
                    >
                      {downloadingOrderId === row.orderId ? 'Downloading…' : 'Receipt PDF'}
                    </button>
                  ) : (
                    <span className="t-mono" style={{ fontSize: 11, color: 'var(--n500)' }}>—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Inline Slide-Over Fast Checkout Drawer */}
      {checkoutPack && (
        <div className="t-drawer-backdrop" onClick={() => setCheckoutPack(null)}>
          <aside className="t-drawer t-drawer--right" style={{ width: 420, padding: 28, gap: 18 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1.5px solid var(--ink)', paddingBottom: 12 }}>
              <div>
                <span className="t-eyebrow">Fast Wallet Top-Up</span>
                <h3 style={{ fontSize: 22, marginTop: 4 }}>{checkoutPack.name} Pack</h3>
              </div>
              <button type="button" className="t-atelier-icon-btn" aria-label="Close" onClick={() => setCheckoutPack(null)}>
                <TailoredIcon name="close" size={14} />
              </button>
            </div>

            <div className="t-vault-subcard">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 600 }}>
                <span>{checkoutPack.credits} Tailored Threads</span>
                <span>{checkoutPack.prices[creditCurrency].label}</span>
              </div>
              <div className="t-mono" style={{ fontSize: 11, color: 'var(--n500)', marginTop: 4 }}>
                No recurring subscription · Added instantly to wallet
              </div>
            </div>

            <div>
              <div className="t-label" style={{ marginBottom: 8 }}>Payment Method</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[
                  { id: 'card' as const, label: 'Visa / Mastercard / Apple Pay (Stripe / Paymob)' },
                  { id: 'meeza' as const, label: 'Meeza / Egyptian Wallet' },
                  { id: 'fawry' as const, label: 'Fawry Pay Reference Code' },
                ].map((m) => (
                  <label key={m.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 10, border: '1px solid var(--n300)', cursor: 'pointer', fontSize: 13.5 }}>
                    <input
                      type="radio"
                      name="payMethod"
                      checked={paymentMethod === m.id}
                      onChange={() => setPaymentMethod(m.id)}
                    />
                    {m.label}
                  </label>
                ))}
              </div>
            </div>

            <button type="button" className="t-atelier-btn-primary" style={{ justifyContent: 'center' }} onClick={completeCheckout}>
              Complete Purchase · {checkoutPack.prices[creditCurrency].label}
            </button>
          </aside>
        </div>
      )}
        </div>
      </div>
    </div>
  );
};
