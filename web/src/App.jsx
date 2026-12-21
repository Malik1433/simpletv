import { useEffect, useMemo, useRef, useState } from 'react';
import { PRESETS, presetById } from './presets.js';
import {
  PROVIDERS, RESOLUTIONS, QUALITIES, DEFAULT_EXCLUDED, LANGUAGES,
  ENCODES, VIDEO_TAGS, SORT_KEYS, SORT_LABELS, TEMPLATE_FIELDS,
  configFromLocation, storedIdFromLocation, api,
} from './options.js';

const CACHE_CHECK_PROVIDERS = new Set(['torbox', 'premiumize']);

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
};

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
            const { config } = await api('POST', `/config/${id}/read`, { editPassword: password });
            onUnlock({ config, editPassword: password });
          } catch (err) {
            setError(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="field">
          <label className="label" htmlFor="unlock_pw">Edit password</label>
          <input id="unlock_pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <p className="err" role="alert">{error}</p>}
        <button id="unlock-btn" type="submit" className="btn" disabled={!password || busy}>{busy ? 'Opening…' : 'Open settings'}</button>
      </form>
      <p className="hint" style={{ marginTop: '1rem' }}>
        No password? <a href="/configure">Make a new install</a> instead.
      </p>
    </div>
  );
}

function ConfigurePage({ toast }) {
  const storedId = useMemo(() => storedIdFromLocation(), []);
  const [info, setInfo] = useState(null);
  const [unlocked, setUnlocked] = useState(null);
  useEffect(() => {
    api('GET', '/info').then(setInfo).catch(() => setInfo({}));
  }, []);
  if (storedId && !unlocked) return <Unlock id={storedId} onUnlock={setUnlocked} />;
  return (
    <Configure
      key={unlocked ? 'edit' : 'new'}
      toast={toast}
      info={info || {}}
      storedId={unlocked ? storedId : null}
      editPassword={unlocked?.editPassword || ''}
      initial={unlocked?.config || configFromLocation() || {}}
    />
  );
}

function Configure({ toast, info, storedId, editPassword: unlockedPassword, initial }) {
  const editing = Boolean(storedId);
  const [accessCode, setAccessCode] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [install, setInstall] = useState(null); // { sig, url }
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [langSearch, setLangSearch] = useState('');
  const [customized, setCustomized] = useState(() => Boolean(storedId && !initial.preset));
  const activeTemplate = useRef('titleTemplate');

  const [provider, setProvider] = useState(initial.provider || '');
  const [providerKey, setProviderKey] = useState(initial.providerKey || '');
  const [showKey, setShowKey] = useState(false);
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
    excludeEncodes: initial.excludeEncodes || [],
    excludeTags: initial.excludeTags || [],
    sortOrder: initial.sortOrder || [],
    nameTemplate: initial.nameTemplate || '',
    titleTemplate: initial.titleTemplate || '',
    addons: (initial.addons || []).join('\n'),
  }));
  const [extras, setExtras] = useState(() => [0, 1].map((i) => ({ provider: initial.extraProviders?.[i]?.provider || '', providerKey: initial.extraProviders?.[i]?.providerKey || '' })));
  const setExtra = (i, k) => (v) => setExtras((list) => list.map((e, j) => (j === i ? { ...e, [k]: v } : e)));
  const setA = (k) => (v) => {
    setCustomized(true);
    setAdv((s) => ({ ...s, [k]: v }));
  };

  // Auto-reset delete confirmation after 5s.
  useEffect(() => {
    if (!confirmDelete) return undefined;
    const t = setTimeout(() => setConfirmDelete(false), 5000);
    return () => clearTimeout(t);
  }, [confirmDelete]);

  // Live preview of the stream text templates.
  const [preview, setPreview] = useState(null);
  useEffect(() => {
    if (!adv.nameTemplate && !adv.titleTemplate) return undefined;
    const timer = setTimeout(() => {
      api('POST', '/preview', { nameTemplate: adv.nameTemplate, titleTemplate: adv.titleTemplate })
        .then((r) => setPreview(r.streams))
        .catch(() => setPreview(null));
    }, 400);
    return () => clearTimeout(timer);
  }, [adv.nameTemplate, adv.titleTemplate]);

  const toggleIn = (k, item) => (on) => {
    setCustomized(true);
    setAdv((s) => ({ ...s, [k]: on ? [...s[k], item] : s[k].filter((x) => x !== item) }));
  };
  const moveSort = (i, d) =>
    setAdv((s) => {
      const next = [...s.sortOrder];
      const j = i + d;
      if (j < 0 || j >= next.length) return s;
      [next[i], next[j]] = [next[j], next[i]];
      return { ...s, sortOrder: next };
    });

  const [preset, setPreset] = useState(initial.preset && presetById(initial.preset) ? initial.preset : '');
  const [advanced, setAdvanced] = useState(Boolean(storedId) && !initial.preset);

  const applyPreset = (id) => {
    const p = presetById(id);
    if (!p) return;
    const s = p.settings;
    setPreset(id);
    setCustomized(false);
    setAdv((prev) => ({ ...prev, sortOrder: s.sortOrder || [] }));
    setDisableUncached(s.disableUncached);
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

  const custom = (setter) => (v) => {
    setPreset('');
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
    setCustomized(true);
  };

  const insertToken = (field) => {
    const key = activeTemplate.current;
    setA(key)((adv[key] || '') + `{${field}}`);
  };

  const selectedLangs = [...langPriority.filter((l) => langs[l]), ...Object.keys(langs).filter((l) => langs[l] && !langPriority.includes(l))];
  const filteredLangs = useMemo(() => {
    const q = langSearch.trim().toLowerCase();
    return Object.keys(LANGUAGES).filter((l) => !q || l.includes(q));
  }, [langSearch]);

  const providerInfo = PROVIDERS.find((p) => p.value === provider);

  const config = useMemo(
    () => ({
      provider,
      providerKey: providerKey.trim(),
      disableUncached,
      verifyTracks,
      includeAioInstant: provider === 'torbox' && includeAioInstant,
      maxSize,
      maxReturnPerQuality: maxReturn,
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
      sortOrder: adv.sortOrder,
      nameTemplate: adv.nameTemplate,
      titleTemplate: adv.titleTemplate,
      addons: adv.addons.split('\n').map((x) => x.trim()).filter(Boolean),
      extraProviders: extras.filter((e) => e.provider && e.providerKey.trim()).map((e) => ({ provider: e.provider, providerKey: e.providerKey.trim() })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider, providerKey, disableUncached, verifyTracks, includeAioInstant, maxSize, maxReturn, resOrder, resOn, excluded, langs, langPriority, langFirst, hideLineAudio, preset, adv, extras],
  );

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

  const noResolutions = config.resolutions.length === 0;
  const hasFieldErrors = Boolean(editPwErr || reqRegexErr || excRegexErr || addonsErr || noResolutions);
  const ready = Boolean(provider && config.providerKey && !hasFieldErrors && (editing || !info.accessCodeRequired || accessCode.trim()));
  const sig = JSON.stringify([config, accessCode, editPassword]);
  const httpsUrl = install && install.sig === sig ? install.url : '';
  const installUrl = httpsUrl ? httpsUrl.replace(/^https?:\/\//, 'stremio://') : '';

  const createInstall = async () => {
    setBusy(true);
    setApiError('');
    try {
      const { manifestUrl } = await api('POST', '/config', { config, accessCode: accessCode.trim(), editPassword: editPassword || undefined });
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

  const submitForm = (e) => {
    e.preventDefault();
    if (!ready || busy) return;
    if (editing) saveChanges();
    else if (installUrl) window.location.href = installUrl;
    else createInstall();
  };

  return (
    <div className="workspace">
      <div className="card">
        <h1 className="card-title">{editing ? 'Edit your DebridCore install' : 'DebridCore Addon Configuration'}</h1>
        <p className="card-sub">
          {editing
            ? 'Change your settings and save. Your existing Stremio install updates automatically.'
            : 'Pick your debrid service, choose a quick preset, then install in Stremio.'}
        </p>

        <form id="config-form" className="form" onSubmit={submitForm}>
          <div className="field">
            <label className="label" htmlFor="provider">Provider</label>
            <select
              id="provider"
              name="provider"
              className={`select ${provider ? '' : 'placeholder'}`}
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              <option value="" disabled>Select a debrid provider</option>
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </div>

          <div className="field">
            <label className="label" htmlFor="prov_api">Provider API Key</label>
            <div className="input-wrap">
              <input
                id="prov_api"
                name="prov_api"
                className="input"
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                spellCheck="false"
                placeholder={providerInfo ? `Paste your ${providerInfo.label} API key` : 'Paste your debrid API key'}
                value={providerKey}
                onChange={(e) => setProviderKey(e.target.value)}
              />
              <button
                type="button"
                className="icon-btn peek"
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                onClick={() => setShowKey((s) => !s)}
                style={{ minHeight: '2rem', minWidth: '2rem' }}
              >
                {Icon.eye}
              </button>
            </div>
            {providerInfo && (
              <span className="hint">
                Get it from <a href={providerInfo.keyUrl} target="_blank" rel="noreferrer">{providerInfo.keyUrl.replace(/^https:\/\/(www\.)?/, '')}</a>
              </span>
            )}
            {editing && <span className="hint">Leave the key as it is to keep your saved key.</span>}
          </div>

          {!editing && info.accessCodeRequired && (
            <div className="field">
              <label className="label" htmlFor="access_code">Access code</label>
              <input id="access_code" className="input" autoComplete="off" value={accessCode} onChange={(e) => setAccessCode(e.target.value)} placeholder="Ask the person who runs this addon" />
            </div>
          )}

          {!editing && (
            <div className="field">
              <label className="label" htmlFor="edit_pw">Edit password (optional)</label>
              <input
                id="edit_pw"
                className="input"
                type="password"
                autoComplete="new-password"
                aria-invalid={Boolean(editPwErr)}
                aria-describedby={editPwErr ? 'edit_pw_err' : undefined}
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="At least 6 characters"
              />
              {editPwErr
                ? <p id="edit_pw_err" className="err" role="alert">{editPwErr}</p>
                : <span className="hint">Set one to edit settings later without reinstalling. Your API key is stored encrypted and never appears in the install link.</span>}
            </div>
          )}

          <div className="field-tight">
            <span className="label label-lg">Quick setup</span>
            <span className="hint">Pick one and you are done, or fine-tune below.</span>
            <div className="presets" role="radiogroup" aria-label="Presets">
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
            <span className="hint">
              {preset ? `Preset: ${presetById(preset)?.label}` : customized ? 'Custom settings' : 'Default settings'}
            </span>
          </div>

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
                        <Switch id="verifyTracks" checked={verifyTracks} onChange={setVerifyTracks} />
                        <label className="label" htmlFor="verifyTracks">Check audio and subtitle tags on playback</label>
                      </div>
                      <span className="hint">Reads up to 256 KiB from the TorBox CDN when a cached video is opened.</span>
                    </div>
                  )}
                  <div className="grid-2">
                    <div className="field">
                      <label className="label" htmlFor="maxSize">Maximum Size (GB)</label>
                      <input id="maxSize" name="maxSize" className="input" type="number" placeholder="e.g., 5" min="0" step="0.1" value={maxSize} onChange={(e) => custom(setMaxSize)(e.target.value)} />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor="maxReturnPerQuality">Max Return Per Quality</label>
                      <input id="maxReturnPerQuality" name="maxReturnPerQuality" className="input" type="number" placeholder="e.g., 3" min="1" value={maxReturn} onChange={(e) => custom(setMaxReturn)(e.target.value)} />
                    </div>
                  </div>
                  <div className="field-tight">
                    <span className="label">Exclude Quality</span>
                    <div className="grid-2 scroll-box">
                      {QUALITIES.map((q) => (
                        <Check key={q} id={`exclude_sort_${q}`} checked={excluded[q]} onChange={(v) => custom(setExcluded)((s) => ({ ...s, [q]: v }))}>
                          {q}
                        </Check>
                      ))}
                    </div>
                  </div>
                </div>
              </details>

              <details className="adv-group">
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
                          <span className="grip" aria-hidden="true">⋮⋮</span>
                          <Check id={`include_${r}`} checked={resOn[r]} onChange={(v) => custom(setResOn)((s) => ({ ...s, [r]: v }))}>
                            {r}
                          </Check>
                          <span className="rank">{resOn[r] ? `#${resOrder.filter((x) => resOn[x]).indexOf(r) + 1}` : ''}</span>
                          <button type="button" className="icon-btn" disabled={i === 0} aria-label={`Move ${r} up`} onClick={() => move(i, i - 1)}>↑</button>
                          <button type="button" className="icon-btn" disabled={i === resOrder.length - 1} aria-label={`Move ${r} down`} onClick={() => move(i, i + 1)}>↓</button>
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
                      <p className="hint" style={{ margin: 0 }}>Selected: {selectedLangs.map((l) => `${LANGUAGES[l]} ${l}`).join(', ')}</p>
                    )}
                    <div className="grid-2 scroll-box">
                      {filteredLangs.map((l) => (
                        <Check key={l} id={`lang_${l}`} className="capitalize" checked={langs[l]} onChange={(v) => custom(setLangs)((s) => ({ ...s, [l]: v }))}>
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

              <details className="adv-group">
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
                    <input id="requireRegex" className="input" aria-invalid={Boolean(reqRegexErr)} placeholder="e.g. \b(org|original)\b" value={adv.requireRegex} onChange={(e) => setA('requireRegex')(e.target.value)} />
                    {reqRegexErr && <p className="err" role="alert">{reqRegexErr}</p>}
                  </div>
                  <div className="field-tight">
                    <label className="label" htmlFor="excludeRegex">Must not match regex (optional)</label>
                    <input id="excludeRegex" className="input" aria-invalid={Boolean(excRegexErr)} placeholder="e.g. \b(hc|hardsub)\b" value={adv.excludeRegex} onChange={(e) => setA('excludeRegex')(e.target.value)} />
                    {excRegexErr && <p className="err" role="alert">{excRegexErr}</p>}
                  </div>
                  <div className="grid-2">
                    <div className="field-tight">
                      <label className="label" htmlFor="minSeeders">Min seeders (uncached)</label>
                      <input id="minSeeders" className="input" type="number" min="0" placeholder="e.g. 3" value={adv.minSeeders} onChange={(e) => setA('minSeeders')(e.target.value)} />
                    </div>
                    <div className="field-tight">
                      <label className="label" htmlFor="minSize">Min size (GB)</label>
                      <input id="minSize" className="input" type="number" min="0" step="0.1" placeholder="e.g. 0.5" value={adv.minSize} onChange={(e) => setA('minSize')(e.target.value)} />
                    </div>
                  </div>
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
                    <span className="label">Sorting order</span>
                    <ul className="res-list">
                      {[...adv.sortOrder, ...SORT_KEYS.filter((k) => !adv.sortOrder.includes(k))].map((k) => {
                        const i = adv.sortOrder.indexOf(k);
                        return (
                          <li key={k} className="res-item">
                            <Check id={`sort_${k}`} checked={i >= 0} onChange={toggleIn('sortOrder', k)}>{i >= 0 ? `#${i + 1} ` : ''}{SORT_LABELS[k]}</Check>
                            {i >= 0 && (
                              <>
                                <button type="button" className="icon-btn" disabled={i === 0} aria-label={`Move ${k} up`} onClick={() => moveSort(i, -1)}>↑</button>
                                <button type="button" className="icon-btn" disabled={i === adv.sortOrder.length - 1} aria-label={`Move ${k} down`} onClick={() => moveSort(i, 1)}>↓</button>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              </details>

              <details className="adv-group">
                <summary>Stream Text, Backup Debrid &amp; Addons</summary>
                <div className="adv-group-body">
                  <div className="field-tight">
                    <label className="label" htmlFor="nameTemplate">Name template (left column in Stremio)</label>
                    <input id="nameTemplate" className="input" placeholder="{provider}{cached} {res}" value={adv.nameTemplate} onFocus={() => { activeTemplate.current = 'nameTemplate'; }} onChange={(e) => setA('nameTemplate')(e.target.value)} />
                    <label className="label" htmlFor="titleTemplate">Description template</label>
                    <textarea id="titleTemplate" className="input textarea" rows={3} placeholder={'{title}\\n[💾 {size}] [👤 {seeders}] {langs}[ · Hindi {hindi}]'} value={adv.titleTemplate} onFocus={() => { activeTemplate.current = 'titleTemplate'; }} onChange={(e) => setA('titleTemplate')(e.target.value)} />
                    <span className="hint">Click a field to insert it into the focused template:</span>
                    <div className="chips">
                      {TEMPLATE_FIELDS.map((f) => (
                        <button key={f} type="button" className="chip" onClick={() => insertToken(f)}>{`{${f}}`}</button>
                      ))}
                    </div>
                    {preview && (adv.nameTemplate || adv.titleTemplate) && (
                      <div id="template-preview" className="preview" aria-live="polite">
                        <span className="label">Preview</span>
                        {preview.map((s, i) => (
                          <div key={i} className="preview-row">
                            <pre className="preview-name">{s.name}</pre>
                            <pre className="preview-title">{s.title}</pre>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="field-tight">
                    <span className="label">Backup debrid accounts</span>
                    <span className="hint">Optional fallback if a torrent is cached on a secondary account.</span>
                    {extras.map((e, i) => (
                      <div key={i} className="grid-2">
                        <select id={`extra_provider_${i}`} className="select" aria-label={`Backup account ${i + 1} provider`} value={e.provider} onChange={(ev) => setExtra(i, 'provider')(ev.target.value)}>
                          <option value="">None</option>
                          {PROVIDERS.filter((p) => p.value !== provider).map((p) => (
                            <option key={p.value} value={p.value}>{p.label}</option>
                          ))}
                        </select>
                        <input id={`extra_key_${i}`} className="input" type="password" autoComplete="off" spellCheck="false" aria-label={`Backup account ${i + 1} API key`} placeholder="API key" disabled={!e.provider} value={e.providerKey} onChange={(ev) => setExtra(i, 'providerKey')(ev.target.value)} />
                      </div>
                    ))}
                  </div>

                  <div className="field-tight">
                    <label className="label" htmlFor="addons">Extra Stremio addons (one HTTPS URL per line, max 5)</label>
                    <textarea id="addons" className="input textarea" rows={3} aria-invalid={Boolean(addonsErr)} placeholder="https://example-addon.com/…/manifest.json" value={adv.addons} onChange={(e) => setA('addons')(e.target.value)} />
                    {provider === 'torbox' && (
                      <>
                        <div className="row">
                          <Switch id="aioInstant" checked={includeAioInstant} onChange={setIncludeAioInstant} />
                          <label className="label" htmlFor="aioInstant">Include AIOStreams Instant TB links</label>
                        </div>
                        <p className="hint">Requires a saved configuration and your AIOStreams ElfHosted manifest above. Anyone with your install link can use these private playback links. AIOStreams reports availability.</p>
                      </>
                    )}
                    {addonsErr && <p className="err" role="alert">{addonsErr}</p>}
                  </div>
                </div>
              </details>
            </div>
          </details>

          {apiError && <p className="err" role="alert">{apiError}</p>}
        </form>
      </div>

      <aside className="card summary-panel" aria-label="Install summary">
        <span className="label label-lg">Summary &amp; Install</span>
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
            <span className="summary-v">{config.resolutions.slice(0, 4).join(', ')}{config.resolutions.length > 4 ? ` +${config.resolutions.length - 4}` : ''}</span>
          </li>
          <li className="summary-row">
            <span className="summary-k">Languages</span>
            <span className="summary-v">{selectedLangs.length ? `${selectedLangs.length} selected` : 'All'}</span>
          </li>
        </ul>

        {editing ? (
          <button id="save-btn" type="submit" form="config-form" className="btn" disabled={!ready || busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        ) : installUrl ? (
          <button id="install-btn" type="submit" form="config-form" className="btn">Install in Stremio</button>
        ) : (
          <button id="create-btn" type="submit" form="config-form" className="btn" disabled={!ready || busy}>{busy ? 'Creating…' : 'Create install link'}</button>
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

        {httpsUrl && (
          <div className="ready-box">
            <span className="label">Ready to install</span>
            <button id="copy-install-btn" type="button" className="btn btn-blue" onClick={() => copy(httpsUrl, 'Install URL copied to clipboard')}>
              Copy Install URL
            </button>
            <button id="copy-chillio-btn" type="button" className="btn btn-green" onClick={() => copy(httpsUrl.replace('/manifest.json', '/manifest'), 'Chillio URL copied to clipboard')}>
              Copy Chillio URL
            </button>
            <div className="url-box" title="Manifest URL">
              <code>{httpsUrl}</code>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

/* --------------------------------- pages ---------------------------------- */

function Guide() {
  const origin = window.location.origin;
  return (
    <div className="card prose">
      <h1>Install guide</h1>
      <ol>
        <li>Open <b>Configure</b>, choose your debrid provider and paste its API key.</li>
        <li>Pick a <b>Quick setup</b> preset or expand <b>Advanced settings</b>.</li>
        <li>Click <b>Create install link</b>, then click <b>Install in Stremio</b> or <b>Copy Install URL</b>.</li>
        <li>In Stremio go to <b>Addons → Add addon</b>, paste the URL and click <b>Install</b>.</li>
        <li>On Nuvio / Omni / Vidi paste the same URL. For Chillio use <b>Copy Chillio URL</b>.</li>
      </ol>
      <h2>Self-hosting</h2>
      <p>This addon is running at <code>{origin}</code>. Stremio requires HTTPS for remote addons, so deploy behind a TLS proxy (Nginx, Caddy, Render, Railway, or Fly.io).</p>
    </div>
  );
}

function Faq() {
  return (
    <div className="card prose">
      <h1>FAQ</h1>
      <h2>What does ⚡ / ⏳ mean?</h2>
      <p>⚡ = cached on your debrid (instant). ⏳ = not cached. No icon = the provider doesn't offer a cache-check API (Real-Debrid, AllDebrid, Debrid-Link), so playback is attempted and may need to download first.</p>
      <h2>Cached streams only</h2>
      <p>Hides streams the provider reports as not cached. Only TorBox and Premiumize can report this reliably.</p>
      <h2>Where do streams come from?</h2>
      <p>Public torrent indexes and Torrentio (YTS, EZTV, The Pirate Bay, Knaben, SolidTorrents, Torrents-CSV, Zilean).</p>
      <h2>Where are my settings and API key?</h2>
      <p>On this addon's server, encrypted. The install link includes encrypted settings and grants access to your addon. Keep it private, including screenshots. Set an edit password to change settings later; delete the install to remove them.</p>
      <h2>A stream says “not cached yet”</h2>
      <p>The torrent was added to your debrid account. Wait for it to finish there, then play again.</p>
    </div>
  );
}

const PAGES = { configure: ConfigurePage, guide: Guide, faq: Faq };

export default function App() {
  const { isDark, toggle } = useTheme();
  const [page, setPage] = useState(() => (window.location.hash.slice(1) in PAGES ? window.location.hash.slice(1) : 'configure'));
  const [toastMsg, setToastMsg] = useState('');
  const [toastOn, setToastOn] = useState(false);
  const timer = useRef();

  useEffect(() => {
    const onHash = () => setPage(window.location.hash.slice(1) in PAGES ? window.location.hash.slice(1) : 'configure');
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = { configure: 'Addon - DebridCore', guide: 'Install guide - DebridCore', faq: 'FAQ - DebridCore' }[page];
  }, [page]);

  const toast = (msg) => {
    setToastMsg(msg);
    setToastOn(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToastOn(false), 2200);
  };

  const Page = PAGES[page];
  const nav = [
    { id: 'configure', label: 'Configure', icon: Icon.puzzle },
    { id: 'guide', label: 'Install guide', icon: Icon.book },
    { id: 'faq', label: 'FAQ', icon: Icon.help },
  ];

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="sidebar-inner">
          <a href="#configure" className="brand">
            <img src="/logo.svg" alt="DebridCore logo" />
            <span>DebridCore</span>
          </a>
          <nav className="nav" aria-label="Primary">
            {nav.map((n) => (
              <a key={n.id} id={`nav-${n.id}`} href={`#${n.id}`} className={page === n.id ? 'active' : ''}>
                {n.icon}
                {n.label}
              </a>
            ))}
            <div className="nav-sep" />
            <a href="https://github.com/Malik1433/simpletv" target="_blank" rel="noreferrer">{Icon.github}GitHub</a>
          </nav>
          <div className="sidebar-foot">Self-hosted · your API key is stored encrypted</div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <a href="#configure" className="mobile-brand">
            <img src="/logo.svg" alt="" width="28" height="28" />
            <span>DebridCore</span>
          </a>
          <nav className="mobile-nav" aria-label="Mobile navigation">
            {nav.map((n) => (
              <a key={n.id} href={`#${n.id}`} className={page === n.id ? 'active' : ''}>{n.id === 'guide' ? 'Guide' : n.label}</a>
            ))}
          </nav>
          <div className="spacer" />
          <button
            id="theme-toggle"
            type="button"
            className="btn btn-ghost"
            aria-label="Toggle theme"
            onClick={toggle}
          >
            {isDark ? Icon.sun : Icon.moon}
          </button>
        </header>
        <main className="content">
          <Page toast={toast} />
        </main>
      </div>

      <div className={`toast ${toastOn ? 'show' : ''}`} role="status" aria-live="polite">{toastMsg}</div>
    </div>
  );
}
