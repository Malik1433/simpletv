import { useEffect, useState } from 'react';
import { api } from '../options.js';
import { SecretInput } from '../components/ui.jsx';

export function Account({ toast, unlockedKey, onUnlockKey }) {
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState(null);
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rawKey, setRawKey] = useState('');
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [pendingPlan, setPendingPlan] = useState(() => sessionStorage.getItem('dc_pending_plan') || '');
  const [error, setError] = useState('');
  const [fieldErr, setFieldErr] = useState({ email: '', password: '' });
  const [keyError, setKeyError] = useState('');
  const [redeemError, setRedeemError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePw, setDeletePw] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [privacyError, setPrivacyError] = useState('');
  const [configs, setConfigs] = useState([]);
  const [confirmRevokeId, setConfirmRevokeId] = useState(null);
  const [revokeBusyId, setRevokeBusyId] = useState(null);

  const loadConfigs = () => {
    api('GET', '/account/configs')
      .then((d) => setConfigs(Array.isArray(d?.configs) ? d.configs : []))
      .catch(() => setConfigs([]));
  };

  useEffect(() => {
    api('GET', '/auth/me')
      .then((d) => {
        if (d?.user) {
          setMe(d);
          loadConfigs();
        } else {
          setMe(null);
        }
      })
      .catch(() => setMe(null))
      .finally(() => setLoading(false));
  }, []);

  const submitAuth = async (e) => {
    e.preventDefault();
    setError('');
    setFieldErr({ email: '', password: '' });
    if (!email.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setFieldErr({ email: 'Enter a valid email address.', password: '' });
      document.getElementById('auth_email')?.focus();
      return;
    }
    if (!password) {
      setFieldErr({ email: '', password: 'Enter your password.' });
      document.getElementById('auth_pw')?.focus();
      return;
    }
    if (mode === 'register' && password.length < 8) {
      setFieldErr({ email: '', password: 'Password must be at least 8 characters.' });
      document.getElementById('auth_pw')?.focus();
      return;
    }
    setBusy(true);
    try {
      const data = await api('POST', mode === 'register' ? '/auth/register' : '/auth/login', { email: email.trim(), password });
      setMe(data);
      if (data.apiKey) setRawKey(data.apiKey);
      loadConfigs();
      toast(mode === 'register' ? 'Account created' : 'Signed in');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const editOwnedConfig = (id) => {
    sessionStorage.setItem('dc_edit_owned_id', id);
    window.location.hash = 'configure';
  };

  const revokeConfig = async (id) => {
    if (confirmRevokeId !== id) {
      setConfirmRevokeId(id);
      return;
    }
    setRevokeBusyId(id);
    try {
      await api('DELETE', `/account/configs/${id}`);
      setConfigs((list) => list.filter((c) => c.id !== id));
      setConfirmRevokeId(null);
      toast('Addon install revoked');
    } catch (err) {
      toast(err.message || 'Could not revoke install');
    } finally {
      setRevokeBusyId(null);
    }
  };

  const continuePending = async () => {
    if (!pendingPlan) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const res = await api('POST', '/billing/checkout', { plan: pendingPlan });
      sessionStorage.removeItem('dc_pending_plan');
      setPendingPlan('');
      if (res.url) window.location.href = res.url;
      else setNotice(res.message || 'Redeem an invite code below or contact admin to activate.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const rotateKey = async () => {
    if (!confirmRotate) return setConfirmRotate(true);
    setBusy(true);
    setKeyError('');
    try {
      const data = await api('POST', '/account/rotate-key', {});
      setRawKey(data.apiKey);
      setConfirmRotate(false);
      if (unlockedKey) {
        onUnlockKey?.(data.apiKey);
      }
      setMe((m) => (m ? { ...m, apiKeyPrefix: data.apiKeyPrefix } : m));
      toast('New API key generated');
    } catch (err) {
      setKeyError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const redeem = async (e) => {
    e.preventDefault();
    setBusy(true);
    setRedeemError('');
    try {
      const { subscription } = await api('POST', '/account/redeem', { code: inviteCode });
      setMe((m) => (m ? { ...m, subscription } : m));
      setInviteCode('');
      sessionStorage.removeItem('dc_pending_plan');
      setPendingPlan('');
      toast('Subscription activated');
    } catch (err) {
      setRedeemError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    await api('POST', '/auth/logout', {}).catch(() => {});
    onUnlockKey?.('');
    sessionStorage.removeItem('dc_draft_cfg');
    sessionStorage.removeItem('dc_pending_plan');
    sessionStorage.removeItem('dc_edit_owned_id');
    setMe(null);
    setRawKey('');
    setConfigs([]);
    toast('Signed out');
  };

  const copyKey = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('API key copied');
    } catch {
      toast('Copy failed — select manually');
    }
  };

  const copyKeyAndConfigure = async () => {
    if (!rawKey) return;
    onUnlockKey?.(rawKey);
    let copied = false;
    try {
      await navigator.clipboard.writeText(rawKey);
      copied = true;
    } catch { /* ignore */ }
    toast(copied ? 'Key copied & applied to Configure' : 'Applied to Configure — copy your key manually');
    window.location.hash = 'configure';
  };

  const exportData = async () => {
    setBusy(true);
    setPrivacyError('');
    try {
      const data = await api('GET', '/account/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'debridcore-account-export.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast('Account data downloaded');
    } catch (err) {
      setPrivacyError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const deleteAccount = async (e) => {
    e.preventDefault();
    setDeleteError('');
    if (!deletePw) {
      setDeleteError('Enter your current password to confirm deletion.');
      document.getElementById('delete_account_pw')?.focus();
      return;
    }
    setBusy(true);
    try {
      await api('DELETE', '/account', { password: deletePw });
      onUnlockKey?.('');
      sessionStorage.removeItem('dc_draft_cfg');
      sessionStorage.removeItem('dc_pending_plan');
      setMe(null);
      setRawKey('');
      setDeletePw('');
      setDeleteOpen(false);
      toast('Account deleted');
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="card card-narrow"><p className="hint" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: 0 }}><span className="spinner" aria-hidden="true" /> Loading account…</p></div>;

  if (!me) {
    return (
      <div className="card card-narrow">
        <div
          className="seg"
          role="tablist"
          aria-label="Authentication mode"
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const nextMode = mode === 'login' ? 'register' : 'login';
              setMode(nextMode);
              setError('');
              setFieldErr({ email: '', password: '' });
              requestAnimationFrame(() => document.getElementById(`tab-${nextMode}`)?.focus());
            }
          }}
        >
          <button
            id="tab-login"
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`seg-btn${mode === 'login' ? ' active' : ''}`}
            onClick={() => { setMode('login'); setError(''); setFieldErr({ email: '', password: '' }); }}
          >
            Sign in
          </button>
          <button
            id="tab-register"
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`seg-btn${mode === 'register' ? ' active' : ''}`}
            onClick={() => { setMode('register'); setError(''); setFieldErr({ email: '', password: '' }); }}
          >
            Create account
          </button>
        </div>
        <h1 className="card-title">{mode === 'register' ? 'Create your DebridCore account' : 'Sign in to DebridCore'}</h1>
        <p className="card-sub">
          {pendingPlan ? `Sign in or register to continue with the ${pendingPlan} plan.` : 'Manage your subscription and DebridCore API key.'}
        </p>
        <form className="form" noValidate onSubmit={submitAuth}>
          <div className="field">
            <label className="label" htmlFor="auth_email">Email</label>
            <input
              id="auth_email"
              type="email"
              className="input"
              autoComplete="email"
              aria-invalid={Boolean(fieldErr.email)}
              aria-describedby={fieldErr.email ? 'auth_email_err' : undefined}
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(''); setFieldErr((f) => ({ ...f, email: '' })); }}
              placeholder="you@example.com"
            />
            {fieldErr.email && <p id="auth_email_err" className="err" role="alert">{fieldErr.email}</p>}
          </div>
          <div className="field">
            <label className="label" htmlFor="auth_pw">Password</label>
            <SecretInput
              id="auth_pw"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              ariaInvalid={Boolean(fieldErr.password)}
              ariaDescribedBy={fieldErr.password ? 'auth_pw_err' : undefined}
              value={password}
              onChange={(e) => { setPassword(e.target.value); setError(''); setFieldErr((f) => ({ ...f, password: '' })); }}
              placeholder={mode === 'register' ? 'At least 8 characters' : 'Enter your password'}
            />
            {fieldErr.password ? (
              <p id="auth_pw_err" className="err" role="alert">{fieldErr.password}</p>
            ) : mode === 'register' ? (
              <span className="hint">At least 8 characters.</span>
            ) : null}
          </div>
          {error && <p className="err" role="alert">{error}</p>}
          <button id="auth-submit-btn" type="submit" className="btn" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'register' ? 'Create account' : 'Sign in'}
          </button>
        </form>
        {mode === 'login' && (
          <p className="hint" style={{ marginTop: '0.75rem' }}>
            Forgot your password? See the <a href="#faq">FAQ</a> or contact your server admin.
          </p>
        )}
      </div>
    );
  }

  const sub = me.subscription || {};
  return (
    <div className="page-wide">
      <div className="card card-account">
        <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
          <div>
            <h1 className="card-title" style={{ marginBottom: '0.2rem' }}>Account</h1>
            <p className="hint" style={{ margin: 0 }}>{me.user.email}</p>
          </div>
          <button type="button" className="btn btn-ghost" onClick={logout}>Sign out</button>
        </div>

        <div className="form">
          {pendingPlan && !sub.active && (
            <div className="notice" role="status">
              <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
                <span>Ready to activate your <b className="capitalize">{pendingPlan}</b> plan?</span>
                <div className="row" style={{ gap: '0.4rem' }}>
                  <button type="button" className="btn btn-blue" style={{ width: 'auto' }} disabled={busy} onClick={continuePending}>
                    Continue to {pendingPlan}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => { sessionStorage.removeItem('dc_pending_plan'); setPendingPlan(''); }}>Dismiss</button>
                </div>
              </div>
            </div>
          )}

          {notice && <div className="notice" role="status">{notice}</div>}
          {error && <p className="err" role="alert">{error}</p>}

          <div className="field">
            <div className="row-between">
              <h2 className="label label-lg" style={{ margin: 0 }}>Subscription</h2>
              <span className={`badge ${sub.active ? 'badge-ok' : ''}`}>
                {sub.active ? `Active · ${sub.plan}` : 'Inactive'}
              </span>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              {sub.active
                ? sub.expiresAt ? `Valid until ${new Date(sub.expiresAt).toLocaleDateString()}` : 'Lifetime access — never expires.'
                : 'No active subscription yet. Choose a plan or redeem an invite code below.'}
            </p>
            {!sub.active && (
              <div className="hero-actions">
                <a href="#pricing" className="btn btn-blue">View plans</a>
              </div>
            )}
          </div>

          <div className="field">
            <h2 className="label label-lg" style={{ margin: 0 }}>DebridCore API Key</h2>
            <p className="hint" style={{ margin: 0 }}>
              For security, the full key is only shown once when created or rotated. Rotating invalidates your previous key immediately.
            </p>
            {rawKey ? (
              <>
                <div className="key-box">
                  <code>{rawKey}</code>
                  <button type="button" className="btn btn-ghost" onClick={() => copyKey(rawKey)}>Copy</button>
                </div>
                <span className="hint" style={{ margin: 0 }}>Copy this key now — it won&apos;t be shown again after leaving this page.</span>
              </>
            ) : (
              <div className="key-box">
                <code>{me.apiKeyPrefix || 'No active key'}</code>
              </div>
            )}
            {keyError && <p className="err" role="alert">{keyError}</p>}
            <div className="hero-actions">
              <button id="rotate-key-btn" type="button" className={`btn ${confirmRotate ? 'btn-danger' : 'btn-ghost'}`} disabled={busy} onClick={rotateKey}>
                {confirmRotate ? 'Confirm rotate key' : 'Rotate API key'}
              </button>
              {confirmRotate && (
                <button type="button" className="btn btn-ghost" onClick={() => setConfirmRotate(false)}>Cancel</button>
              )}
              {sub.active && (rawKey ? (
                <button type="button" className="btn" onClick={copyKeyAndConfigure}>Copy key &amp; open Configure</button>
              ) : (
                <a href="#configure" className="btn">Configure addon</a>
              ))}
            </div>
          </div>

          <div className="field" style={{ borderTopWidth: '1px', paddingTop: '1rem' }}>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <h2 className="label label-lg" style={{ margin: 0 }}>My Installed Addons (Live Edit)</h2>
              <span className="badge">{configs.length}</span>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              Edit your filters, languages, catalogs, or BYO Usenet indexers here and Stremio / DebridXtream updates automatically — no reinstall needed.
            </p>
            {configs.length === 0 ? (
              <p className="hint" style={{ margin: 0 }}>No saved installs yet. Create one in <a href="#configure">Configure</a>.</p>
            ) : (
              <div className="form" style={{ gap: '0.5rem' }}>
                {configs.map((c) => (
                  <div key={c.id} className="key-box" style={{ flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                      <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
                        <code style={{ fontWeight: 600 }}>{(c.provider || 'addon').toUpperCase()}</code>
                        {c.disableUncached && <span className="badge badge-ok">Cached only</span>}
                        {c.userNewznabCount > 0 && <span className="badge">{c.userNewznabCount} BYO NZB</span>}
                        {c.enableDiscoveryCatalogs && <span className="badge">Catalogs</span>}
                        {c.tmdbCatalogsCount > 0 && <span className="badge">+{c.tmdbCatalogsCount} TMDB</span>}
                      </div>
                      <span className="hint" style={{ margin: 0 }}>
                        {c.preferredLang?.length ? c.preferredLang.slice(0, 4).join(', ') : 'Default languages'} · Updated {new Date(c.updatedAt).toLocaleDateString()}
                      </span>
                    </div>
                    <div className="row" style={{ gap: '0.35rem', flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-blue" style={{ width: 'auto', height: '2rem', fontSize: '0.8rem' }} onClick={() => editOwnedConfig(c.id)}>
                        Edit live
                      </button>
                      <button type="button" className="btn btn-ghost" style={{ width: 'auto', height: '2rem', fontSize: '0.8rem' }} onClick={() => copyKey(c.manifestUrl)}>
                        Copy link
                      </button>
                      <button
                        type="button"
                        className={`btn ${confirmRevokeId === c.id ? 'btn-danger' : 'btn-ghost'}`}
                        style={{ width: 'auto', height: '2rem', fontSize: '0.8rem' }}
                        disabled={revokeBusyId === c.id}
                        onClick={() => revokeConfig(c.id)}
                      >
                        {revokeBusyId === c.id ? 'Revoking…' : confirmRevokeId === c.id ? 'Confirm revoke' : 'Revoke'}
                      </button>
                      {confirmRevokeId === c.id && (
                        <button type="button" className="btn btn-ghost" style={{ width: 'auto', height: '2rem', fontSize: '0.8rem' }} onClick={() => setConfirmRevokeId(null)}>
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <form className="field" onSubmit={redeem}>
            <label className="label" htmlFor="invite_code">Redeem invite or gift code</label>
            <div className="row row-stack-sm">
              <input id="invite_code" className="input" aria-invalid={Boolean(redeemError)} aria-describedby={redeemError ? 'redeem_err' : undefined} value={inviteCode} onChange={(e) => { setInviteCode(e.target.value); setRedeemError(''); }} placeholder="DC-XXXXXXXX" />
              <button type="submit" className="btn" style={{ width: 'auto' }} disabled={!inviteCode.trim() || busy}>Redeem</button>
            </div>
            {redeemError && <p id="redeem_err" className="err" role="alert">{redeemError}</p>}
          </form>

          <div className="field" style={{ borderTopWidth: '1px', paddingTop: '1rem' }}>
            <h2 className="label label-lg" style={{ margin: 0 }}>Privacy &amp; Account Data</h2>
            <p className="hint" style={{ margin: 0 }}>
              Download a JSON copy of your account record, or permanently delete your account, sessions, subscription, and API keys.
            </p>
            {privacyError && <p className="err" role="alert">{privacyError}</p>}
            <div className="hero-actions">
              <button id="export-data-btn" type="button" className="btn btn-ghost" disabled={busy} onClick={exportData}>
                Download my data
              </button>
              <button
                id="toggle-delete-account-btn"
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => { setDeleteOpen((o) => !o); setDeleteError(''); setDeletePw(''); }}
              >
                {deleteOpen ? 'Cancel deletion' : 'Delete account'}
              </button>
            </div>
            {deleteOpen && (
              <form className="field" onSubmit={deleteAccount} style={{ marginTop: '0.5rem' }}>
                <label className="label" htmlFor="delete_account_pw">Confirm your current password to delete permanently</label>
                <div className="row row-stack-sm">
                  <div style={{ flex: 1 }}>
                    <SecretInput
                      id="delete_account_pw"
                      placeholder="Current password"
                      autoComplete="current-password"
                      value={deletePw}
                      ariaInvalid={Boolean(deleteError)}
                      ariaDescribedBy={deleteError ? 'delete_account_err' : undefined}
                      onChange={(e) => { setDeletePw(e.target.value); setDeleteError(''); }}
                    />
                  </div>
                  <button id="confirm-delete-account-btn" type="submit" className="btn btn-danger" style={{ width: 'auto' }} disabled={busy || !deletePw}>
                    Delete permanently
                  </button>
                </div>
                {deleteError && <p id="delete_account_err" className="err" role="alert">{deleteError}</p>}
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

