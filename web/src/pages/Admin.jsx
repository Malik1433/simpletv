import { useState } from 'react';
import { Check, SecretInput } from '../components/ui.jsx';

export function Admin({ toast }) {
  const [secret, setSecret] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyUserId, setBusyUserId] = useState(null);
  const [error, setError] = useState('');
  const [grantError, setGrantError] = useState('');
  const [grantErrField, setGrantErrField] = useState('');
  const [invError, setInvError] = useState('');
  const [invErrField, setInvErrField] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [inviteSearch, setInviteSearch] = useState('');
  const [confirmUserId, setConfirmUserId] = useState(null);
  const [grantEmail, setGrantEmail] = useState('');
  const [grantPlan, setGrantPlan] = useState('yearly');
  const [grantStatus, setGrantStatus] = useState('active');
  const [grantDays, setGrantDays] = useState('365');
  const [invPlan, setInvPlan] = useState('yearly');
  const [invDays, setInvDays] = useState('365');
  const [invUses, setInvUses] = useState('1');
  const [npApiKey, setNpApiKey] = useState('');
  const [npIpnSecret, setNpIpnSecret] = useState('');
  const [npSandbox, setNpSandbox] = useState(false);
  const [npError, setNpError] = useState('');
  const [npBusy, setNpBusy] = useState(false);
  const [newznabRows, setNewznabRows] = useState([]);
  const [torznabRows, setTorznabRows] = useState([]);
  const [idxError, setIdxError] = useState('');
  const [idxBusy, setIdxBusy] = useState(false);
  const [tmdbApiKey, setTmdbApiKey] = useState('');
  const [tmdbError, setTmdbError] = useState('');
  const [tmdbBusy, setTmdbBusy] = useState(false);

  const safeJson = (res) => res.json().catch(() => ({}));

  const mapIndexerRows = (list) => (Array.isArray(list) ? list.map((x) => ({ name: x.name || '', url: x.url || '', apiKey: x.apiKeyMasked || '' })) : []);

  const load = async (sec = secret) => {
    setError('');
    setLoading(true);
    try {
      const res = await fetch('/api/admin/overview', { headers: { 'x-admin-secret': sec } });
      const json = await safeJson(res);
      if (!res.ok) {
        const msg = res.status === 401 || res.status === 403 ? (json.error || 'Invalid or expired admin secret. Please unlock again.') : (json.error || `HTTP ${res.status}`);
        throw new Error(msg);
      }
      setData(json);
      const np = json.payments?.nowpayments;
      setNpApiKey(np?.apiKeyMasked || '');
      setNpIpnSecret(np?.ipnSecretMasked || '');
      setNpSandbox(Boolean(np?.sandbox));
      setNewznabRows(mapIndexerRows(json.indexers?.newznab));
      setTorznabRows(mapIndexerRows(json.indexers?.torznab));
      setTmdbApiKey(json.tmdb?.apiKeyMasked || '');
    } catch (err) {
      setError(err.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  const grant = async (e) => {
    e.preventDefault();
    setGrantError('');
    setGrantErrField('');
    if (!grantEmail.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(grantEmail.trim())) {
      setGrantError('Enter a valid user email address.');
      setGrantErrField('email');
      document.getElementById('grant_email')?.focus();
      return;
    }
    if (grantPlan !== 'lifetime' && (!grantDays || Number(grantDays) < 1)) {
      setGrantError('Enter at least 1 day.');
      setGrantErrField('days');
      document.getElementById('grant_days')?.focus();
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/admin/grant', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ email: grantEmail.trim(), plan: grantPlan, status: grantStatus, days: grantPlan === 'lifetime' ? undefined : Number(grantDays) }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      toast(`Updated ${grantEmail.trim()}`);
      setGrantEmail('');
      load();
    } catch (err) {
      setGrantError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const toggleUserSub = async (u) => {
    if (confirmUserId !== u.id) {
      setConfirmUserId(u.id);
      return;
    }
    setBusyUserId(u.id);
    setError('');
    const nextStatus = u.status === 'active' ? 'expired' : 'active';
    const plan = u.plan || 'yearly';
    const days = plan === 'lifetime' ? undefined : plan === 'monthly' ? 30 : 365;
    try {
      const res = await fetch('/api/admin/grant', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ email: u.email, plan, status: nextStatus, days }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setConfirmUserId(null);
      toast(`${nextStatus === 'active' ? 'Activated' : 'Revoked'} ${u.email}`);
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyUserId(null);
    }
  };

  const makeInvite = async (e) => {
    e.preventDefault();
    setInvError('');
    setInvErrField('');
    if (invPlan !== 'lifetime' && (!invDays || Number(invDays) < 1)) {
      setInvError('Enter at least 1 day.');
      setInvErrField('days');
      document.getElementById('inv_days')?.focus();
      return;
    }
    if (!invUses || Number(invUses) < 1) {
      setInvError('Max uses must be at least 1.');
      setInvErrField('uses');
      document.getElementById('inv_uses')?.focus();
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/admin/invites', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ plan: invPlan, days: invPlan === 'lifetime' ? undefined : Number(invDays), maxUses: Number(invUses) }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      toast(`Invite created: ${json.invite.code}`);
      load();
    } catch (err) {
      setInvError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const saveNowPayments = async (e) => {
    e.preventDefault();
    setNpError('');
    setNpBusy(true);
    try {
      const res = await fetch('/api/admin/payments/nowpayments', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ apiKey: npApiKey, ipnSecret: npIpnSecret, sandbox: npSandbox }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const np = json.nowpayments;
      setNpApiKey(np?.apiKeyMasked || '');
      setNpIpnSecret(np?.ipnSecretMasked || '');
      setNpSandbox(Boolean(np?.sandbox));
      setData((prev) => (prev ? { ...prev, payments: { ...(prev.payments || {}), nowpayments: np } } : prev));
      toast('NOWPayments settings saved');
    } catch (err) {
      setNpError(err.message);
    } finally {
      setNpBusy(false);
    }
  };

  const clearNowPayments = async () => {
    setNpError('');
    setNpBusy(true);
    try {
      const res = await fetch('/api/admin/payments/nowpayments', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ clear: true }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const np = json.nowpayments;
      setNpApiKey(np?.apiKeyMasked || '');
      setNpIpnSecret(np?.ipnSecretMasked || '');
      setNpSandbox(Boolean(np?.sandbox));
      setData((prev) => (prev ? { ...prev, payments: { ...(prev.payments || {}), nowpayments: np } } : prev));
      toast('NOWPayments disabled');
    } catch (err) {
      setNpError(err.message);
    } finally {
      setNpBusy(false);
    }
  };

  const updateIndexerRow = (setter, idx, field, value) => {
    setIdxError('');
    setter((rows) => rows.map((row, i) => (i === idx ? { ...row, [field]: value } : row)));
  };

  const addIndexerRow = (setter) => {
    setIdxError('');
    setter((rows) => (rows.length >= 10 ? rows : [...rows, { name: '', url: '', apiKey: '' }]));
  };

  const removeIndexerRow = (setter, idx) => {
    setIdxError('');
    setter((rows) => rows.filter((_, i) => i !== idx));
  };

  const saveIndexers = async (e) => {
    e.preventDefault();
    setIdxError('');
    setIdxBusy(true);
    try {
      const res = await fetch('/api/admin/indexers', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ newznab: newznabRows, torznab: torznabRows }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      const idxData = json.indexers || { newznab: [], torznab: [] };
      setNewznabRows(mapIndexerRows(idxData.newznab));
      setTorznabRows(mapIndexerRows(idxData.torznab));
      setData((prev) => (prev ? { ...prev, indexers: idxData } : prev));
      toast('Indexers saved');
    } catch (err) {
      setIdxError(err.message);
    } finally {
      setIdxBusy(false);
    }
  };

  const saveTmdb = async (e) => {
    e.preventDefault();
    setTmdbError('');
    setTmdbBusy(true);
    try {
      const res = await fetch('/api/admin/tmdb', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ apiKey: tmdbApiKey }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setTmdbApiKey(json.tmdb?.apiKeyMasked || '');
      setData((prev) => (prev ? { ...prev, tmdb: json.tmdb } : prev));
      toast('TMDB API key saved');
    } catch (err) {
      setTmdbError(err.message);
    } finally {
      setTmdbBusy(false);
    }
  };

  const clearTmdb = async () => {
    setTmdbError('');
    setTmdbBusy(true);
    try {
      const res = await fetch('/api/admin/tmdb', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-admin-secret': secret },
        body: JSON.stringify({ clear: true }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setTmdbApiKey('');
      setData((prev) => (prev ? { ...prev, tmdb: json.tmdb } : prev));
      toast('TMDB disabled');
    } catch (err) {
      setTmdbError(err.message);
    } finally {
      setTmdbBusy(false);
    }
  };

  const lockAdmin = () => {
    setSecret('');
    setData(null);
    toast('Admin locked');
  };

  const copyCode = async (code) => {
    try {
      await navigator.clipboard.writeText(code);
      toast(`Copied ${code}`);
    } catch {
      toast('Copy failed');
    }
  };

  if (!data) {
    return (
      <div className="card card-narrow">
        <h1 className="card-title">Admin</h1>
        <p className="card-sub">Enter your server ADMIN_SECRET to manage subscribers and invite codes.</p>
        <form className="form" onSubmit={(e) => { e.preventDefault(); load(secret); }}>
          <div className="field">
            <label className="label" htmlFor="admin_sec">Admin secret</label>
            <SecretInput id="admin_sec" ariaInvalid={Boolean(error)} ariaDescribedBy={error ? 'admin_sec_err' : undefined} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Enter ADMIN_SECRET" />
          </div>
          {error && <p id="admin_sec_err" className="err" role="alert">{error}</p>}
          <button type="submit" className="btn" disabled={!secret || loading}>{loading ? 'Checking…' : 'Unlock admin'}</button>
        </form>
      </div>
    );
  }

  const uq = userSearch.trim().toLowerCase();
  const iq = inviteSearch.trim().toLowerCase();
  const filteredUsers = data.users.filter((u) => !uq || u.email.toLowerCase().includes(uq) || (u.plan || '').toLowerCase().includes(uq) || (u.status || '').toLowerCase().includes(uq));
  const filteredInvites = data.invites.filter((i) => !iq || i.code.toLowerCase().includes(iq) || (i.plan || '').toLowerCase().includes(iq));

  return (
    <div className="page-wide">
      <div className="card">
        <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
          <h1 className="card-title" style={{ margin: 0 }}>Admin Panel</h1>
          <div className="row" style={{ gap: '0.5rem' }}>
            <button type="button" className="btn btn-ghost" disabled={loading} onClick={() => load()}>{loading ? 'Refreshing…' : 'Refresh'}</button>
            <button type="button" className="btn btn-ghost" onClick={lockAdmin}>Lock</button>
          </div>
        </div>
        {error && <p className="err" role="alert">{error}</p>}

        {data.health && (
          <div className="field" style={{ borderTopWidth: '0', borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'var(--border)', paddingBottom: '1.25rem', marginBottom: '1.5rem' }}>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
              <h2 className="label label-lg" style={{ margin: 0 }}>Live Server &amp; Scraper Health</h2>
              <span className={`badge ${data.health.db === 'ok' ? 'badge-ok' : ''}`}>
                {data.health.db === 'ok' ? `v${data.health.version} · DB OK` : 'DB Error'}
              </span>
            </div>
            {(() => {
              const st = data.health.stats || {};
              const cachePct = st.streamResults > 0 ? Math.round((st.cachedResults / st.streamResults) * 100) : 0;
              const upMin = Math.floor((data.health.uptimeSec || 0) / 60);
              const upLabel = upMin >= 60 ? `${Math.floor(upMin / 60)}h ${upMin % 60}m` : `${upMin}m`;
              const dbMb = ((st.dbSizeBytes || 0) / (1024 * 1024)).toFixed(1);
              return (
                <div className="grid-2" style={{ gap: '0.5rem', marginBottom: '0.75rem' }}>
                  <div className="key-box" style={{ justifyContent: 'space-between' }}>
                    <span className="hint" style={{ margin: 0 }}>Uptime</span>
                    <code>{upLabel}</code>
                  </div>
                  <div className="key-box" style={{ justifyContent: 'space-between' }}>
                    <span className="hint" style={{ margin: 0 }}>Active Installs</span>
                    <code>{st.activeConfigs || 0}</code>
                  </div>
                  <div className="key-box" style={{ justifyContent: 'space-between' }}>
                    <span className="hint" style={{ margin: 0 }}>Streams Served</span>
                    <code>{st.streamResults || 0} ({cachePct}% ⚡)</code>
                  </div>
                  <div className="key-box" style={{ justifyContent: 'space-between' }}>
                    <span className="hint" style={{ margin: 0 }}>Resolves OK / Err · DB</span>
                    <code>{st.resolveOk || 0} / {st.resolveErrors || 0} · {dbMb} MB</code>
                  </div>
                </div>
              );
            })()}
            <div className="chips" style={{ gap: '0.4rem' }}>
              {Object.entries(data.health.sources || {}).length === 0 ? (
                <span className="hint" style={{ margin: 0 }}>No scraper traffic recorded yet since last restart.</span>
              ) : Object.entries(data.health.sources || {})
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([name, info]) => {
                  const status = info.status || 'ok';
                  const tone = status === 'ok' ? 'badge-ok' : '';
                  const style = status === 'down'
                    ? { borderColor: 'var(--danger, #e5484d)', color: 'var(--danger, #e5484d)' }
                    : status === 'degraded' || status === 'cooldown'
                      ? { borderColor: '#d97706', color: '#d97706' }
                      : status === 'insufficient_data'
                        ? { borderColor: 'var(--border, #6b7280)', color: 'var(--muted, #9ca3af)' }
                        : undefined;
                  const upOk = info.upstream?.ok ?? info.ok ?? 0;
                  const upFail = info.upstream?.fail ?? info.fail ?? 0;
                  const logOk = info.logical?.ok ?? info.ok ?? 0;
                  const logFail = info.logical?.fail ?? info.fail ?? 0;
                  const hasDiff = logOk !== upOk || logFail !== upFail;
                  const cacheHits = info.upstream?.cacheHits || 0;
                  const coalesced = info.upstream?.coalesced || 0;
                  const cooldownPart = info.cooldown?.active ? ` · cooldown ${info.cooldown.remainingSec}s` : '';
                  const title = `${status}: upstream ${upOk} ok / ${upFail} fail · logical ${logOk} ok / ${logFail} fail`
                    + (cacheHits ? ` · ${cacheHits} cache hits` : '')
                    + (coalesced ? ` · ${coalesced} coalesced` : '')
                    + cooldownPart;
                  return (
                    <span key={name} className={`badge ${tone}`} style={style} title={title}>
                      {name}: {upOk}/{upFail}{hasDiff ? ` (${logOk}/${logFail} tasks)` : ''}
                    </span>
                  );
                })}
            </div>
          </div>
        )}

        <div className="admin-grid">
          <form className="form" noValidate onSubmit={grant}>
            <h2 className="label label-lg" style={{ margin: 0 }}>Grant / Update Subscription</h2>
            <div className="field-tight">
              <label className="label" htmlFor="grant_email">User email</label>
              <input id="grant_email" className="input" type="email" aria-invalid={grantErrField === 'email'} aria-describedby={grantErrField === 'email' ? 'grant_err' : undefined} placeholder="user@example.com" value={grantEmail} onChange={(e) => { setGrantEmail(e.target.value); setGrantError(''); setGrantErrField(''); }} />
            </div>
            <div className="grid-2">
              <div className="field-tight">
                <label className="label" htmlFor="grant_plan">Plan</label>
                <select id="grant_plan" className="select" value={grantPlan} onChange={(e) => setGrantPlan(e.target.value)}>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                  <option value="lifetime">Lifetime</option>
                </select>
              </div>
              <div className="field-tight">
                <label className="label" htmlFor="grant_status">Status</label>
                <select id="grant_status" className="select" value={grantStatus} onChange={(e) => setGrantStatus(e.target.value)}>
                  <option value="active">Active</option>
                  <option value="expired">Expired</option>
                </select>
              </div>
            </div>
            <div className="field-tight">
              <label className="label" htmlFor="grant_days">Days</label>
              <input
                id="grant_days"
                className="input"
                type="number"
                min="1"
                disabled={grantPlan === 'lifetime'}
                aria-invalid={grantErrField === 'days'}
                aria-describedby={grantErrField === 'days' ? 'grant_err' : undefined}
                placeholder={grantPlan === 'lifetime' ? 'Not used for lifetime' : '365'}
                value={grantPlan === 'lifetime' ? '' : grantDays}
                onChange={(e) => { setGrantDays(e.target.value); setGrantError(''); setGrantErrField(''); }}
              />
            </div>
            {grantError && <p id="grant_err" className="err" role="alert">{grantError}</p>}
            <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save subscription'}</button>
          </form>

          <form className="form" noValidate onSubmit={makeInvite}>
            <h2 className="label label-lg" style={{ margin: 0 }}>Generate Invite Code</h2>
            <div className="field-tight">
              <label className="label" htmlFor="inv_plan">Plan</label>
              <select id="inv_plan" className="select" value={invPlan} onChange={(e) => setInvPlan(e.target.value)}>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
                <option value="lifetime">Lifetime</option>
              </select>
            </div>
            <div className="grid-2">
              <div className="field-tight">
                <label className="label" htmlFor="inv_days">Days</label>
                <input
                  id="inv_days"
                  className="input"
                  type="number"
                  min="1"
                  disabled={invPlan === 'lifetime'}
                  aria-invalid={invErrField === 'days'}
                  aria-describedby={invErrField === 'days' ? 'inv_err' : undefined}
                  placeholder={invPlan === 'lifetime' ? 'Lifetime' : '365'}
                  value={invPlan === 'lifetime' ? '' : invDays}
                  onChange={(e) => { setInvDays(e.target.value); setInvError(''); setInvErrField(''); }}
                />
              </div>
              <div className="field-tight">
                <label className="label" htmlFor="inv_uses">Max uses</label>
                <input id="inv_uses" className="input" type="number" min="1" aria-invalid={invErrField === 'uses'} aria-describedby={invErrField === 'uses' ? 'inv_err' : undefined} value={invUses} onChange={(e) => { setInvUses(e.target.value); setInvError(''); setInvErrField(''); }} />
              </div>
            </div>
            {invError && <p id="inv_err" className="err" role="alert">{invError}</p>}
            <button type="submit" className="btn btn-blue" disabled={busy}>{busy ? 'Creating…' : 'Create invite code'}</button>
          </form>
        </div>

        <form className="form" noValidate onSubmit={saveNowPayments} style={{ borderTopWidth: '1px', paddingTop: '1.25rem', marginBottom: '1.5rem' }}>
          <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 className="label label-lg" style={{ margin: 0 }}>Crypto Checkout (NOWPayments)</h2>
            <span className={`badge ${data.payments?.nowpayments?.configured ? 'badge-ok' : ''}`}>
              {data.payments?.nowpayments?.configured ? (data.payments?.nowpayments?.sandbox ? 'Active · Sandbox' : 'Active') : 'Not configured'}
            </span>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Paste your NOWPayments API Key and IPN Secret Key below. Keys are encrypted at rest with AES-256-GCM and take effect immediately without restarting the server.
          </p>
          <div className="field-tight">
            <span className="label">IPN Webhook URL (paste into NOWPayments IPN settings)</span>
            <div className="key-box">
              <code>{data.payments?.nowpayments?.webhookUrl || '/api/billing/nowpayments/webhook'}</code>
              <button type="button" className="btn btn-ghost" style={{ width: 'auto' }} onClick={() => copyCode(data.payments?.nowpayments?.webhookUrl || '')}>Copy</button>
            </div>
          </div>
          <div className="grid-2">
            <div className="field-tight">
              <label className="label" htmlFor="np_api_key">NOWPayments API Key</label>
              <SecretInput
                id="np_api_key"
                placeholder="Enter NOWPayments API Key"
                value={npApiKey}
                disabled={npBusy}
                onChange={(e) => { setNpApiKey(e.target.value); setNpError(''); }}
              />
            </div>
            <div className="field-tight">
              <label className="label" htmlFor="np_ipn_secret">IPN Secret Key</label>
              <SecretInput
                id="np_ipn_secret"
                placeholder="Enter NOWPayments IPN Secret"
                value={npIpnSecret}
                disabled={npBusy}
                onChange={(e) => { setNpIpnSecret(e.target.value); setNpError(''); }}
              />
            </div>
          </div>
          <Check id="np_sandbox" checked={npSandbox} onChange={setNpSandbox}>
            Sandbox mode (for testing with test coins)
          </Check>
          {npError && <p className="err" role="alert">{npError}</p>}
          <div className="hero-actions" style={{ marginTop: 0 }}>
            <button id="np-save-btn" type="submit" className="btn btn-blue" style={{ width: 'auto' }} disabled={npBusy}>
              {npBusy ? 'Saving…' : 'Save settings'}
            </button>
            {data.payments?.nowpayments?.hasApiKey || data.payments?.nowpayments?.hasIpnSecret ? (
              <button id="np-clear-btn" type="button" className="btn btn-ghost" style={{ width: 'auto' }} disabled={npBusy} onClick={clearNowPayments}>
                Clear / disable
              </button>
            ) : null}
          </div>
        </form>

        <form className="form" noValidate onSubmit={saveTmdb} style={{ borderTopWidth: '1px', paddingTop: '1.25rem', marginBottom: '1.5rem' }}>
          <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 className="label label-lg" style={{ margin: 0 }}>TMDB Catalogs API Key (Free)</h2>
            <span className={`badge ${data.tmdb?.configured ? 'badge-ok' : ''}`}>
              {data.tmdb?.configured ? 'Active' : 'Not configured'}
            </span>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Enables Germany Top, Bollywood/Hindi &amp; Urdu, Netflix, Prime Video, Disney+, and Apple TV+ catalogs for all users. Get a free key at{' '}
            <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noreferrer">themoviedb.org/settings/api</a>{' '}
            (supports both v3 API Key and v4 Read Access Token). Encrypted at rest with AES-256-GCM.
          </p>
          <div className="field-tight">
            <label className="label" htmlFor="tmdb_api_key">TMDB API Key or Read Access Token</label>
            <SecretInput
              id="tmdb_api_key"
              placeholder="Paste your free TMDB v3 key or v4 token"
              value={tmdbApiKey}
              disabled={tmdbBusy}
              onChange={(e) => { setTmdbApiKey(e.target.value); setTmdbError(''); }}
            />
          </div>
          {tmdbError && <p className="err" role="alert">{tmdbError}</p>}
          <div className="hero-actions" style={{ marginTop: 0 }}>
            <button id="tmdb-save-btn" type="submit" className="btn btn-blue" style={{ width: 'auto' }} disabled={tmdbBusy}>
              {tmdbBusy ? 'Saving…' : 'Save TMDB key'}
            </button>
            {data.tmdb?.hasApiKey ? (
              <button id="tmdb-clear-btn" type="button" className="btn btn-ghost" style={{ width: 'auto' }} disabled={tmdbBusy} onClick={clearTmdb}>
                Clear / disable
              </button>
            ) : null}
          </div>
        </form>

        <form className="form" noValidate onSubmit={saveIndexers} style={{ borderTopWidth: '1px', paddingTop: '1.25rem', marginBottom: '1.5rem' }}>
          <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
            <h2 className="label label-lg" style={{ margin: 0 }}>Usenet (Newznab) &amp; Private Trackers (Torznab / Prowlarr)</h2>
            <span className={`badge ${((data.indexers?.newznab?.length || 0) + (data.indexers?.torznab?.length || 0) + (data.indexers?.envNewznabCount || 0) + (data.indexers?.envTorznabCount || 0)) > 0 ? 'badge-ok' : ''}`}>
              {(data.indexers?.newznab?.length || 0) + (data.indexers?.torznab?.length || 0) + (data.indexers?.envNewznabCount || 0) + (data.indexers?.envTorznabCount || 0)} active
            </span>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Add stream-friendly Usenet indexers (e.g. altHUB, NZBFinder) for Usenet releases with TorBox Pro, or Prowlarr/Jackett Torznab endpoints for private trackers. Keys are encrypted at rest with AES-256-GCM and apply immediately without restarting.
          </p>

          <div className="field-tight">
            <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <span className="label">Newznab Indexers (Usenet — TorBox Pro)</span>
              <button type="button" className="btn btn-ghost" style={{ width: 'auto', height: '2rem', fontSize: '0.8rem' }} disabled={idxBusy || newznabRows.length >= 10} onClick={() => addIndexerRow(setNewznabRows)}>
                + Add Newznab
              </button>
            </div>
            {data.indexers?.envNewznabCount > 0 && (
              <p className="hint" style={{ margin: '0.2rem 0' }}>{data.indexers.envNewznabCount} Newznab endpoint(s) also loaded from server env (NEWZNAB_URLS).</p>
            )}
            {newznabRows.length === 0 ? (
              <p className="hint" style={{ margin: '0.25rem 0' }}>No Newznab indexers added yet.</p>
            ) : newznabRows.map((row, idx) => (
              <div key={`nzb-${idx}`} className="row row-stack-sm" style={{ gap: '0.5rem', alignItems: 'end', marginTop: '0.5rem' }}>
                <div className="field-tight" style={{ flex: '0 0 9rem' }}>
                  <label className="label" htmlFor={`nzb_name_${idx}`}>Name</label>
                  <input id={`nzb_name_${idx}`} className="input" placeholder="altHUB" value={row.name} disabled={idxBusy} onChange={(e) => updateIndexerRow(setNewznabRows, idx, 'name', e.target.value)} />
                </div>
                <div className="field-tight" style={{ flex: 2 }}>
                  <label className="label" htmlFor={`nzb_url_${idx}`}>API URL</label>
                  <input id={`nzb_url_${idx}`} className="input" type="url" placeholder="https://api.althub.co.za/api" value={row.url} disabled={idxBusy} onChange={(e) => updateIndexerRow(setNewznabRows, idx, 'url', e.target.value)} />
                </div>
                <div className="field-tight" style={{ flex: 1 }}>
                  <label className="label" htmlFor={`nzb_key_${idx}`}>API Key</label>
                  <SecretInput id={`nzb_key_${idx}`} placeholder="Indexer API key" value={row.apiKey} disabled={idxBusy} onChange={(e) => updateIndexerRow(setNewznabRows, idx, 'apiKey', e.target.value)} />
                </div>
                <button type="button" className="btn btn-ghost" style={{ width: 'auto' }} disabled={idxBusy} onClick={() => removeIndexerRow(setNewznabRows, idx)}>Remove</button>
              </div>
            ))}
          </div>

          <div className="field-tight" style={{ marginTop: '0.75rem' }}>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <span className="label">Torznab / Prowlarr Endpoints (Private Trackers)</span>
              <button type="button" className="btn btn-ghost" style={{ width: 'auto', height: '2rem', fontSize: '0.8rem' }} disabled={idxBusy || torznabRows.length >= 10} onClick={() => addIndexerRow(setTorznabRows)}>
                + Add Torznab
              </button>
            </div>
            {data.indexers?.envTorznabCount > 0 && (
              <p className="hint" style={{ margin: '0.2rem 0' }}>{data.indexers.envTorznabCount} Torznab endpoint(s) also loaded from server env (TORZNAB_URLS).</p>
            )}
            {torznabRows.length === 0 ? (
              <p className="hint" style={{ margin: '0.25rem 0' }}>No Torznab / Prowlarr endpoints added yet.</p>
            ) : torznabRows.map((row, idx) => (
              <div key={`tz-${idx}`} className="row row-stack-sm" style={{ gap: '0.5rem', alignItems: 'end', marginTop: '0.5rem' }}>
                <div className="field-tight" style={{ flex: '0 0 9rem' }}>
                  <label className="label" htmlFor={`tz_name_${idx}`}>Name</label>
                  <input id={`tz_name_${idx}`} className="input" placeholder="Prowlarr" value={row.name} disabled={idxBusy} onChange={(e) => updateIndexerRow(setTorznabRows, idx, 'name', e.target.value)} />
                </div>
                <div className="field-tight" style={{ flex: 2 }}>
                  <label className="label" htmlFor={`tz_url_${idx}`}>Torznab URL</label>
                  <input id={`tz_url_${idx}`} className="input" type="url" placeholder="http://prowlarr:9696/1/api" value={row.url} disabled={idxBusy} onChange={(e) => updateIndexerRow(setTorznabRows, idx, 'url', e.target.value)} />
                </div>
                <div className="field-tight" style={{ flex: 1 }}>
                  <label className="label" htmlFor={`tz_key_${idx}`}>API Key</label>
                  <SecretInput id={`tz_key_${idx}`} placeholder="Torznab API key" value={row.apiKey} disabled={idxBusy} onChange={(e) => updateIndexerRow(setTorznabRows, idx, 'apiKey', e.target.value)} />
                </div>
                <button type="button" className="btn btn-ghost" style={{ width: 'auto' }} disabled={idxBusy} onClick={() => removeIndexerRow(setTorznabRows, idx)}>Remove</button>
              </div>
            ))}
          </div>

          {idxError && <p className="err" role="alert">{idxError}</p>}
          <div className="hero-actions" style={{ marginTop: 0 }}>
            <button id="idx-save-btn" type="submit" className="btn btn-blue" style={{ width: 'auto' }} disabled={idxBusy}>
              {idxBusy ? 'Saving…' : 'Save indexers'}
            </button>
          </div>
        </form>

        <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
          <h2 className="label label-lg" style={{ margin: 0 }}>Users ({filteredUsers.length})</h2>
          <input type="search" className="input" style={{ maxWidth: '16rem', height: '2.2rem' }} aria-label="Filter users" placeholder="Filter users…" value={userSearch} onChange={(e) => setUserSearch(e.target.value)} />
        </div>
        <div className="table-wrap" style={{ margin: '0.5rem 0 1.5rem' }}>
          <table className="tbl">
            <thead><tr><th>Email</th><th>Plan</th><th>Status</th><th>Expires</th><th>API Key</th><th>Action</th></tr></thead>
            <tbody>
              {filteredUsers.length === 0 ? (
                <tr><td colSpan={6} className="hint">{data.users.length === 0 ? 'No registered users yet.' : 'No matching users.'}</td></tr>
              ) : filteredUsers.map((u) => (
                <tr key={u.id}>
                  <td>{u.email}</td>
                  <td>{u.plan || '—'}</td>
                  <td><span className={`badge ${u.status === 'active' ? 'badge-ok' : ''}`}>{u.status || 'inactive'}</span></td>
                  <td>{u.expiresAt ? new Date(u.expiresAt).toLocaleDateString() : u.plan === 'lifetime' ? 'Never' : '—'}</td>
                  <td><code>{u.keyPrefix || '—'}</code></td>
                  <td>
                    <div className="row" style={{ gap: '0.35rem' }}>
                      <button
                        type="button"
                        className={`btn ${confirmUserId === u.id ? 'btn-danger' : 'btn-ghost'}`}
                        style={{ height: '1.85rem', fontSize: '0.75rem', width: 'auto', padding: '0 0.55rem' }}
                        disabled={busyUserId === u.id}
                        onClick={() => toggleUserSub(u)}
                      >
                        {busyUserId === u.id
                          ? 'Updating…'
                          : confirmUserId === u.id
                            ? (u.status === 'active' ? 'Confirm revoke' : `Confirm (${u.plan || 'yearly'})`)
                            : (u.status === 'active' ? 'Revoke' : 'Activate')}
                      </button>
                      {confirmUserId === u.id && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ height: '1.85rem', fontSize: '0.75rem', width: 'auto', padding: '0 0.55rem' }}
                          onClick={() => setConfirmUserId(null)}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
          <h2 className="label label-lg" style={{ margin: 0 }}>Invite Codes ({filteredInvites.length})</h2>
          <input type="search" className="input" style={{ maxWidth: '16rem', height: '2.2rem' }} aria-label="Filter invite codes" placeholder="Filter codes…" value={inviteSearch} onChange={(e) => setInviteSearch(e.target.value)} />
        </div>
        <div className="table-wrap" style={{ marginTop: '0.5rem' }}>
          <table className="tbl">
            <thead><tr><th>Code</th><th>Plan</th><th>Days</th><th>Uses</th><th>Action</th></tr></thead>
            <tbody>
              {filteredInvites.length === 0 ? (
                <tr><td colSpan={5} className="hint">{data.invites.length === 0 ? 'No invite codes created yet.' : 'No matching invite codes.'}</td></tr>
              ) : filteredInvites.map((i) => (
                <tr key={i.code}>
                  <td><code>{i.code}</code></td>
                  <td>{i.plan}</td>
                  <td>{i.days ?? 'Lifetime'}</td>
                  <td>{i.uses} / {i.maxUses}</td>
                  <td><button type="button" className="btn btn-ghost" style={{ height: '1.85rem', fontSize: '0.75rem' }} onClick={() => copyCode(i.code)}>Copy</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

