import { useEffect, useState } from 'react';
import { api } from '../options.js';

const SHARED_FEATURES = [
  'All 7 debrid providers + Direct P2P & backup failover',
  'Hindi, Urdu, German, 4K & Data saver presets',
  'Encrypted install links & custom templates',
  'Stremio, Nuvio, Omni, Vidi & Chillio',
];

export function Pricing({ toast }) {
  const [busyPlan, setBusyPlan] = useState('');
  const [notice, setNotice] = useState('');
  const [me, setMe] = useState(undefined);
  const [billing, setBilling] = useState(null);

  useEffect(() => {
    api('GET', '/auth/me').then(setMe).catch(() => setMe(null));
    api('GET', '/billing/plans').then(setBilling).catch(() => setBilling({ billingEnabled: false }));
  }, []);

  const activePlan = me?.subscription?.active ? me.subscription.plan : '';
  const billingEnabled = Boolean(
    billing?.billingEnabled
    || billing?.gateways?.stripe
    || billing?.gateways?.lemonsqueezy
    || billing?.gateways?.nowpayments,
  );
  const cryptoOnly = Boolean(
    billing?.gateways?.nowpayments
    && !billing?.gateways?.stripe
    && !billing?.gateways?.lemonsqueezy,
  );

  const defaultPlans = [
    {
      id: 'monthly',
      name: 'Monthly',
      price: '$2.99',
      per: '/month',
      note: 'Billed monthly. Cancel anytime.',
      bullets: ['Low upfront commitment', 'Full access to all core features', 'Renew or switch plans anytime'],
    },
    {
      id: 'yearly',
      name: 'Yearly',
      price: '$9.99',
      per: '/year',
      featured: true,
      badge: 'Save 72%',
      note: '$0.83/month equivalent — best value.',
      bullets: ['Save 72% vs monthly billing', 'Full access to all core features', 'Priority 12-month coverage'],
    },
    {
      id: 'lifetime',
      name: 'Lifetime',
      price: '$49.99',
      per: 'one-time',
      note: 'Single payment. Active forever.',
      bullets: ['Pay once — zero renewals', 'Full access to all core features', 'Never expires on your account'],
    },
  ];
  const plans = defaultPlans.map((p) => {
    const apiPlan = Array.isArray(billing?.plans)
      ? billing.plans.find((bp) => bp.id === p.id)
      : billing?.plans?.[p.id];
    if (!apiPlan) return p;
    return {
      ...p,
      name: apiPlan.name || p.name,
      price: apiPlan.price || (apiPlan.amountCents ? `$${(apiPlan.amountCents / 100).toFixed(2)}` : p.price),
      per: apiPlan.per || p.per,
    };
  });

  const subscribe = async (planId) => {
    setBusyPlan(planId);
    setNotice('');
    try {
      const current = me?.user ? me : await api('GET', '/auth/me');
      if (billing && !billingEnabled) {
        sessionStorage.removeItem('dc_pending_plan');
        window.location.hash = 'account';
        toast(current?.user ? 'Redeem an invite code in Account to activate' : 'Sign in to redeem an invite code');
        return;
      }
      if (!current?.user) {
        sessionStorage.setItem('dc_pending_plan', planId);
        window.location.hash = 'account';
        toast(`Sign in or register to continue with ${planId}`);
        return;
      }
      const res = await api('POST', '/billing/checkout', { plan: planId });
      if (res.url) {
        window.location.href = res.url;
      } else {
        setNotice(res.message || 'Redeem an invite code in Account or contact admin to activate.');
      }
    } catch (err) {
      setNotice(err.message);
    } finally {
      setBusyPlan('');
    }
  };

  return (
    <div className="page-wide">
      <section className="hero">
        <h1>Fast, filtered debrid streams for Stremio, Nuvio &amp; Chillio</h1>
        <p>Connect your existing Real-Debrid, TorBox, AllDebrid, Premiumize, Debrid-Link, EasyDebrid, or Offcloud account — or use Direct P2P. Filter out cams, rank Hindi/Urdu/German/4K releases first, and keep your API keys encrypted.</p>
        <div className="hero-actions">
          <a href={me?.user ? '#configure' : '#account'} className="btn">
            {me === undefined ? 'Get started' : me?.user ? 'Open configurator' : 'Get started'}
          </a>
          <a href="#guide" className="btn btn-ghost">How it works</a>
        </div>
      </section>

      {notice ? (
        <div className="notice" role="status">{notice}</div>
      ) : billing && !billingEnabled ? (
        <div className="notice row-between" style={{ flexWrap: 'wrap', gap: '0.75rem' }} role="status">
          <span>Activation is currently via <b>invite or gift code</b>.</span>
          <a href="#account" className="btn btn-blue" style={{ width: 'auto', height: '2.2rem' }}>
            {me?.user ? 'Redeem invite code' : 'Sign in to redeem'}
          </a>
        </div>
      ) : cryptoOnly ? (
        <div className="notice" role="status">
          Instant crypto checkout (USDT, LTC, BTC &amp; more) is enabled via <b>NOWPayments</b> — your plan activates automatically after confirmation.
        </div>
      ) : null}

      <section className="pricing-grid" aria-label="Subscription plans">
        {plans.map((p) => {
          const isCurrent = activePlan === p.id;
          return (
            <div key={p.id} className={`plan${p.featured ? ' plan-featured' : ''}`}>
              <div className="plan-head">
                <h2 className="plan-name">{p.name}</h2>
                {isCurrent ? <span className="badge badge-ok">Current plan</span> : p.badge ? <span className="badge badge-blue">{p.badge}</span> : null}
              </div>
              <div className="plan-price">{p.price} <span>{p.per}</span></div>
              <p className="hint" style={{ margin: 0 }}>{p.note}</p>
              <ul className="plan-list">
                {p.bullets.map((b) => <li key={b}>{b}</li>)}
              </ul>
              {billing === null ? (
                <button type="button" className="btn" disabled>Loading…</button>
              ) : billingEnabled ? (
                <button
                  id={`plan-${p.id}-btn`}
                  type="button"
                  className={`btn${p.featured ? ' btn-blue' : ''}`}
                  disabled={busyPlan === p.id || isCurrent}
                  onClick={() => subscribe(p.id)}
                >
                  {isCurrent ? 'Active' : busyPlan === p.id ? 'Opening…' : cryptoOnly ? 'Pay with Crypto' : `Choose ${p.name}`}
                </button>
              ) : (
                <span className={`badge ${isCurrent ? 'badge-ok' : ''}`} style={{ alignSelf: 'flex-start' }}>
                  {isCurrent ? 'Active on your account' : 'Available via invite code'}
                </span>
              )}
            </div>
          );
        })}
      </section>

      <div className="card">
        <span className="label">Included in every plan</span>
        <p className="hint" style={{ margin: '0.4rem 0 0.75rem' }}>
          {SHARED_FEATURES.join(' · ')}.
        </p>
        <span className="label">Important notice</span>
        <p className="hint" style={{ margin: '0.4rem 0 0' }}>
          DebridCore is not a debrid provider or IPTV service and hosts no media. You can use Direct P2P or bring your own active debrid account (Real-Debrid, TorBox, AllDebrid, Premiumize, Debrid-Link, EasyDebrid, or Offcloud).
        </p>
      </div>
    </div>
  );
}

