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

  const safeJson = (res) => res.json().catch(() => ({}));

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

