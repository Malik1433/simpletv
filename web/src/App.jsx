import { useEffect, useMemo, useRef, useState } from 'react';
import { PRESETS, FORMATTER_PRESETS, presetById } from './presets.js';
import {
  PROVIDERS, RESOLUTIONS, QUALITIES, DEFAULT_EXCLUDED, LANGUAGES,
  ENCODES, VIDEO_TAGS, AUDIO_FORMATS, SORT_KEYS, SORT_LABELS, TEMPLATE_FIELDS,
  configFromLocation, storedIdFromLocation, api,
} from './options.js';

const CACHE_CHECK_PROVIDERS = new Set(['torbox', 'premiumize', 'easydebrid', 'offcloud']);

function isValidRegex(pattern) {
  if (!pattern.trim()) return true;
  try {
    new RegExp(pattern.trim(), 'i');
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------ small UI bits ------------------------------ */

function Switch({ id, checked, onChange }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      className="switch"
      onClick={() => onChange(!checked)}
    />
  );
}

function Check({ id, checked, onChange, children, className = '' }) {
  return (
    <label className="check-label" htmlFor={id}>
      <input id={id} type="checkbox" className="check" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className={className}>{children}</span>
    </label>
  );
}

function useTheme() {
  const [mode, setMode] = useState(() => localStorage.getItem('mode-watcher-mode') || 'system');
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const isDark = mode === 'dark' || (mode === 'system' && systemDark);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    localStorage.setItem('mode-watcher-mode', mode);
  }, [mode, isDark]);

  return { isDark, toggle: () => setMode(isDark ? 'light' : 'dark') };
}

const Icon = {
  sun: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2m-7.07-2.93 1.41-1.41M17.66 6.34l1.41-1.41M2 12h2m16 0h2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41" /></svg>,
  moon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg>,
  puzzle: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19.44 12.06a2 2 0 1 1-2.88-2.77l.37-.37L14.5 6.5l-.37.37a2 2 0 1 1-2.77-2.88L13 2.35 11.65 1 9.5 3.15 7.06 5.6l2.44 2.44a2 2 0 1 1-2.88 2.77L4.18 8.38 1 11.56l2.44 2.44a2 2 0 1 1 2.88 2.77L8.76 19.2l3.18-3.18 2.44 2.44a2 2 0 1 1 2.77 2.88L19.6 23l3.4-3.4-2.44-2.44a2 2 0 1 1 2.88-2.77" /></svg>,
  book: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" /></svg>,
  help: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01" /></svg>,
  github: <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 .5a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.2-3.1-.1-.4-.5-1.6.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0C17.3 4.7 18.3 5 18.3 5c.7 1.6.2 2.8.1 3.2.8.8 1.2 1.9 1.2 3.1 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .5Z" /></svg>,
  eye: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>,
  user: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>,
  card: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect width="20" height="14" x="2" y="5" rx="2" /><line x1="2" x2="22" y1="10" y2="10" /></svg>,
  menu: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="4" x2="20" y1="6" y2="6" /><line x1="4" x2="20" y1="12" y2="12" /><line x1="4" x2="20" y1="18" y2="18" /></svg>,
  close: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18M6 6l12 12" /></svg>,
  shield: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /></svg>,
  arrowUp: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m18 15-6-6-6 6" /></svg>,
  arrowDown: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>,
  grip: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" /></svg>,
};

function SecretInput({ id, value, onChange, placeholder, autoComplete = 'off', minLength, required, disabled, ariaInvalid, ariaDescribedBy, ariaLabel }) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-wrap">
      <input
        id={id}
        className="input"
        type={show ? 'text' : 'password'}
        autoComplete={autoComplete}
        spellCheck="false"
        minLength={minLength}
        required={required}
        disabled={disabled}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
      />
      <button
        type="button"
        className="icon-btn peek"
        aria-label={show ? 'Hide value' : 'Show value'}
        disabled={disabled}
        onClick={() => setShow((s) => !s)}
      >
        {Icon.eye}
      </button>
    </div>
  );
}

/* ------------------------------ configure form ----------------------------- */

function Unlock({ id, onUnlock }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="card card-narrow">
      <h1 className="card-title">Edit your DebridCore install</h1>
      <p className="card-sub">Enter the edit password you chose when you created this install.</p>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            const { config, manifestUrl } = await api('POST', `/config/${id}/read`, { editPassword: password });
            onUnlock({ config, editPassword: password, manifestUrl });
          } catch (err) {
            setError(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label className="label" htmlFor="unlock_pw">Edit password</label>
          <SecretInput id="unlock_pw" autoComplete="current-password" ariaInvalid={Boolean(error)} ariaDescribedBy={error ? 'unlock_err' : undefined} value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <p id="unlock_err" className="err" role="alert">{error}</p>}
        <button id="unlock-btn" type="submit" className="btn" disabled={!password || busy}>{busy ? 'Opening…' : 'Open settings'}</button>
      </form>
      <p className="hint" style={{ marginTop: '1rem' }}>
        No password? <a href="/configure">Make a new install</a> instead.
      </p>
    </div>
  );
}

function AccessGate({ me, onUnlockWithKey }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const signedIn = Boolean(me?.user);

  const verifyKey = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', '/account/verify-key', { debridcoreKey: key.trim() });
      sessionStorage.setItem('dc_unlocked_key', key.trim());
      onUnlockWithKey(key.trim());
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="workspace">
      <div className="card">
        <h1 className="card-title">{signedIn ? 'Active subscription required' : 'Sign in to configure DebridCore'}</h1>
        <p className="card-sub">
          {signedIn
            ? `Signed in as ${me.user.email}, but your subscription is inactive. Choose a plan or redeem an invite code to unlock the configurator.`
            : 'Create an account or sign in with an active subscription to generate your encrypted Stremio addon link.'}
        </p>
        <div className="form">
          <div className="hero-actions" style={{ marginTop: 0 }}>
            {signedIn ? (
              <>
                <a href="#pricing" className="btn btn-blue">Choose a plan</a>
                <a href="#account" className="btn btn-ghost">Redeem invite code</a>
              </>
            ) : (
              <>
                <a href="#account" className="btn">Sign in / Create account</a>
                <a href="#pricing" className="btn btn-ghost">View plans</a>
              </>
            )}
          </div>

          <form className="field" onSubmit={verifyKey} style={{ borderTopWidth: '1px', paddingTop: '1rem' }}>
            <label className="label" htmlFor="gate_dc_key">Or unlock with a DebridCore API Key</label>
            <div className="row row-stack-sm">
              <div style={{ flex: 1 }}>
                <SecretInput
                  id="gate_dc_key"
                  ariaInvalid={Boolean(error)}
                  ariaDescribedBy={error ? 'gate_err' : undefined}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder="dc_live_..."
                />
              </div>
              <button id="gate-unlock-btn" type="submit" className="btn btn-blue" style={{ width: 'auto' }} disabled={!key.trim() || busy}>
                {busy ? 'Checking…' : 'Unlock'}
              </button>
            </div>
            <span className="hint">Your DebridCore API key comes from your <a href="#account">Account</a> page once subscribed. Already have an install link? <a href="#guide">Edit it in Install guide</a>.</span>
            {error && <p id="gate_err" className="err" role="alert">{error}</p>}
          </form>
        </div>
      </div>

      <aside className="card summary-panel" aria-label="What is included">
        <h2 className="label label-lg" style={{ margin: 0 }}>What you get in Configure</h2>
        <ul className="summary-list">
          <li className="summary-row"><span className="summary-k">Debrid providers</span><span className="summary-v">Real-Debrid, TorBox +3</span></li>
          <li className="summary-row"><span className="summary-k">Quick presets</span><span className="summary-v">Hindi, Urdu, Instant, 4K</span></li>
          <li className="summary-row"><span className="summary-k">Clients</span><span className="summary-v">Stremio, Nuvio, Chillio</span></li>
          <li className="summary-row"><span className="summary-k">Key security</span><span className="summary-v">Encrypted on server</span></li>
        </ul>
        <div className="preview">
          <span className="label">Sample Stremio output</span>
          <div className="preview-row">
            <pre className="preview-name">{'DebridCore\n[TB ⚡] 4K'}</pre>
            <pre className="preview-title">{'Movie.2025.2160p.WEB-DL.HEVC\n💾 8.4 GB  👤 142\n🇮🇳 Hindi · 🇬🇧 English'}</pre>
          </div>
        </div>
      </aside>
    </div>
  );
}

function ConfigurePage({ toast }) {
  const storedId = useMemo(() => storedIdFromLocation(), []);
  const [info, setInfo] = useState(null);
  const [me, setMe] = useState(null);
  const [unlocked, setUnlocked] = useState(null);
  const [keyUnlocked, setKeyUnlocked] = useState(() => sessionStorage.getItem('dc_unlocked_key') || '');

  useEffect(() => {
    api('GET', '/info').then(setInfo).catch(() => setInfo({}));
    api('GET', '/auth/me').then(setMe).catch(() => setMe({}));
  }, []);

  if (storedId && !unlocked) return <Unlock id={storedId} onUnlock={setUnlocked} />;
  if (!storedId && (info === null || me === null)) {
    return <div className="card card-narrow"><p className="hint" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: 0 }}><span className="spinner" aria-hidden="true" /> Loading configurator…</p></div>;
  }
  const hasActiveAccount = Boolean(me?.subscription?.active);
  if (!storedId && info?.subscriptionRequired && !hasActiveAccount && !keyUnlocked && !info?.accessCodeRequired) {
    return <AccessGate me={me} onUnlockWithKey={setKeyUnlocked} />;
  }

  let draft = null;
  if (!storedId) {
    try { draft = JSON.parse(sessionStorage.getItem('dc_draft_cfg') || 'null'); } catch { draft = null; }
  }

  return (
    <Configure
      key={unlocked ? 'edit' : keyUnlocked || 'new'}
      toast={toast}
      info={info || {}}
      me={me || {}}
      initialKey={keyUnlocked}
      storedId={unlocked ? storedId : null}
      editPassword={unlocked?.editPassword || ''}
      initialManifestUrl={unlocked?.manifestUrl || ''}
      initial={unlocked?.config || configFromLocation() || draft || {}}
    />
  );
}

function Configure({ toast, info, me, initialKey = '', storedId, editPassword: unlockedPassword, initialManifestUrl = '', initial }) {
  const editing = Boolean(storedId);
  const [accessCode, setAccessCode] = useState('');
  const [debridcoreKey, setDebridcoreKey] = useState(initialKey);
  const [editPassword, setEditPassword] = useState('');
  const [install, setInstall] = useState(() => (initialManifestUrl ? { sig: 'initial', url: initialManifestUrl } : null));
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [langSearch, setLangSearch] = useState('');
  const [customized, setCustomized] = useState(() => Boolean(storedId && !initial.preset));
  const [activeTemplate, setActiveTemplate] = useState('titleTemplate');
  const nameTplRef = useRef(null);
  const titleTplRef = useRef(null);
  const importFileRef = useRef(null);

  const [provider, setProvider] = useState(initial.provider || '');
  const [providerKey, setProviderKey] = useState(initial.providerKey || '');
  const [includeAioInstant, setIncludeAioInstant] = useState(initial.includeAioInstant === true);
  const [verifyTracks, setVerifyTracks] = useState(initial.verifyTracks === true);
  const [disableUncached, setDisableUncached] = useState(Boolean(initial.disableUncached));
  const [langFirst, setLangFirst] = useState(Boolean(initial.langFirst));
  const [hideLineAudio, setHideLineAudio] = useState(Boolean(initial.hideLineAudio));
  const [maxSize, setMaxSize] = useState(initial.maxSize ? String(initial.maxSize) : '');
  const [maxReturn, setMaxReturn] = useState(initial.maxReturnPerQuality ? String(initial.maxReturnPerQuality) : '');

  const [resOrder, setResOrder] = useState(() => {
    const saved = Array.isArray(initial.resolutions) ? initial.resolutions.filter((r) => RESOLUTIONS.includes(r)) : [];
    return [...saved, ...RESOLUTIONS.filter((r) => !saved.includes(r))];
  });
  const [resOn, setResOn] = useState(() => {
    const saved = Array.isArray(initial.resolutions) ? initial.resolutions : RESOLUTIONS;
    return Object.fromEntries(RESOLUTIONS.map((r) => [r, saved.includes(r)]));
  });
  const [excluded, setExcluded] = useState(() => {
    const saved = Array.isArray(initial.excludedQualities) ? initial.excludedQualities : DEFAULT_EXCLUDED;
    return Object.fromEntries(QUALITIES.map((q) => [q, saved.includes(q)]));
  });
  const [langs, setLangs] = useState(() => {
    const saved = Array.isArray(initial.preferredLang) ? initial.preferredLang : [];
    return Object.fromEntries(Object.keys(LANGUAGES).map((l) => [l, saved.includes(l)]));
  });
  const [langPriority, setLangPriority] = useState(() => (Array.isArray(initial.preferredLang) ? initial.preferredLang : []));

  const [adv, setAdv] = useState(() => ({
    includeKeywords: (initial.includeKeywords || []).join(', '),
    excludeKeywords: (initial.excludeKeywords || []).join(', '),
    requireRegex: initial.requireRegex || '',
    excludeRegex: initial.excludeRegex || '',
    minSeeders: initial.minSeeders ? String(initial.minSeeders) : '',
    minSize: initial.minSize ? String(initial.minSize) : '',
    maxSizeEpisode: initial.maxSizeEpisode ? String(initial.maxSizeEpisode) : '',
    maxTotalResults: initial.maxTotalResults ? String(initial.maxTotalResults) : '',
    excludeEncodes: initial.excludeEncodes || [],
    excludeTags: initial.excludeTags || [],
    excludeAudio: initial.excludeAudio || [],
    exclude3D: Boolean(initial.exclude3D),
    excludePacks: Boolean(initial.excludePacks),
    excludeUnknownSize: Boolean(initial.excludeUnknownSize),
    dedupeMode: initial.dedupeMode || 'smart',
    proxyType: initial.proxyType || '',
    proxyUrl: initial.proxyUrl || '',
    proxyPassword: initial.proxyPassword || '',
    useStremThruCache: initial.useStremThruCache === undefined ? !editing : Boolean(initial.useStremThruCache),
    enableCatalog: Boolean(initial.enableCatalog),
    sortOrder: initial.sortOrder || [],
    nameTemplate: initial.nameTemplate || '',
    titleTemplate: initial.titleTemplate || '',
    addons: (initial.addons || []).join('\n'),
  }));
  const [extras, setExtras] = useState(() => [0, 1].map((i) => ({ provider: initial.extraProviders?.[i]?.provider || '', providerKey: initial.extraProviders?.[i]?.providerKey || '' })));
  const [preset, setPreset] = useState(initial.preset && presetById(initial.preset) ? initial.preset : '');
  const [presetUndo, setPresetUndo] = useState(null);
  const [advanced, setAdvanced] = useState(Boolean(storedId) && !initial.preset);

  const setExtra = (i, k) => (v) => setExtras((list) => list.map((e, j) => (j === i ? { ...e, [k]: v } : e)));
  const setA = (k) => (v) => {
    setPresetUndo(null);
    setCustomized(true);
    setAdv((s) => ({ ...s, [k]: v }));
  };

  // Live preview of the stream text templates.
  const [preview, setPreview] = useState(null);
  const [previewStatus, setPreviewStatus] = useState('idle');
  useEffect(() => {
    if (!adv.nameTemplate && !adv.titleTemplate) {
      setPreviewStatus('idle');
      return undefined;
    }
    setPreviewStatus('loading');
    const timer = setTimeout(() => {
      api('POST', '/preview', { nameTemplate: adv.nameTemplate, titleTemplate: adv.titleTemplate })
        .then((r) => { setPreview(r.streams); setPreviewStatus('idle'); })
        .catch(() => { setPreview(null); setPreviewStatus('error'); });
    }, 400);
    return () => clearTimeout(timer);
  }, [adv.nameTemplate, adv.titleTemplate]);

  const toggleIn = (k, item) => (on) => {
    setPresetUndo(null);
    setCustomized(true);
    setAdv((s) => ({ ...s, [k]: on ? [...s[k], item] : s[k].filter((x) => x !== item) }));
  };
  const moveSort = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= adv.sortOrder.length) return;
    setPreset('');
    setPresetUndo(null);
    setCustomized(true);
    setAdv((s) => {
      const next = [...s.sortOrder];
      [next[i], next[j]] = [next[j], next[i]];
      return { ...s, sortOrder: next };
    });
    if (j === 0 || j === adv.sortOrder.length - 1) {
      requestAnimationFrame(() => document.getElementById(`sort_${d < 0 ? 'down' : 'up'}_${j}`)?.focus());
    }
  };

  const resetDefaults = () => {
    setPresetUndo({
      label: 'Defaults restored',
      preset,
      customized,
      adv,
      disableUncached,
      verifyTracks,
      includeAioInstant,
      langFirst,
      hideLineAudio,
      maxSize,
      maxReturn,
      resOrder,
      resOn,
      excluded,
      langs,
      langPriority,
    });
    setPreset('');
    setCustomized(false);
    setDisableUncached(false);
    setVerifyTracks(false);
    setIncludeAioInstant(false);
    setLangFirst(false);
    setHideLineAudio(false);
    setMaxSize('');
    setMaxReturn('');
    setResOrder(RESOLUTIONS);
    setResOn(Object.fromEntries(RESOLUTIONS.map((r) => [r, true])));
    setExcluded(Object.fromEntries(QUALITIES.map((q) => [q, DEFAULT_EXCLUDED.includes(q)])));
    setLangs(Object.fromEntries(Object.keys(LANGUAGES).map((l) => [l, false])));
    setLangPriority([]);
    setAdv({
      includeKeywords: '',
      excludeKeywords: '',
      requireRegex: '',
      excludeRegex: '',
      minSeeders: '',
      minSize: '',
      maxSizeEpisode: '',
      maxTotalResults: '',
      excludeEncodes: [],
      excludeTags: [],
      excludeAudio: [],
      exclude3D: false,
      excludePacks: false,
      excludeUnknownSize: false,
      dedupeMode: 'smart',
      proxyType: '',
      proxyUrl: '',
      proxyPassword: '',
      useStremThruCache: false,
      enableCatalog: false,
      sortOrder: [],
      nameTemplate: '',
      titleTemplate: '',
      addons: '',
    });
  };

  const applyPreset = (id) => {
    const p = presetById(id);
    if (!p) return;
    const hasCustomWork = customized || Boolean(preset) || Boolean(
      adv.includeKeywords || adv.excludeKeywords || adv.requireRegex || adv.excludeRegex
      || adv.minSeeders || adv.minSize || adv.maxSizeEpisode || adv.maxTotalResults
      || adv.excludeEncodes.length || adv.excludeTags.length || adv.excludeAudio.length
      || adv.exclude3D || adv.excludePacks || adv.excludeUnknownSize || adv.proxyType
      || adv.nameTemplate || adv.titleTemplate || adv.addons,
    );
    if (hasCustomWork) {
      setPresetUndo({
        label: 'Preset applied',
        preset,
        customized,
        adv,
        disableUncached,
        verifyTracks,
        includeAioInstant,
        langFirst,
        hideLineAudio,
        maxSize,
        maxReturn,
        resOrder,
        resOn,
        excluded,
        langs,
        langPriority,
      });
    } else {
      setPresetUndo(null);
    }
    const s = p.settings;
    setPreset(id);
    setCustomized(false);
    setAdv((prev) => ({
      ...prev,
      includeKeywords: '',
      excludeKeywords: '',
      requireRegex: '',
      excludeRegex: '',
      minSeeders: '',
      minSize: '',
      maxSizeEpisode: '',
      maxTotalResults: '',
      excludeEncodes: [],
      excludeTags: [],
      excludeAudio: [],
      exclude3D: false,
      excludePacks: false,
      excludeUnknownSize: false,
      dedupeMode: 'smart',
      sortOrder: s.sortOrder || [],
      nameTemplate: '',
      titleTemplate: '',
      addons: '',
    }));
    setDisableUncached(s.disableUncached);
    setVerifyTracks(false);
    setIncludeAioInstant(false);
    setLangFirst(s.langFirst);
    setHideLineAudio(s.hideLineAudio);
    setMaxSize(s.maxSize ? String(s.maxSize) : '');
    setMaxReturn(s.maxReturnPerQuality ? String(s.maxReturnPerQuality) : '');
    setResOrder([...s.resolutions, ...RESOLUTIONS.filter((r) => !s.resolutions.includes(r))]);
    setResOn(Object.fromEntries(RESOLUTIONS.map((r) => [r, s.resolutions.includes(r)])));
    setExcluded(Object.fromEntries(QUALITIES.map((q) => [q, s.excludedQualities.includes(q)])));
    setLangs(Object.fromEntries(Object.keys(LANGUAGES).map((l) => [l, s.preferredLang.includes(l)])));
    setLangPriority(s.preferredLang);
  };

  const undoPreset = () => {
    if (!presetUndo) return;
    setPreset(presetUndo.preset);
    setCustomized(presetUndo.customized);
    setAdv(presetUndo.adv);
    setDisableUncached(presetUndo.disableUncached);
    setVerifyTracks(Boolean(presetUndo.verifyTracks));
    setIncludeAioInstant(Boolean(presetUndo.includeAioInstant));
    setLangFirst(presetUndo.langFirst);
    setHideLineAudio(presetUndo.hideLineAudio);
    setMaxSize(presetUndo.maxSize);
    setMaxReturn(presetUndo.maxReturn);
    setResOrder(presetUndo.resOrder);
    setResOn(presetUndo.resOn);
    setExcluded(presetUndo.excluded);
    setLangs(presetUndo.langs);
    setLangPriority(presetUndo.langPriority);
    setPresetUndo(null);
  };

  const custom = (setter) => (v) => {
    setPreset('');
    setPresetUndo(null);
    setCustomized(true);
    setter(v);
  };

  const [dragFrom, setDragFrom] = useState(null);
  const [dragOver, setDragOver] = useState(null);

  const move = (from, to) => {
    if (from === null || to < 0 || to >= resOrder.length || from === to) return;
    const next = [...resOrder];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setResOrder(next);
    setPreset('');
    setPresetUndo(null);
    setCustomized(true);
    if (to === 0 || to === resOrder.length - 1) {
      requestAnimationFrame(() => document.getElementById(`res_${to === 0 ? 'down' : 'up'}_${to}`)?.focus());
    }
  };

  const insertToken = (field) => {
    const key = activeTemplate;
    const el = key === 'nameTemplate' ? nameTplRef.current : titleTplRef.current;
    const cur = adv[key] || '';
    const token = `{${field}}`;
    const start = el && typeof el.selectionStart === 'number' ? el.selectionStart : cur.length;
    const end = el && typeof el.selectionEnd === 'number' ? el.selectionEnd : cur.length;
    const next = cur.slice(0, start) + token + cur.slice(end);
    setA(key)(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const selectedLangs = [...langPriority.filter((l) => langs[l]), ...Object.keys(langs).filter((l) => langs[l] && !langPriority.includes(l))];
  const toggleLang = (l, checked) => {
    custom(setLangs)((s) => ({ ...s, [l]: checked }));
    setLangPriority((p) => (checked ? (p.includes(l) ? p : [...p, l]) : p.filter((x) => x !== l)));
  };
  const moveLang = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= selectedLangs.length) return;
    const next = [...selectedLangs];
    [next[i], next[j]] = [next[j], next[i]];
    setLangPriority(next);
    setPreset('');
    setPresetUndo(null);
    setCustomized(true);
    if (j === 0 || j === selectedLangs.length - 1) {
      requestAnimationFrame(() => document.getElementById(`lang_${d < 0 ? 'down' : 'up'}_${j}`)?.focus());
    }
  };
  const filteredLangs = useMemo(() => {
    const q = langSearch.trim().toLowerCase();
    return Object.keys(LANGUAGES).filter((l) => !q || l.includes(q));
  }, [langSearch]);

  const providerInfo = PROVIDERS.find((p) => p.value === provider);

  const isP2P = provider === 'p2p';

  const config = useMemo(
    () => ({
      provider,
      providerKey: isP2P ? '' : providerKey.trim(),
      disableUncached,
      verifyTracks,
      includeAioInstant: provider === 'torbox' && includeAioInstant,
      maxSize,
      maxSizeEpisode: adv.maxSizeEpisode,
      maxReturnPerQuality: maxReturn,
      maxTotalResults: adv.maxTotalResults,
      resolutions: resOrder.filter((r) => resOn[r]),
      excludedQualities: QUALITIES.filter((q) => excluded[q]),
      preferredLang: selectedLangs,
      langFirst,
      hideLineAudio,
      ...(preset ? { preset } : {}),
      includeKeywords: adv.includeKeywords.split(',').map((x) => x.trim()).filter(Boolean),
      excludeKeywords: adv.excludeKeywords.split(',').map((x) => x.trim()).filter(Boolean),
      requireRegex: adv.requireRegex.trim(),
      excludeRegex: adv.excludeRegex.trim(),
      minSeeders: adv.minSeeders,
      minSize: adv.minSize,
      excludeEncodes: adv.excludeEncodes,
      excludeTags: adv.excludeTags,
      excludeAudio: adv.excludeAudio,
      exclude3D: adv.exclude3D,
      excludePacks: adv.excludePacks,
      excludeUnknownSize: adv.excludeUnknownSize,
      dedupeMode: adv.dedupeMode,
      proxyType: adv.proxyType,
      proxyUrl: adv.proxyUrl.trim(),
      proxyPassword: adv.proxyPassword,
      useStremThruCache: !isP2P && adv.useStremThruCache,
      enableCatalog: !isP2P && adv.enableCatalog,
      sortOrder: adv.sortOrder,
      nameTemplate: adv.nameTemplate,
      titleTemplate: adv.titleTemplate,
      addons: adv.addons.split('\n').map((x) => x.trim()).filter(Boolean),
      extraProviders: isP2P ? [] : extras.filter((e) => e.provider && e.provider !== 'p2p' && e.providerKey.trim()).map((e) => ({ provider: e.provider, providerKey: e.providerKey.trim() })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider, isP2P, providerKey, disableUncached, verifyTracks, includeAioInstant, maxSize, maxReturn, resOrder, resOn, excluded, langs, langPriority, langFirst, hideLineAudio, preset, adv, extras],
  );

  const applyFormatterPreset = (fp) => {
    setPreset('');
    setPresetUndo(null);
    setCustomized(true);
    setAdv((s) => ({ ...s, nameTemplate: fp.nameTemplate, titleTemplate: fp.titleTemplate }));
  };

  const exportConfigJson = () => {
    const safe = { ...config };
    delete safe.providerKey;
    delete safe.proxyPassword;
    delete safe.extraProviders;
    const blob = new Blob([JSON.stringify(safe, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'debridcore-config.json';
    a.click();
    URL.revokeObjectURL(url);
    toast('Config JSON exported (keys excluded)');
  };

  const importConfigJson = (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid JSON');
        if (parsed.provider && PROVIDERS.some((p) => p.value === parsed.provider)) setProvider(parsed.provider);
        if (typeof parsed.disableUncached === 'boolean') setDisableUncached(parsed.disableUncached);
        if (typeof parsed.langFirst === 'boolean') setLangFirst(parsed.langFirst);
        if (typeof parsed.hideLineAudio === 'boolean') setHideLineAudio(parsed.hideLineAudio);
        if (parsed.maxSize !== undefined) setMaxSize(parsed.maxSize ? String(parsed.maxSize) : '');
        if (parsed.maxReturnPerQuality !== undefined) setMaxReturn(parsed.maxReturnPerQuality ? String(parsed.maxReturnPerQuality) : '');
        if (Array.isArray(parsed.resolutions)) {
          const validRes = parsed.resolutions.filter((r) => RESOLUTIONS.includes(r));
          setResOrder([...validRes, ...RESOLUTIONS.filter((r) => !validRes.includes(r))]);
          setResOn(Object.fromEntries(RESOLUTIONS.map((r) => [r, validRes.includes(r)])));
        }
        if (Array.isArray(parsed.excludedQualities)) {
          setExcluded(Object.fromEntries(QUALITIES.map((q) => [q, parsed.excludedQualities.includes(q)])));
        }
        if (Array.isArray(parsed.preferredLang)) {
          setLangs(Object.fromEntries(Object.keys(LANGUAGES).map((l) => [l, parsed.preferredLang.includes(l)])));
          setLangPriority(parsed.preferredLang.filter((l) => Object.hasOwn(LANGUAGES, l)));
        }
        setAdv((prev) => ({
          ...prev,
          includeKeywords: Array.isArray(parsed.includeKeywords) ? parsed.includeKeywords.join(', ') : prev.includeKeywords,
          excludeKeywords: Array.isArray(parsed.excludeKeywords) ? parsed.excludeKeywords.join(', ') : prev.excludeKeywords,
          requireRegex: typeof parsed.requireRegex === 'string' ? parsed.requireRegex : prev.requireRegex,
          excludeRegex: typeof parsed.excludeRegex === 'string' ? parsed.excludeRegex : prev.excludeRegex,
          minSeeders: parsed.minSeeders ? String(parsed.minSeeders) : '',
          minSize: parsed.minSize ? String(parsed.minSize) : '',
          maxSizeEpisode: parsed.maxSizeEpisode ? String(parsed.maxSizeEpisode) : '',
          maxTotalResults: parsed.maxTotalResults ? String(parsed.maxTotalResults) : '',
          excludeEncodes: Array.isArray(parsed.excludeEncodes) ? parsed.excludeEncodes : prev.excludeEncodes,
          excludeTags: Array.isArray(parsed.excludeTags) ? parsed.excludeTags : prev.excludeTags,
          excludeAudio: Array.isArray(parsed.excludeAudio) ? parsed.excludeAudio : prev.excludeAudio,
          exclude3D: typeof parsed.exclude3D === 'boolean' ? parsed.exclude3D : prev.exclude3D,
          excludePacks: typeof parsed.excludePacks === 'boolean' ? parsed.excludePacks : prev.excludePacks,
          excludeUnknownSize: typeof parsed.excludeUnknownSize === 'boolean' ? parsed.excludeUnknownSize : prev.excludeUnknownSize,
          dedupeMode: ['smart', 'hash', 'none'].includes(parsed.dedupeMode) ? parsed.dedupeMode : prev.dedupeMode,
          proxyType: ['', 'mediaflow', 'stremthru'].includes(parsed.proxyType) ? parsed.proxyType : prev.proxyType,
          proxyUrl: typeof parsed.proxyUrl === 'string' ? parsed.proxyUrl : prev.proxyUrl,
          useStremThruCache: typeof parsed.useStremThruCache === 'boolean' ? parsed.useStremThruCache : prev.useStremThruCache,
          enableCatalog: typeof parsed.enableCatalog === 'boolean' ? parsed.enableCatalog : prev.enableCatalog,
          sortOrder: Array.isArray(parsed.sortOrder) ? parsed.sortOrder : prev.sortOrder,
          nameTemplate: typeof parsed.nameTemplate === 'string' ? parsed.nameTemplate : prev.nameTemplate,
          titleTemplate: typeof parsed.titleTemplate === 'string' ? parsed.titleTemplate : prev.titleTemplate,
          addons: Array.isArray(parsed.addons) ? parsed.addons.join('\n') : prev.addons,
        }));
        setPreset('');
        setCustomized(true);
        toast('Config JSON imported');
      } catch {
        toast('Invalid config JSON file');
      }
    };
    reader.readAsText(file);
  };

  // Inline client validation
  const editPwErr = !editing && editPassword.length > 0 && editPassword.length < 6 ? 'Edit password must be at least 6 characters.' : '';
  const reqRegexErr = !isValidRegex(adv.requireRegex) ? 'Invalid regular expression syntax.' : '';
  const excRegexErr = !isValidRegex(adv.excludeRegex) ? 'Invalid regular expression syntax.' : '';
  const addonLines = adv.addons.split('\n').map((x) => x.trim()).filter(Boolean);
  const addonsErr = addonLines.length > 5
    ? 'Maximum 5 extra addons allowed.'
    : addonLines.some((u) => !/^https:\/\/.+\..+/i.test(u))
      ? 'Each addon URL must start with https://'
      : '';

  const hasActiveAccount = Boolean(me?.subscription?.active);
  const needsSubOrKey = Boolean(!editing && info.subscriptionRequired && !hasActiveAccount && !info.accessCodeRequired);
  const noResolutions = config.resolutions.length === 0;
  const allQualitiesExcluded = QUALITIES.every((q) => excluded[q]);
  const maxSizeErr = maxSize !== '' && Number(maxSize) < 0 ? 'Maximum size cannot be negative.' : '';
  const maxSizeEpErr = adv.maxSizeEpisode !== '' && Number(adv.maxSizeEpisode) < 0 ? 'Max episode size cannot be negative.' : '';
  const maxReturnErr = maxReturn !== '' && Number(maxReturn) < 1 ? 'Max return per quality must be at least 1.' : '';
  const maxTotalErr = adv.maxTotalResults !== '' && Number(adv.maxTotalResults) < 1 ? 'Max total streams must be at least 1.' : '';
  const proxyUrlErr = adv.proxyType && adv.proxyUrl.trim() && !/^https?:\/\/.+/i.test(adv.proxyUrl.trim())
    ? 'Proxy URL must start with http:// or https://'
    : '';
  const minSeedersErr = adv.minSeeders !== '' && Number(adv.minSeeders) < 0 ? 'Min seeders cannot be negative.' : '';
  const minSizeErr = adv.minSize !== '' && Number(adv.minSize) < 0 ? 'Min size cannot be negative.' : '';
  const sizeRangeErr = !minSizeErr && !maxSizeErr && adv.minSize && maxSize && Number(adv.minSize) > Number(maxSize) ? 'Minimum size cannot exceed maximum size.' : '';
  const missingBackupIdx = isP2P ? -1 : extras.findIndex((e) => e.provider && !e.providerKey.trim());
  const backupErr = missingBackupIdx >= 0 ? `Enter an API key for backup account ${missingBackupIdx + 1} (or set it to None).` : '';
  const hasFieldErrors = Boolean(editPwErr || reqRegexErr || excRegexErr || addonsErr || noResolutions || allQualitiesExcluded || maxSizeErr || maxSizeEpErr || maxReturnErr || maxTotalErr || proxyUrlErr || minSeedersErr || minSizeErr || sizeRangeErr || backupErr);
  useEffect(() => {
    if (noResolutions || allQualitiesExcluded || reqRegexErr || excRegexErr || addonsErr || maxSizeErr || maxSizeEpErr || maxReturnErr || maxTotalErr || proxyUrlErr || minSeedersErr || minSizeErr || sizeRangeErr || backupErr) setAdvanced(true);
  }, [noResolutions, allQualitiesExcluded, reqRegexErr, excRegexErr, addonsErr, maxSizeErr, maxSizeEpErr, maxReturnErr, maxTotalErr, proxyUrlErr, minSeedersErr, minSizeErr, sizeRangeErr, backupErr]);

  useEffect(() => {
    if (editing) return;
    try {
      const { providerKey: _pk, proxyPassword: _pp, extraProviders: _ep, ...safeDraft } = config;
      sessionStorage.setItem('dc_draft_cfg', JSON.stringify(safeDraft));
    } catch { /* ignore storage quota */ }
  }, [editing, config]);

  const ready = Boolean(
    provider && (isP2P || config.providerKey) && !hasFieldErrors
    && (editing || hasActiveAccount || debridcoreKey.trim() || (!needsSubOrKey && (!info.accessCodeRequired || accessCode.trim()))),
  );
  const blocker = !provider
    ? 'Select a debrid provider.'
    : !isP2P && !config.providerKey
      ? 'Paste your debrid provider API key.'
      : editPwErr || maxSizeErr || maxSizeEpErr || maxReturnErr || maxTotalErr || proxyUrlErr
        || (allQualitiesExcluded ? 'Uncheck at least one quality under Exclude Quality.' : '')
        || (noResolutions ? 'Select at least one resolution in Advanced settings.' : '')
        || minSeedersErr || minSizeErr || sizeRangeErr || reqRegexErr || excRegexErr || backupErr || addonsErr
        || (!editing && info.accessCodeRequired && !accessCode.trim() ? 'Enter your access code.' : '')
        || (needsSubOrKey && !debridcoreKey.trim() ? 'Sign in or enter your DebridCore API key.' : '');

  const sig = JSON.stringify([config, accessCode, debridcoreKey, editPassword]);
  const httpsUrl = install && (install.sig === sig || (editing && install.sig === 'initial')) ? install.url : '';
  const hasStaleInstall = Boolean(install?.url && !editing && install.sig !== sig);
  const installUrl = httpsUrl && !editing ? httpsUrl.replace(/^https?:\/\//, 'stremio://') : '';

  const createInstall = async () => {
    setBusy(true);
    setApiError('');
    try {
      const { manifestUrl } = await api('POST', '/config', {
        config,
        accessCode: accessCode.trim(),
        debridcoreKey: debridcoreKey.trim() || undefined,
        editPassword: editPassword || undefined,
      });
      setInstall({ sig, url: manifestUrl });
      toast('Install link ready');
    } catch (err) {
      setApiError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const saveChanges = async () => {
    setBusy(true);
    setApiError('');
    try {
      const { manifestUrl } = await api('PUT', `/config/${storedId}`, { config, editPassword: unlockedPassword });
      if (manifestUrl) setInstall({ sig, url: manifestUrl });
      toast('Saved. Stremio uses the new settings on the next search.');
    } catch (err) {
      setApiError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const deleteInstall = async () => {
    if (!confirmDelete) return setConfirmDelete(true);
    setBusy(true);
    try {
      await api('DELETE', `/config/${storedId}`, { editPassword: unlockedPassword });
      window.location.href = '/configure';
    } catch (err) {
      setApiError(err.message);
      setBusy(false);
    }
  };

  const copy = async (text, msg) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(msg);
    } catch {
      toast('Copy failed — select the URL below manually');
    }
  };

  const providerErr = submitted && !provider ? 'Select a debrid provider.' : '';
  const providerKeyErr = submitted && !isP2P && !config.providerKey ? 'Paste your debrid provider API key.' : '';
  const dcKeyErr = submitted && needsSubOrKey && !debridcoreKey.trim() ? 'Sign in or enter your DebridCore API key.' : '';
  const accessCodeErr = submitted && !editing && info.accessCodeRequired && !accessCode.trim() ? 'Enter your access code.' : '';

  const submitForm = (e) => {
    e.preventDefault();
    if (busy) return;
    if (!ready) {
      setSubmitted(true);
      const targetId = !provider
        ? 'provider'
        : !isP2P && !config.providerKey
          ? 'prov_api'
          : editPwErr
            ? 'edit_pw'
            : (needsSubOrKey && !debridcoreKey.trim())
              ? 'dc_key'
              : (!editing && info.accessCodeRequired && !accessCode.trim())
                ? 'access_code'
                : maxSizeErr
                  ? 'maxSize'
                  : maxReturnErr
                    ? 'maxReturnPerQuality'
                    : allQualitiesExcluded
                      ? `exclude_sort_${QUALITIES[0]}`
                      : noResolutions
                        ? 'include_4k'
                      : minSeedersErr
                        ? 'minSeeders'
                        : (minSizeErr || sizeRangeErr)
                          ? 'minSize'
                          : reqRegexErr
                            ? 'requireRegex'
                            : excRegexErr
                              ? 'excludeRegex'
                              : backupErr
                                ? `extra_key_${missingBackupIdx}`
                                : addonsErr
                                  ? 'addons'
                                  : null;
      if (targetId) {
        requestAnimationFrame(() => {
          const el = document.getElementById(targetId);
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el?.focus();
        });
      }
      return;
    }
    if (editing) saveChanges();
    else if (installUrl) {
      toast('Opening Stremio… If it does not open, use Copy Install URL.');
      window.location.href = installUrl;
    } else createInstall();
  };

  return (
    <div className="workspace">
      <div className="card">
        <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem', alignItems: 'flex-start' }}>
          <div>
            <h1 className="card-title">{editing ? 'Edit your DebridCore install' : 'DebridCore Addon Configuration'}</h1>
            <p className="card-sub">
              {editing
                ? 'Change your settings and save. Your existing Stremio install updates automatically.'
                : 'Pick your debrid service, choose a quick preset, then install in Stremio.'}
            </p>
          </div>
          {editing && (
            <a href="/configure" className="btn btn-ghost" style={{ width: 'auto' }}>New install</a>
          )}
        </div>

        <form id="config-form" className="form" noValidate onSubmit={submitForm}>
          <div className="field">
            <label className="label" htmlFor="provider">Provider</label>
            <select
              id="provider"
              name="provider"
              className={`select ${provider ? '' : 'placeholder'}`}
              aria-invalid={Boolean(providerErr)}
              aria-describedby={providerErr ? 'provider_err' : undefined}
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              <option value="" disabled>Select a debrid provider</option>
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
            {providerErr && <p id="provider_err" className="err" role="alert">{providerErr}</p>}
          </div>

          {isP2P ? (
            <div className="field">
              <span className="label">Direct P2P Mode</span>
              <span className="hint">Direct P2P streams play via BitTorrent in Stremio — no debrid key needed.</span>
            </div>
          ) : (
            <div className="field">
              <label className="label" htmlFor="prov_api">Provider API Key</label>
              <SecretInput
                id="prov_api"
                ariaInvalid={Boolean(providerKeyErr)}
                ariaDescribedBy={providerKeyErr ? 'prov_api_err' : undefined}
                placeholder={providerInfo ? `Paste your ${providerInfo.label} API key` : 'Paste your debrid API key'}
                value={providerKey}
                onChange={(e) => setProviderKey(e.target.value)}
              />
              {providerKeyErr && <p id="prov_api_err" className="err" role="alert">{providerKeyErr}</p>}
              {providerInfo?.keyUrl && (
                <span className="hint">
                  Get it from <a href={providerInfo.keyUrl} target="_blank" rel="noreferrer">{providerInfo.keyUrl.replace(/^https:\/\/(www\.)?/, '')}</a>
                </span>
              )}
              {editing && <span className="hint">Leave the key as it is to keep your saved key.</span>}
            </div>
          )}

          {!editing && info.subscriptionRequired && (
            hasActiveAccount ? (
              <div className="row-between" style={{ padding: '0.6rem 0.75rem', borderWidth: '1px', borderRadius: 'calc(var(--radius) - 2px)' }}>
                <span className="hint" style={{ margin: 0 }}>Signed in as <b>{me.user?.email}</b></span>
                <span className="badge badge-ok">Active · {me.subscription?.plan}</span>
              </div>
            ) : (
              <div className="field">
                <label className="label" htmlFor="dc_key">DebridCore API Key</label>
                <SecretInput
                  id="dc_key"
                  ariaInvalid={Boolean(dcKeyErr)}
                  ariaDescribedBy={dcKeyErr ? 'dc_key_err' : undefined}
                  value={debridcoreKey}
                  onChange={(e) => setDebridcoreKey(e.target.value)}
                  placeholder="dc_live_..."
                />
                {dcKeyErr && <p id="dc_key_err" className="err" role="alert">{dcKeyErr}</p>}
                <span className="hint">
                  Need a key? <a href="#account">Sign in or subscribe</a> (or <a href="#pricing">view plans</a>).
                </span>
              </div>
            )
          )}

          {!editing && info.accessCodeRequired && (
            <div className="field">
              <label className="label" htmlFor="access_code">Access code</label>
              <input id="access_code" className="input" autoComplete="off" aria-invalid={Boolean(accessCodeErr)} aria-describedby={accessCodeErr ? 'access_code_err' : undefined} value={accessCode} onChange={(e) => setAccessCode(e.target.value)} placeholder="Ask the person who runs this addon" />
              {accessCodeErr && <p id="access_code_err" className="err" role="alert">{accessCodeErr}</p>}
            </div>
          )}

          <div className="field-tight">
            <span className="label label-lg">Quick setup</span>
            <span className="hint">Pick one and you are done, or fine-tune below.</span>
            <div
              className="presets"
              role="radiogroup"
              aria-label="Presets"
              onKeyDown={(e) => {
                if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
                e.preventDefault();
                const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
                const idx = PRESETS.findIndex((x) => x.id === preset);
                const next = PRESETS[(idx + dir + PRESETS.length) % PRESETS.length];
                applyPreset(next.id);
                requestAnimationFrame(() => document.getElementById(`preset_${next.id}`)?.focus());
              }}
            >
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  id={`preset_${p.id}`}
                  type="button"
                  role="radio"
                  aria-checked={preset === p.id}
                  className={`preset${preset === p.id ? ' preset-on' : ''}`}
                  onClick={() => applyPreset(p.id)}
                >
                  <span className="preset-label">{p.label}</span>
                  <span className="hint">{p.hint}</span>
                </button>
              ))}
            </div>
            <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <span className="hint">
                {preset ? `Preset: ${presetById(preset)?.label}` : customized ? 'Custom settings' : 'Default settings'}
              </span>
              <div className="row" style={{ gap: '0.75rem' }}>
                {presetUndo && (
                  <span className="hint">
                    {presetUndo.label || 'Preset applied'} — <button type="button" className="link-btn" onClick={undoPreset}>Undo</button>
                  </span>
                )}
                {(preset || customized) && (
                  <button type="button" className="link-btn hint" onClick={resetDefaults}>Reset to defaults</button>
                )}
              </div>
            </div>
          </div>

          {!editing && (
            <div className="field">
              <label className="label" htmlFor="edit_pw">Edit password (optional)</label>
              <SecretInput
                id="edit_pw"
                autoComplete="new-password"
                ariaInvalid={Boolean(editPwErr)}
                ariaDescribedBy={editPwErr ? 'edit_pw_err' : undefined}
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="At least 6 characters"
              />
              {editPwErr
                ? <p id="edit_pw_err" className="err" role="alert">{editPwErr}</p>
                : <span className="hint">Set one to edit settings later without reinstalling. Your API key is stored encrypted and never appears in the install link.</span>}
            </div>
          )}

          {disableUncached && provider && !CACHE_CHECK_PROVIDERS.has(provider) && (
            <div className="notice" role="status">
              <strong>Note:</strong> {providerInfo?.label} does not provide a cache-check API. Cached-only filtering only works reliably with <b>TorBox</b> or <b>Premiumize</b>.
            </div>
          )}

          <details className="advanced" open={advanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
            <summary id="advanced-toggle" className="label">Advanced settings</summary>
            <div className="adv-groups">
              <details className="adv-group" open>
                <summary>Quality &amp; Cache</summary>
                <div className="adv-group-body">
                  <div className="row">
                    <Switch id="disableUncached" checked={disableUncached} onChange={custom(setDisableUncached)} />
                    <label className="label" htmlFor="disableUncached">Cached streams only</label>
                  </div>
                  {provider === 'torbox' && disableUncached && (
                    <div className="field">
                      <div className="row">
                        <Switch id="verifyTracks" checked={verifyTracks} onChange={custom(setVerifyTracks)} />
                        <label className="label" htmlFor="verifyTracks">Check audio and subtitle tags on playback</label>
                      </div>
                      <span className="hint">Reads a small file header from TorBox when a cached video is opened.</span>
                    </div>
                  )}
                  <div className="grid-2">
                    <div className="field">
                      <label className="label" htmlFor="maxSize">Maximum Size (GB)</label>
                      <input id="maxSize" name="maxSize" className="input" type="number" placeholder="e.g., 5" min="0" step="0.1" aria-invalid={Boolean(maxSizeErr)} aria-describedby={maxSizeErr ? 'max_size_err' : undefined} value={maxSize} onChange={(e) => custom(setMaxSize)(e.target.value)} />
                      {maxSizeErr && <p id="max_size_err" className="err" role="alert">{maxSizeErr}</p>}
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="maxReturnPerQuality">Max Return Per Quality</label>
                      <input id="maxReturnPerQuality" name="maxReturnPerQuality" className="input" type="number" placeholder="e.g., 3" min="1" aria-invalid={Boolean(maxReturnErr)} aria-describedby={maxReturnErr ? 'max_ret_err' : undefined} value={maxReturn} onChange={(e) => custom(setMaxReturn)(e.target.value)} />
                      {maxReturnErr && <p id="max_ret_err" className="err" role="alert">{maxReturnErr}</p>}
                    </div>
                  </div>
                  <div className="field-tight">
                    <div className="row-between">
                      <span className="label">Exclude Quality</span>
                      {Object.values(excluded).some(Boolean) && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ height: '1.75rem', fontSize: '0.75rem' }}
                          onClick={() => custom(setExcluded)(Object.fromEntries(QUALITIES.map((q) => [q, false])))}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="grid-2 scroll-box">
                      {QUALITIES.map((q) => (
                        <Check key={q} id={`exclude_sort_${q}`} checked={excluded[q]} onChange={(v) => custom(setExcluded)((s) => ({ ...s, [q]: v }))}>
                          {q}
                        </Check>
                      ))}
                    </div>
                    {QUALITIES.every((q) => excluded[q]) && (
                      <p className="err" role="alert">All qualities are excluded — no streams will be shown.</p>
                    )}
                  </div>
                </div>
              </details>

              <details className="adv-group" open={noResolutions || undefined}>
                <summary>Resolutions &amp; Languages</summary>
                <div className="adv-group-body">
                  <div className="field-tight">
                    <span className="label">Resolutions</span>
                    <span className="hint">Drag or use arrows to set priority. Unchecked resolutions are hidden.</span>
                    <ul className="res-list">
                      {resOrder.map((r, i) => (
                        <li
                          key={r}
                          draggable
                          className={`res-item ${dragFrom === i ? 'dragging' : ''} ${dragOver === i && dragFrom !== i ? 'over' : ''}`}
                          onDragStart={(e) => {
                            setDragFrom(i);
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', r);
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            setDragOver(i);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            move(dragFrom, i);
                            setDragFrom(null);
                            setDragOver(null);
                          }}
                          onDragEnd={() => {
                            setDragFrom(null);
                            setDragOver(null);
                          }}
                        >
                          <span className="grip" aria-hidden="true">{Icon.grip}</span>
                          <Check id={`include_${r}`} checked={resOn[r]} onChange={(v) => custom(setResOn)((s) => ({ ...s, [r]: v }))}>
                            {r}
                          </Check>
                          <span className="rank">{resOn[r] ? `#${resOrder.filter((x) => resOn[x]).indexOf(r) + 1}` : ''}</span>
                          <button id={`res_up_${i}`} type="button" className="icon-btn" disabled={i === 0} aria-label={`Move ${r} up`} onClick={() => move(i, i - 1)}>{Icon.arrowUp}</button>
                          <button id={`res_down_${i}`} type="button" className="icon-btn" disabled={i === resOrder.length - 1} aria-label={`Move ${r} down`} onClick={() => move(i, i + 1)}>{Icon.arrowDown}</button>
                        </li>
                      ))}
                    </ul>
                    {noResolutions && <p className="err" role="alert">Select at least one resolution.</p>}
                  </div>

                  <div className="field-tight">
                    <div className="row-between">
                      <span className="label">Preferred Languages</span>
                      {selectedLangs.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ height: '1.75rem', fontSize: '0.75rem' }}
                          onClick={() => {
                            custom(setLangs)(Object.fromEntries(Object.keys(LANGUAGES).map((l) => [l, false])));
                            setLangPriority([]);
                          }}
                        >
                          Clear ({selectedLangs.length})
                        </button>
                      )}
                    </div>
                    <input
                      type="search"
                      className="input"
                      placeholder="Filter languages (e.g., hindi, urdu, english)..."
                      aria-label="Filter languages"
                      value={langSearch}
                      onChange={(e) => setLangSearch(e.target.value)}
                    />
                    {selectedLangs.length > 0 && (
                      <>
                        <span className="hint" style={{ marginTop: '0.2rem' }}>Selected language priority (use arrows to reorder):</span>
                        <ul className="res-list" aria-label="Selected language priority">
                          {selectedLangs.map((l, i) => (
                            <li key={l} className="res-item">
                              <span className="rank">#{i + 1}</span>
                              <span className="capitalize" style={{ flex: 1, fontSize: '0.875rem' }}>{LANGUAGES[l]} {l}</span>
                              <button id={`lang_up_${i}`} type="button" className="icon-btn" disabled={i === 0} aria-label={`Move ${l} up`} onClick={() => moveLang(i, -1)}>{Icon.arrowUp}</button>
                              <button id={`lang_down_${i}`} type="button" className="icon-btn" disabled={i === selectedLangs.length - 1} aria-label={`Move ${l} down`} onClick={() => moveLang(i, 1)}>{Icon.arrowDown}</button>
                              <button type="button" className="icon-btn" aria-label={`Remove ${l}`} onClick={() => toggleLang(l, false)}>{Icon.close}</button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <div className="grid-2 scroll-box">
                      {filteredLangs.length === 0 ? (
                        <div className="row" style={{ gridColumn: '1 / -1', flexWrap: 'wrap', gap: '0.5rem' }}>
                          <span className="hint" style={{ margin: 0 }}>No matching languages.</span>
                          <button type="button" className="btn btn-ghost" style={{ height: '1.85rem', fontSize: '0.75rem' }} onClick={() => setLangSearch('')}>Clear filter</button>
                        </div>
                      ) : filteredLangs.map((l) => (
                        <Check key={l} id={`lang_${l}`} className="capitalize" checked={langs[l]} onChange={(v) => toggleLang(l, v)}>
                          {LANGUAGES[l]} {l}
                        </Check>
                      ))}
                    </div>
                    <div className="row">
                      <Switch id="langFirst" checked={langFirst} onChange={custom(setLangFirst)} />
                      <label className="label" htmlFor="langFirst">Language first (e.g. Hindi 1080p above English 4K)</label>
                    </div>
                    <div className="row">
                      <Switch id="hideLineAudio" checked={hideLineAudio} onChange={custom(setHideLineAudio)} />
                      <label className="label" htmlFor="hideLineAudio">Hide Hindi line/cam audio</label>
                    </div>
                  </div>
                </div>
              </details>

              <details className="adv-group" open={Boolean(reqRegexErr || excRegexErr || minSeedersErr || minSizeErr || sizeRangeErr) || undefined}>
                <summary>Filters &amp; Sorting</summary>
                <div className="adv-group-body">
                  <div className="field-tight">
                    <label className="label" htmlFor="includeKeywords">Must contain one of (comma separated)</label>
                    <input id="includeKeywords" className="input" placeholder="e.g. hindi, urdu" value={adv.includeKeywords} onChange={(e) => setA('includeKeywords')(e.target.value)} />
                  </div>
                  <div className="field-tight">
                    <label className="label" htmlFor="excludeKeywords">Hide if it contains (comma separated)</label>
                    <input id="excludeKeywords" className="input" placeholder="e.g. yify, 3d, hdcam" value={adv.excludeKeywords} onChange={(e) => setA('excludeKeywords')(e.target.value)} />
                  </div>
                  <div className="field-tight">
                    <label className="label" htmlFor="requireRegex">Must match regex (optional)</label>
                    <input id="requireRegex" className="input" aria-invalid={Boolean(reqRegexErr)} aria-describedby={reqRegexErr ? 'req_regex_err' : undefined} placeholder="e.g. \b(org|original)\b" value={adv.requireRegex} onChange={(e) => setA('requireRegex')(e.target.value)} />
                    {reqRegexErr && <p id="req_regex_err" className="err" role="alert">{reqRegexErr} Example: <code>\b(org|original)\b</code></p>}
                  </div>
                  <div className="field-tight">
                    <label className="label" htmlFor="excludeRegex">Must not match regex (optional)</label>
                    <input id="excludeRegex" className="input" aria-invalid={Boolean(excRegexErr)} aria-describedby={excRegexErr ? 'exc_regex_err' : undefined} placeholder="e.g. \b(hc|hardsub)\b" value={adv.excludeRegex} onChange={(e) => setA('excludeRegex')(e.target.value)} />
                    {excRegexErr && <p id="exc_regex_err" className="err" role="alert">{excRegexErr} Example: <code>\b(hc|hardsub)\b</code></p>}
                  </div>
                  <div className="grid-2">
                    <div className="field-tight">
                      <label className="label" htmlFor="minSeeders">Min seeders (uncached)</label>
                      <input id="minSeeders" className="input" type="number" min="0" aria-invalid={Boolean(minSeedersErr)} aria-describedby={minSeedersErr ? 'min_seeders_err' : undefined} placeholder="e.g. 3" value={adv.minSeeders} onChange={(e) => setA('minSeeders')(e.target.value)} />
                      {minSeedersErr && <p id="min_seeders_err" className="err" role="alert">{minSeedersErr}</p>}
                    </div>
                    <div className="field-tight">
                      <label className="label" htmlFor="minSize">Min size (GB)</label>
                      <input id="minSize" className="input" type="number" min="0" step="0.1" aria-invalid={Boolean(minSizeErr || sizeRangeErr)} aria-describedby={(minSizeErr || sizeRangeErr) ? 'size_range_err' : undefined} placeholder="e.g. 0.5" value={adv.minSize} onChange={(e) => setA('minSize')(e.target.value)} />
                    </div>
                  </div>
                  {(minSizeErr || sizeRangeErr) && <p id="size_range_err" className="err" role="alert">{minSizeErr || sizeRangeErr}</p>}
                  <div className="field-tight">
                    <span className="label">Hide codecs</span>
                    <div className="grid-2">
                      {ENCODES.map((x) => (
                        <Check key={x} id={`noenc_${x}`} checked={adv.excludeEncodes.includes(x)} onChange={toggleIn('excludeEncodes', x)}>{x}</Check>
                      ))}
                    </div>
                  </div>
                  <div className="field-tight">
                    <span className="label">Hide video formats</span>
                    <div className="grid-2">
                      {VIDEO_TAGS.map((x) => (
                        <Check key={x} id={`notag_${x}`} checked={adv.excludeTags.includes(x)} onChange={toggleIn('excludeTags', x)}>{x === 'DV' ? 'Dolby Vision' : x}</Check>
                      ))}
                    </div>
                  </div>
                  <div className="field-tight">
                    <span className="label">Hide audio formats</span>
                    <div className="chips">
                      {AUDIO_FORMATS.map((x) => {
                        const on = adv.excludeAudio.includes(x);
                        return (
                          <button
                            key={x}
                            id={`noaudio_${x.replace(/[^a-z0-9]/gi, '_')}`}
                            type="button"
                            className={`chip${on ? ' chip-on' : ''}`}
                            aria-pressed={on}
                            onClick={() => toggleIn('excludeAudio', x)(!on)}
                          >
                            {x}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field-tight">
                      <label className="label" htmlFor="maxSizeEpisode">Max episode size (GB)</label>
                      <input id="maxSizeEpisode" className="input" type="number" min="0" step="0.5" placeholder="Same as max size" aria-invalid={Boolean(maxSizeEpErr)} aria-describedby={maxSizeEpErr ? 'maxSizeEp_err' : undefined} value={adv.maxSizeEpisode} onChange={(e) => setA('maxSizeEpisode')(e.target.value)} />
                      {maxSizeEpErr && <p id="maxSizeEp_err" className="err" role="alert">{maxSizeEpErr}</p>}
                    </div>
                    <div className="field-tight">
                      <label className="label" htmlFor="maxTotalResults">Max total streams</label>
                      <input id="maxTotalResults" className="input" type="number" min="1" step="1" placeholder="No limit" aria-invalid={Boolean(maxTotalErr)} aria-describedby={maxTotalErr ? 'maxTotal_err' : undefined} value={adv.maxTotalResults} onChange={(e) => setA('maxTotalResults')(e.target.value)} />
                      {maxTotalErr && <p id="maxTotal_err" className="err" role="alert">{maxTotalErr}</p>}
                    </div>
                  </div>
                  <div className="field-tight">
                    <span className="label">Extra filters</span>
                    <div className="grid-2">
                      <Check id="exclude3D" checked={adv.exclude3D} onChange={(on) => setA('exclude3D')(on)}>Exclude 3D releases</Check>
                      <Check id="excludePacks" checked={adv.excludePacks} onChange={(on) => setA('excludePacks')(on)}>Exclude season packs</Check>
                      <Check id="excludeUnknownSize" checked={adv.excludeUnknownSize} onChange={(on) => setA('excludeUnknownSize')(on)}>Exclude unknown file size</Check>
                    </div>
                  </div>
                  <div className="field-tight">
                    <label className="label" htmlFor="dedupeMode">Deduplication</label>
                    <select id="dedupeMode" className="select" value={adv.dedupeMode} onChange={(e) => setA('dedupeMode')(e.target.value)}>
                      <option value="smart">Smart fingerprint</option>
                      <option value="hash">InfoHash only</option>
                      <option value="none">Off</option>
                    </select>
                  </div>
                  <div className="field-tight">
                    <span className="label">Sorting order</span>
                    <ul className="res-list">
                      {[...adv.sortOrder, ...SORT_KEYS.filter((k) => !adv.sortOrder.includes(k))].map((k) => {
                        const i = adv.sortOrder.indexOf(k);
                        return (
                          <li key={k} className="res-item">
                            <Check id={`sort_${k}`} checked={i >= 0} onChange={toggleIn('sortOrder', k)}>{SORT_LABELS[k]}</Check>
                            <span className="rank">{i >= 0 ? `#${i + 1}` : ''}</span>
                            {i >= 0 && (
                              <>
                                <button id={`sort_up_${i}`} type="button" className="icon-btn" disabled={i === 0} aria-label={`Move ${k} up`} onClick={() => moveSort(i, -1)}>{Icon.arrowUp}</button>
                                <button id={`sort_down_${i}`} type="button" className="icon-btn" disabled={i === adv.sortOrder.length - 1} aria-label={`Move ${k} down`} onClick={() => moveSort(i, 1)}>{Icon.arrowDown}</button>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              </details>

              <details className="adv-group" open={Boolean(proxyUrlErr) || undefined}>
                <summary>Cache, Library &amp; Stream Proxy</summary>
                <div className="adv-group-body">
                  {!isP2P && (
                    <div className="field-tight">
                      <Check id="useStremThruCache" checked={adv.useStremThruCache} onChange={(on) => setA('useStremThruCache')(on)}>
                        Check StremThru shared cache (for RD / AD / DL)
                      </Check>
                      <Check id="enableCatalog" checked={adv.enableCatalog} onChange={(on) => setA('enableCatalog')(on)}>
                        Show Debrid Library catalog in Stremio
                      </Check>
                      <span className="hint">Adds a DebridCore Library row in Stremio Discover for Real-Debrid, Premiumize, and TorBox accounts.</span>
                    </div>
                  )}
                  <div className="field-tight">
                    <label className="label" htmlFor="proxyType">Stream proxy (multi-IP protection)</label>
                    <select id="proxyType" className="select" value={adv.proxyType} onChange={(e) => setA('proxyType')(e.target.value)}>
                      <option value="">None</option>
                      <option value="mediaflow">MediaFlow Proxy</option>
                      <option value="stremthru">StremThru Proxy</option>
                    </select>
                  </div>
                  {adv.proxyType && (
                    <>
                      <div className="field-tight">
                        <label className="label" htmlFor="proxyUrl">Proxy URL</label>
                        <input
                          id="proxyUrl"
                          className="input"
                          placeholder={adv.proxyType === 'mediaflow' ? 'https://mediaflow.example.com' : 'https://stremthru.example.com'}
                          aria-invalid={Boolean(proxyUrlErr)}
                          aria-describedby={proxyUrlErr ? 'proxyUrl_err' : undefined}
                          value={adv.proxyUrl}
                          onChange={(e) => setA('proxyUrl')(e.target.value)}
                        />
                        {proxyUrlErr && <p id="proxyUrl_err" className="err" role="alert">{proxyUrlErr}</p>}
                      </div>
                      <div className="field-tight">
                        <label className="label" htmlFor="proxyPassword">Proxy password / token</label>
                        <SecretInput
                          id="proxyPassword"
                          placeholder="Optional password or bearer token"
                          value={adv.proxyPassword}
                          onChange={(e) => setA('proxyPassword')(e.target.value)}
                        />
                      </div>
                    </>
                  )}
                </div>
              </details>

              <details className="adv-group" open={Boolean(addonsErr || backupErr) || undefined}>
                <summary>Stream Text, Backup Debrid &amp; Addons</summary>
                <div className="adv-group-body">
                  <div className="field-tight">
                    <span className="label">Formatter presets</span>
                    <div className="chips">
                      {FORMATTER_PRESETS.map((fp) => {
                        const active = adv.nameTemplate === fp.nameTemplate && adv.titleTemplate === fp.titleTemplate;
                        return (
                          <button
                            key={fp.id}
                            id={`fmt_${fp.id}`}
                            type="button"
                            className={`chip${active ? ' chip-on' : ''}`}
                            aria-pressed={active}
                            onClick={() => applyFormatterPreset(fp)}
                          >
                            {fp.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="field-tight">
                    <label className="label" htmlFor="nameTemplate">Name template (left column in Stremio)</label>
                    <input ref={nameTplRef} id="nameTemplate" className="input" placeholder="{provider}{cached} {res}" value={adv.nameTemplate} onFocus={() => setActiveTemplate('nameTemplate')} onChange={(e) => setA('nameTemplate')(e.target.value)} />
                    <label className="label" htmlFor="titleTemplate">Description template</label>
                    <textarea ref={titleTplRef} id="titleTemplate" className="input textarea" rows={3} placeholder={'{title}\n[💾 {size}] [👤 {seeders}] {langs}[ · Hindi {hindi}]'} value={adv.titleTemplate} onFocus={() => setActiveTemplate('titleTemplate')} onChange={(e) => setA('titleTemplate')(e.target.value)} />
                    <span className="hint">Inserting into: <b>{activeTemplate === 'nameTemplate' ? 'Name template' : 'Description template'}</b>. Click a field to insert at cursor:</span>
                    <div className="chips">
                      {TEMPLATE_FIELDS.map((f) => (
                        <button key={f} type="button" className="chip" title={`Insert {${f}}`} onClick={() => insertToken(f)}>{`{${f}}`}</button>
                      ))}
                    </div>
                    {(adv.nameTemplate || adv.titleTemplate) && (
                      <div id="template-preview" className="preview" aria-live="polite">
                        <div className="row-between">
                          <span className="label">Preview</span>
                          {previewStatus === 'loading' && <span className="hint" style={{ margin: 0 }}>Updating preview…</span>}
                          {previewStatus === 'error' && <span className="hint" style={{ margin: 0 }}>Preview unavailable</span>}
                        </div>
                        {preview && preview.map((s, i) => (
                          <div key={i} className="preview-row">
                            <pre className="preview-name">{s.name}</pre>
                            <pre className="preview-title">{s.title}</pre>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {!isP2P && (
                    <div className="field-tight">
                      <span className="label">Backup debrid accounts</span>
                      <span className="hint">Optional fallback if a torrent is cached on a secondary account.</span>
                      {extras.map((e, i) => (
                        <div key={i} className="grid-2">
                          <select id={`extra_provider_${i}`} className="select" aria-label={`Backup account ${i + 1} provider`} value={e.provider} onChange={(ev) => setExtra(i, 'provider')(ev.target.value)}>
                            <option value="">None</option>
                            {PROVIDERS.filter((p) => p.value !== 'p2p' && p.value !== provider && !extras.some((other, j) => j !== i && other.provider === p.value)).map((p) => (
                              <option key={p.value} value={p.value}>{p.label}</option>
                            ))}
                          </select>
                          <SecretInput
                            id={`extra_key_${i}`}
                            ariaLabel={`Backup account ${i + 1} API key`}
                            ariaInvalid={Boolean(e.provider && !e.providerKey.trim())}
                            ariaDescribedBy={e.provider && !e.providerKey.trim() ? 'backup_err' : undefined}
                            placeholder="API key"
                            disabled={!e.provider}
                            value={e.providerKey}
                            onChange={(ev) => setExtra(i, 'providerKey')(ev.target.value)}
                          />
                        </div>
                      ))}
                      {backupErr && <p id="backup_err" className="err" role="alert">{backupErr}</p>}
                    </div>
                  )}

                  <div className="field-tight">
                    <label className="label" htmlFor="addons">Extra Stremio addons (one HTTPS URL per line, max 5)</label>
                    <textarea id="addons" className="input textarea" rows={3} aria-invalid={Boolean(addonsErr)} aria-describedby={addonsErr ? 'addons_err' : undefined} placeholder="https://example-addon.com/…/manifest.json" value={adv.addons} onChange={(e) => setA('addons')(e.target.value)} />
                    {provider === 'torbox' && (
                      <>
                        <div className="row">
                          <Switch id="aioInstant" checked={includeAioInstant} onChange={custom(setIncludeAioInstant)} />
                          <label className="label" htmlFor="aioInstant">Include AIOStreams Instant TorBox links</label>
                        </div>
                        <p className="hint">If you added an AIOStreams manifest above, merges instant TorBox links. Anyone with your install link can use these private links.</p>
                      </>
                    )}
                    {addonsErr && <p id="addons_err" className="err" role="alert">{addonsErr}</p>}
                  </div>

                  <div className="field-tight">
                    <span className="label">Backup &amp; Restore (Config JSON)</span>
                    <span className="hint">Exports settings without API keys or proxy passwords.</span>
                    <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
                      <button id="export-json-btn" type="button" className="btn btn-ghost" style={{ width: 'auto' }} onClick={exportConfigJson}>Export JSON</button>
                      <button id="import-json-btn" type="button" className="btn btn-ghost" style={{ width: 'auto' }} onClick={() => importFileRef.current?.click()}>Import JSON</button>
                      <input ref={importFileRef} id="import-json-file" type="file" accept=".json,application/json" style={{ display: 'none' }} aria-label="Import config JSON file" onChange={importConfigJson} />
                    </div>
                  </div>
                </div>
              </details>
            </div>
          </details>
        </form>
      </div>

      <aside className="card summary-panel" aria-label="Install summary">
        <h2 className="label label-lg" style={{ margin: 0 }}>Summary &amp; Install</h2>
        <ul className="summary-list">
          <li className="summary-row">
            <span className="summary-k">Provider</span>
            <span className="summary-v">{providerInfo ? providerInfo.label : 'Not selected'}</span>
          </li>
          <li className="summary-row">
            <span className="summary-k">Profile</span>
            <span className="summary-v">{preset ? presetById(preset)?.label : customized ? 'Custom' : 'Default'}</span>
          </li>
          <li className="summary-row">
            <span className="summary-k">Cache filter</span>
            <span className="summary-v">{disableUncached ? 'Cached only' : 'All streams'}</span>
          </li>
          <li className="summary-row">
            <span className="summary-k">Resolutions</span>
            <span className="summary-v">
              {config.resolutions.length
                ? `${config.resolutions.slice(0, 4).join(', ')}${config.resolutions.length > 4 ? ` +${config.resolutions.length - 4}` : ''}`
                : 'None selected'}
            </span>
          </li>
          <li className="summary-row">
            <span className="summary-k">Languages</span>
            <span className="summary-v capitalize">
              {selectedLangs.length
                ? `${selectedLangs.slice(0, 3).join(', ')}${selectedLangs.length > 3 ? ` +${selectedLangs.length - 3}` : ''}`
                : 'All'}
            </span>
          </li>
        </ul>

        {!ready && blocker && <p className="hint" style={{ margin: 0 }}>{blocker}</p>}
        {apiError && <p className="err" role="alert">{apiError}</p>}

        {editing ? (
          <button id="save-btn" type="submit" form="config-form" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        ) : installUrl ? (
          <button id="install-btn" type="submit" form="config-form" className="btn">Install in Stremio</button>
        ) : (
          <button id="create-btn" type="submit" form="config-form" className="btn" disabled={busy}>{busy ? 'Creating…' : 'Create install link'}</button>
        )}

        {editing && (
          <div className="row" style={{ gap: '0.5rem' }}>
            <button id="delete-btn" type="button" className={`btn ${confirmDelete ? 'btn-danger' : 'btn-ghost'}`} style={{ flex: 1 }} disabled={busy} onClick={deleteInstall}>
              {confirmDelete ? 'Confirm delete' : 'Delete this install'}
            </button>
            {confirmDelete && (
              <button type="button" className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>Cancel</button>
            )}
          </div>
        )}

        {(httpsUrl || hasStaleInstall) && (
          <div id="ready-box" className="ready-box" style={hasStaleInstall ? { opacity: 0.72 } : undefined}>
            <div className="row-between">
              <span className="label">{hasStaleInstall ? 'Previous install link (outdated)' : 'Ready to install'}</span>
              {hasStaleInstall && <span className="badge">Settings changed</span>}
            </div>
            {hasStaleInstall && (
              <span className="hint" style={{ margin: 0 }}>Click <b>Create install link</b> above to generate a link with your updated settings.</span>
            )}
            <button id="copy-install-btn" type="button" className="btn btn-blue" disabled={hasStaleInstall} onClick={() => copy(httpsUrl || install.url, 'Install URL copied to clipboard')}>
              Copy Install URL
            </button>
            <button id="copy-chillio-btn" type="button" className="btn btn-green" disabled={hasStaleInstall} onClick={() => copy((httpsUrl || install.url).replace('/manifest.json', '/manifest'), 'Chillio URL copied to clipboard')}>
              Copy Chillio URL
            </button>
            <span className="hint" style={{ margin: 0 }}>Use Install URL for Stremio, Nuvio, Omni, or Vidi; use Chillio URL for the Chillio app.</span>
            <div className="url-box" title="Manifest URL">
              <code>{httpsUrl || install.url}</code>
            </div>
          </div>
        )}
      </aside>

      <div className="mobile-cta">
        {apiError && <p className="err" role="alert">{apiError}</p>}
        {!ready && blocker && <p className="hint" style={{ margin: 0, fontSize: '0.75rem' }}>{blocker}</p>}
        {editing ? (
          <button type="submit" form="config-form" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        ) : installUrl ? (
          <div className="row" style={{ gap: '0.5rem' }}>
            <button type="submit" form="config-form" className="btn" style={{ flex: 1 }}>Install in Stremio</button>
            <button type="button" className="btn btn-ghost" onClick={() => document.getElementById('ready-box')?.scrollIntoView({ behavior: 'smooth' })}>Copy URLs ↓</button>
          </div>
        ) : (
          <button type="submit" form="config-form" className="btn" disabled={busy}>{busy ? 'Creating…' : 'Create install link'}</button>
        )}
      </div>
    </div>
  );
}

/* --------------------------------- pages ---------------------------------- */

function Guide() {
  const origin = window.location.origin;
  const [editUrl, setEditUrl] = useState('');
  const [editErr, setEditErr] = useState('');

  const openEditor = (e) => {
    e.preventDefault();
    setEditErr('');
    const raw = editUrl.trim();
    const match = raw.match(/\b(c_[A-Za-z0-9_-]+)\b/);
    if (!match) {
      setEditErr('Paste your DebridCore Install URL (containing /c_...) or install token.');
      return;
    }
    window.location.assign(`/${match[1]}/configure`);
  };

  return (
    <div className="card prose">
      <h1>Install guide</h1>
      <ol>
        <li>If subscriptions are enabled on this server, open <a href="#account">Account</a> to sign in and choose a plan on <a href="#pricing">Pricing</a> (or redeem an invite code).</li>
        <li>Open <a href="#configure">Configure</a>, choose your debrid provider, and paste its API key.</li>
        <li>Pick a <b>Quick setup</b> preset or fine-tune <b>Advanced settings</b>, then click <b>Create install link</b>.</li>
        <li>Click <b>Install in Stremio</b> — or click <b>Copy Install URL</b> and paste it in Stremio under <b>Addons → Add addon</b>.</li>
        <li>On Nuvio / Omni / Vidi paste the same URL. For Chillio use <b>Copy Chillio URL</b>.</li>
        <li>To change settings later without reinstalling, set an <b>Edit password</b> and paste your Install URL below.</li>
      </ol>

      <form className="field" onSubmit={openEditor} style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTopWidth: '1px' }}>
        <label className="label" htmlFor="guide_edit_url">Edit an existing install</label>
        <div className="row row-stack-sm">
          <input
            id="guide_edit_url"
            className="input"
            aria-invalid={Boolean(editErr)}
            aria-describedby={editErr ? 'guide_edit_err' : undefined}
            placeholder="Paste your Install URL (/c_...)"
            value={editUrl}
            onChange={(e) => { setEditUrl(e.target.value); setEditErr(''); }}
          />
          <button type="submit" className="btn btn-blue" style={{ width: 'auto' }}>Open editor</button>
        </div>
        {editErr && <p id="guide_edit_err" className="err" role="alert">{editErr}</p>}
      </form>

      <details className="adv-group" style={{ marginTop: '1rem' }}>
        <summary>Self-hosting notes</summary>
        <div className="adv-group-body">
          <p style={{ margin: 0 }}>This addon is running at <code>{origin}</code>. Stremio requires HTTPS for remote addons, so deploy behind a TLS proxy (Nginx, Caddy, Render, Railway, or Fly.io).</p>
        </div>
      </details>
    </div>
  );
}

const FAQ_ITEMS = [
  {
    q: 'What does ⚡ / ⏳ mean?',
    a: '⚡ = cached on your debrid (instant). ⏳ = not cached. No icon = the provider does not offer a cache-check API (Real-Debrid, AllDebrid, Debrid-Link), so playback is attempted and may need to download first.',
  },
  {
    q: 'Cached streams only',
    a: 'Hides streams the provider reports as not cached. Only TorBox and Premiumize can report this reliably.',
  },
  {
    q: 'Where do streams come from?',
    a: 'Public torrent indexes and Torrentio (YTS, EZTV, The Pirate Bay, Knaben, SolidTorrents, Torrents-CSV, Zilean).',
  },
  {
    q: 'How do subscriptions & API keys work?',
    a: 'Your DebridCore subscription activates your dc_live_... API key. If your subscription expires, Stremio shows a renewal link in place of streams until you renew.',
  },
  {
    q: 'What if I forget my account password?',
    a: 'Account passwords are stored hashed and cannot be emailed automatically. Contact the server administrator to reset your account access or create a new account.',
  },
  {
    q: 'How do Quick setup presets work?',
    a: 'Presets apply curated language, resolution, quality, and size rules in one click. You can still fine-tune anything under Advanced settings or undo a preset if you had custom changes.',
  },
  {
    q: 'How does backup debrid failover work?',
    a: 'In Advanced settings → Backup debrid accounts, you can add up to two secondary providers. If a torrent is cached on a backup account when your primary misses, DebridCore uses the backup.',
  },
  {
    q: 'What if I forget my edit password?',
    a: 'Edit passwords are one-way hashed and cannot be recovered. Open Configure to create a fresh install link with your settings, then remove the old addon in Stremio.',
  },
  {
    q: 'Where are my settings and debrid key?',
    a: 'Stored encrypted on this server. Your install link grants access to your addon — keep it private. Set an edit password to update settings later; delete the install to remove them.',
  },
  {
    q: 'A stream says “not cached yet”',
    a: 'The torrent was added to your debrid account. Wait for it to finish there, then play again.',
  },
];

function Faq() {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const items = FAQ_ITEMS.filter((item) => !q || item.q.toLowerCase().includes(q) || item.a.toLowerCase().includes(q));
  return (
    <div className="card prose">
      <h1>FAQ</h1>
      <div className="field" style={{ marginBottom: '1rem' }}>
        <input
          type="search"
          className="input"
          aria-label="Search FAQ"
          placeholder="Search questions (e.g., cache, API key, Chillio)…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {items.length === 0 ? (
        <div className="row" style={{ flexWrap: 'wrap', gap: '0.75rem' }}>
          <p className="hint" style={{ margin: 0 }}>No matching questions.</p>
          <button type="button" className="btn btn-ghost" onClick={() => setQuery('')}>Clear search</button>
        </div>
      ) : (
        <div className="adv-groups">
          {items.map((item) => (
            <details key={item.q} className="adv-group" open={Boolean(q) || undefined}>
              <summary>{item.q}</summary>
              <div className="adv-group-body">
                <p style={{ margin: 0 }}>{item.a}</p>
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

const SHARED_FEATURES = [
  'All 5 debrid providers + backup failover',
  'Hindi, Urdu, 4K & Data saver presets',
  'Encrypted install links & custom templates',
  'Stremio, Nuvio, Omni, Vidi & Chillio',
];

function Pricing({ toast }) {
  const [busyPlan, setBusyPlan] = useState('');
  const [notice, setNotice] = useState('');
  const [me, setMe] = useState(undefined);
  const [billing, setBilling] = useState(null);

  useEffect(() => {
    api('GET', '/auth/me').then(setMe).catch(() => setMe(null));
    api('GET', '/billing/plans').then(setBilling).catch(() => setBilling({ billingEnabled: false }));
  }, []);

  const activePlan = me?.subscription?.active ? me.subscription.plan : '';
  const billingEnabled = billing?.billingEnabled === true;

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
        <p>Connect your existing Real-Debrid, TorBox, AllDebrid, Premiumize, or Debrid-Link account. Filter out cams, rank Hindi/Urdu/4K releases first, and keep your API keys encrypted.</p>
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
                  {isCurrent ? 'Active' : busyPlan === p.id ? 'Opening…' : `Choose ${p.name}`}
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
          DebridCore is not a debrid provider or IPTV service and hosts no media. You must bring your own active debrid account (Real-Debrid, TorBox, AllDebrid, Premiumize, or Debrid-Link).
        </p>
      </div>
    </div>
  );
}

function Account({ toast }) {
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

  useEffect(() => {
    api('GET', '/auth/me')
      .then((d) => setMe(d?.user ? d : null))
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
      toast(mode === 'register' ? 'Account created' : 'Signed in');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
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
      if (sessionStorage.getItem('dc_unlocked_key')) {
        sessionStorage.setItem('dc_unlocked_key', data.apiKey);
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
    sessionStorage.removeItem('dc_unlocked_key');
    sessionStorage.removeItem('dc_draft_cfg');
    sessionStorage.removeItem('dc_pending_plan');
    setMe(null);
    setRawKey('');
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
    sessionStorage.setItem('dc_unlocked_key', rawKey);
    let copied = false;
    try {
      await navigator.clipboard.writeText(rawKey);
      copied = true;
    } catch { /* ignore */ }
    toast(copied ? 'Key copied & applied to Configure' : 'Applied to Configure — copy your key manually');
    window.location.hash = 'configure';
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

          <form className="field" onSubmit={redeem}>
            <label className="label" htmlFor="invite_code">Redeem invite or gift code</label>
            <div className="row row-stack-sm">
              <input id="invite_code" className="input" aria-invalid={Boolean(redeemError)} aria-describedby={redeemError ? 'redeem_err' : undefined} value={inviteCode} onChange={(e) => { setInviteCode(e.target.value); setRedeemError(''); }} placeholder="DC-XXXXXXXX" />
              <button type="submit" className="btn" style={{ width: 'auto' }} disabled={!inviteCode.trim() || busy}>Redeem</button>
            </div>
            {redeemError && <p id="redeem_err" className="err" role="alert">{redeemError}</p>}
          </form>
        </div>
      </div>
    </div>
  );
}

function Admin({ toast }) {
  const [secret, setSecret] = useState(() => sessionStorage.getItem('dc_admin_secret') || '');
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

  const safeJson = (res) => res.json().catch(() => ({}));

  const load = async (sec = secret) => {
    setError('');
    setLoading(true);
    try {
      const res = await fetch('/api/admin/overview', { headers: { 'x-admin-secret': sec } });
      const json = await safeJson(res);
      if (!res.ok) {
        if (res.status === 401 || res.status === 403) sessionStorage.removeItem('dc_admin_secret');
        const msg = res.status === 401 || res.status === 403 ? (json.error || 'Invalid or expired admin secret. Please unlock again.') : (json.error || `HTTP ${res.status}`);
        throw new Error(msg);
      }
      sessionStorage.setItem('dc_admin_secret', sec);
      setData(json);
    } catch (err) {
      setError(err.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (secret) load(secret);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const lockAdmin = () => {
    sessionStorage.removeItem('dc_admin_secret');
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

const PAGES = { pricing: Pricing, account: Account, configure: ConfigurePage, guide: Guide, faq: Faq, admin: Admin };

export default function App() {
  const { isDark, toggle } = useTheme();
  const initialStored = useMemo(() => Boolean(storedIdFromLocation()), []);
  const hasExplicitHash = Boolean(window.location.hash.slice(1) in PAGES);
  const [page, setPage] = useState(() => (hasExplicitHash ? window.location.hash.slice(1) : initialStored ? 'configure' : null));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [toastOn, setToastOn] = useState(false);
  const timer = useRef();
  const menuBtnRef = useRef(null);
  const drawerRef = useRef(null);

  useEffect(() => {
    if (hasExplicitHash || initialStored) return;
    Promise.all([
      api('GET', '/info').catch(() => ({})),
      api('GET', '/auth/me').catch(() => ({})),
    ]).then(([inf, me]) => {
      setPage(!inf?.subscriptionRequired || me?.subscription?.active ? 'configure' : 'pricing');
    });
  }, [hasExplicitHash, initialStored]);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.slice(1);
      if (h === 'main-content') return;
      setPage(h in PAGES ? h : 'configure');
      setDrawerOpen(false);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!drawerOpen) return undefined;
    requestAnimationFrame(() => drawerRef.current?.querySelector('a')?.focus());
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
        requestAnimationFrame(() => menuBtnRef.current?.focus());
      }
    };
    const onDown = (e) => {
      if (drawerRef.current?.contains(e.target) || menuBtnRef.current?.contains(e.target)) return;
      setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [drawerOpen]);

  useEffect(() => {
    if (!page) return;
    document.title = {
      pricing: 'Plans & Pricing - DebridCore',
      account: 'Account - DebridCore',
      configure: 'Configure - DebridCore',
      guide: 'Install guide - DebridCore',
      faq: 'FAQ - DebridCore',
      admin: 'Admin - DebridCore',
    }[page];
  }, [page]);

  const toast = (msg) => {
    setToastMsg(msg);
    setToastOn(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToastOn(false), 2200);
  };

  const Page = page ? PAGES[page] : null;
  const nav = [
    { id: 'pricing', label: 'Pricing', icon: Icon.card },
    { id: 'configure', label: 'Configure', icon: Icon.puzzle },
    { id: 'account', label: 'Account', icon: Icon.user },
    { id: 'guide', label: 'Install guide', icon: Icon.book },
    { id: 'faq', label: 'FAQ', icon: Icon.help },
  ];

  const onNavClick = (id) => (e) => {
    setDrawerOpen(false);
    if (id === 'configure' && storedIdFromLocation()) {
      e.preventDefault();
      window.location.assign('/configure');
    }
  };

  return (
    <div className="shell">
      <a href="#main-content" className="skip-link" onClick={(e) => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>
      <aside className="sidebar">
        <div className="sidebar-inner">
          <a href="#pricing" className="brand">
            <img src="/logo.svg" alt="DebridCore logo" />
            <span>DebridCore</span>
          </a>
          <nav className="nav" aria-label="Primary">
            {nav.map((n) => (
              <a key={n.id} id={`nav-${n.id}`} href={`#${n.id}`} className={page === n.id ? 'active' : ''} aria-current={page === n.id ? 'page' : undefined} onClick={onNavClick(n.id)}>
                {n.icon}
                {n.label}
              </a>
            ))}
            <div className="nav-sep" />
            <a href="https://github.com/Malik1433/simpletv" target="_blank" rel="noreferrer">{Icon.github}GitHub</a>
          </nav>
          <div className="sidebar-foot">
            <span>Encrypted · <a id="nav-admin" href="#admin" className={page === 'admin' ? 'active' : ''} aria-current={page === 'admin' ? 'page' : undefined} style={{ textDecoration: 'underline' }}>Admin</a></span>
            <button id="theme-toggle" type="button" className="btn btn-ghost" aria-pressed={isDark} aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggle}>
              {isDark ? Icon.sun : Icon.moon}
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <a href="#pricing" className="mobile-brand">
            <img src="/logo.svg" alt="" width="28" height="28" />
            <span>DebridCore</span>
          </a>
          <div className="spacer" />
          <button
            ref={menuBtnRef}
            id="mobile-menu-btn"
            type="button"
            className="btn btn-ghost"
            aria-label={drawerOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((o) => !o)}
          >
            {drawerOpen ? Icon.close : Icon.menu}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            aria-pressed={isDark}
            aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={toggle}
          >
            {isDark ? Icon.sun : Icon.moon}
          </button>
        </header>

        {drawerOpen && (
          <>
            <div className="drawer-backdrop" aria-hidden="true" onClick={() => setDrawerOpen(false)} />
            <nav ref={drawerRef} className="mobile-drawer" aria-label="Mobile navigation">
            {nav.map((n) => (
              <a key={n.id} href={`#${n.id}`} className={page === n.id ? 'active' : ''} aria-current={page === n.id ? 'page' : undefined} onClick={onNavClick(n.id)}>
                {n.icon}
                {n.label}
              </a>
            ))}
            <div className="nav-sep" />
            <a href="#admin" className={page === 'admin' ? 'active' : ''} aria-current={page === 'admin' ? 'page' : undefined} onClick={() => setDrawerOpen(false)}>{Icon.shield}Admin</a>
            <a href="https://github.com/Malik1433/simpletv" target="_blank" rel="noreferrer" onClick={() => setDrawerOpen(false)}>
              {Icon.github}
              GitHub
            </a>
            </nav>
          </>
        )}

        <main id="main-content" tabIndex={-1} className="content" inert={drawerOpen ? '' : undefined}>
          {Page ? <Page toast={toast} /> : (
            <div className="card card-narrow"><p className="hint" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: 0 }}><span className="spinner" aria-hidden="true" /> Loading DebridCore…</p></div>
          )}
        </main>
      </div>

      <div className={`toast ${toastOn ? 'show' : ''}`} role="status" aria-live="polite">{toastMsg}</div>
    </div>
  );
}
