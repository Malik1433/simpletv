import { useEffect, useMemo, useRef, useState } from 'react';
import { PRESETS, FORMATTER_PRESETS, presetById } from '../presets.js';
import {
  PROVIDERS, RESOLUTIONS, QUALITIES, DEFAULT_EXCLUDED, LANGUAGES,
  ENCODES, VIDEO_TAGS, AUDIO_FORMATS, SORT_KEYS, SORT_LABELS, TEMPLATE_FIELDS, TMDB_CATALOG_OPTIONS,
  configFromLocation, storedIdFromLocation, api,
} from '../options.js';
import { Switch, Check, SecretInput } from '../components/ui.jsx';
import { Icon } from '../lib/icons.jsx';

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
      onUnlockWithKey?.(key.trim());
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

export function ConfigurePage({ toast, unlockedKey = '', onUnlockKey }) {
  const storedId = useMemo(() => storedIdFromLocation(), []);
  const [info, setInfo] = useState(null);
  const [me, setMe] = useState(null);
  const [unlocked, setUnlocked] = useState(null);
  const [ownerEdit, setOwnerEdit] = useState(null);
  const [ownerLoading, setOwnerLoading] = useState(() => !storedId && Boolean(sessionStorage.getItem('dc_edit_owned_id')));

  useEffect(() => {
    api('GET', '/info').then(setInfo).catch(() => setInfo({}));
    api('GET', '/auth/me').then(setMe).catch(() => setMe({}));
  }, []);

  useEffect(() => {
    if (storedId) return;
    const ownedId = sessionStorage.getItem('dc_edit_owned_id');
    if (!ownedId) return;
    sessionStorage.removeItem('dc_edit_owned_id');
    api('GET', `/account/configs/${ownedId}`)
      .then((res) => setOwnerEdit({ id: ownedId, config: res.config, manifestUrl: res.manifestUrl }))
      .catch((err) => toast?.(err.message || 'Could not load installed addon'))
      .finally(() => setOwnerLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedId]);

  if (storedId && !unlocked) return <Unlock id={storedId} onUnlock={setUnlocked} />;
  if (!storedId && (info === null || me === null || ownerLoading)) {
    return <div className="card card-narrow"><p className="hint" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: 0 }}><span className="spinner" aria-hidden="true" /> Loading configurator…</p></div>;
  }
  const hasActiveAccount = Boolean(me?.subscription?.active);
  if (!storedId && !ownerEdit && info?.subscriptionRequired && !hasActiveAccount && !unlockedKey && !info?.accessCodeRequired) {
    return <AccessGate me={me} onUnlockWithKey={onUnlockKey} />;
  }

  let draft = null;
  if (!storedId && !ownerEdit) {
    try { draft = JSON.parse(sessionStorage.getItem('dc_draft_cfg') || 'null'); } catch { draft = null; }
  }

  return (
    <Configure
      key={ownerEdit ? `own-${ownerEdit.id}` : unlocked ? 'edit' : unlockedKey || 'new'}
      toast={toast}
      info={info || {}}
      me={me || {}}
      initialKey={unlockedKey}
      storedId={unlocked ? storedId : null}
      ownerEditId={ownerEdit?.id || null}
      onCancelOwnerEdit={() => setOwnerEdit(null)}
      editPassword={unlocked?.editPassword || ''}
      initialManifestUrl={ownerEdit?.manifestUrl || unlocked?.manifestUrl || ''}
      initial={ownerEdit?.config || unlocked?.config || configFromLocation() || draft || {}}
    />
  );
}

function Configure({ toast, info, me, initialKey = '', storedId, ownerEditId = null, onCancelOwnerEdit, editPassword: unlockedPassword, initialManifestUrl = '', initial }) {
  const editing = Boolean(storedId || ownerEditId);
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
    enableDiscoveryCatalogs: Boolean(initial.enableDiscoveryCatalogs),
    tmdbCatalogs: Array.isArray(initial.tmdbCatalogs) ? initial.tmdbCatalogs : [],
    sortOrder: initial.sortOrder || [],
    nameTemplate: initial.nameTemplate || '',
    titleTemplate: initial.titleTemplate || '',
    addons: (initial.addons || []).join('\n'),
  }));
  const [userNewznab, setUserNewznab] = useState(() =>
    Array.isArray(initial.userNewznab)
      ? initial.userNewznab.map((r) => ({ name: r?.name || '', url: r?.url || '', apiKey: r?.apiKey || '' }))
      : [],
  );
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
  const templateSig = `${adv.nameTemplate}\0${adv.titleTemplate}`;
  const [previewState, setPreviewState] = useState({ sig: '', status: 'idle', streams: null });
  const hasTemplate = Boolean(adv.nameTemplate || adv.titleTemplate);
  const preview = hasTemplate && previewState.sig === templateSig ? previewState.streams : null;
  const previewStatus = !hasTemplate
    ? 'idle'
    : previewState.sig === templateSig
      ? previewState.status
      : 'loading';
  useEffect(() => {
    if (!adv.nameTemplate && !adv.titleTemplate) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      api('POST', '/preview', { nameTemplate: adv.nameTemplate, titleTemplate: adv.titleTemplate })
        .then((r) => {
          if (!cancelled) setPreviewState({ sig: templateSig, status: 'idle', streams: r.streams });
        })
        .catch(() => {
          if (!cancelled) setPreviewState({ sig: templateSig, status: 'error', streams: null });
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [adv.nameTemplate, adv.titleTemplate, templateSig]);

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
      enableDiscoveryCatalogs: Boolean(adv.enableDiscoveryCatalogs),
      tmdbCatalogs: Array.isArray(adv.tmdbCatalogs) ? adv.tmdbCatalogs : [],
      sortOrder: adv.sortOrder,
      nameTemplate: adv.nameTemplate,
      titleTemplate: adv.titleTemplate,
      addons: adv.addons.split('\n').map((x) => x.trim()).filter(Boolean),
      userNewznab: userNewznab.filter((r) => r.url.trim()).map((r) => ({ name: r.name.trim(), url: r.url.trim(), apiKey: r.apiKey.trim() })),
      extraProviders: isP2P ? [] : extras.filter((e) => e.provider && e.provider !== 'p2p' && e.providerKey.trim()).map((e) => ({ provider: e.provider, providerKey: e.providerKey.trim() })),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [provider, isP2P, providerKey, disableUncached, verifyTracks, includeAioInstant, maxSize, maxReturn, resOrder, resOn, excluded, langs, langPriority, langFirst, hideLineAudio, preset, adv, userNewznab, extras],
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
    delete safe.userNewznab;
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
          enableDiscoveryCatalogs: typeof parsed.enableDiscoveryCatalogs === 'boolean' ? parsed.enableDiscoveryCatalogs : prev.enableDiscoveryCatalogs,
          tmdbCatalogs: Array.isArray(parsed.tmdbCatalogs) ? parsed.tmdbCatalogs.filter((id) => TMDB_CATALOG_OPTIONS.some((o) => o.id === id)) : prev.tmdbCatalogs,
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
  const userNewznabErr = userNewznab.some((r) => r.url.trim() && !/^https:\/\/.+\..+/i.test(r.url.trim()))
    ? 'Each Newznab indexer URL must start with https://'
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
  const hasFieldErrors = Boolean(editPwErr || reqRegexErr || excRegexErr || addonsErr || userNewznabErr || noResolutions || allQualitiesExcluded || maxSizeErr || maxSizeEpErr || maxReturnErr || maxTotalErr || proxyUrlErr || minSeedersErr || minSizeErr || sizeRangeErr || backupErr);
  const hasAdvancedError = Boolean(noResolutions || allQualitiesExcluded || reqRegexErr || excRegexErr || addonsErr || userNewznabErr || maxSizeErr || maxSizeEpErr || maxReturnErr || maxTotalErr || proxyUrlErr || minSeedersErr || minSizeErr || sizeRangeErr || backupErr);
  const showAdvanced = advanced || hasAdvancedError;

  useEffect(() => {
    if (editing) return;
    try {
      const { providerKey: _pk, proxyPassword: _pp, extraProviders: _ep, userNewznab: _un, ...safeDraft } = config;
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
        || minSeedersErr || minSizeErr || sizeRangeErr || reqRegexErr || excRegexErr || backupErr || addonsErr || userNewznabErr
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
      const { manifestUrl } = ownerEditId
        ? await api('PUT', `/account/configs/${ownerEditId}`, { config })
        : await api('PUT', `/config/${storedId}`, { config, editPassword: unlockedPassword });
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
      if (ownerEditId) {
        await api('DELETE', `/account/configs/${ownerEditId}`);
        onCancelOwnerEdit?.();
        window.location.hash = 'account';
      } else {
        await api('DELETE', `/config/${storedId}`, { editPassword: unlockedPassword });
        window.location.href = '/configure';
      }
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
          {ownerEditId && onCancelOwnerEdit ? (
            <button type="button" className="btn btn-ghost" style={{ width: 'auto' }} onClick={onCancelOwnerEdit}>Cancel / New install</button>
          ) : editing && (
            <a href="/configure" className="btn btn-ghost" style={{ width: 'auto' }}>New install</a>
          )}
        </div>

        {ownerEditId && (
          <div className="notice" role="status" style={{ marginBottom: '1rem' }}>
            <strong>Live edit mode:</strong> Saving updates your installed Stremio / DebridXtream addon immediately — no reinstall needed.
          </div>
        )}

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
              <div className="notice" role="alert">
                <strong>Privacy &amp; IP warning (Germany / EU):</strong> Direct P2P exposes your real IP address in BitTorrent swarms and can cause copyright notices (<i>Abmahnung</i>) without a VPN. Use <b>TorBox</b> or another debrid service for private HTTPS streaming.
              </div>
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

          <details className="advanced" open={showAdvanced} onToggle={(e) => setAdvanced(e.currentTarget.open)}>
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
                      <span className="hint">Only torrent hashes are queried — your debrid API key is never sent to StremThru.</span>
                      <Check id="enableCatalog" checked={adv.enableCatalog} onChange={(on) => setA('enableCatalog')(on)}>
                        Show Debrid Library catalog in Stremio
                      </Check>
                      <span className="hint">Adds a DebridCore Library row in Stremio Discover for Real-Debrid, Premiumize, and TorBox accounts.</span>
                    </div>
                  )}
                  <div className="field-tight">
                    <Check id="enableDiscoveryCatalogs" checked={adv.enableDiscoveryCatalogs} onChange={(on) => setA('enableDiscoveryCatalogs')(on)}>
                      Enable DebridCore Discovery Catalogs (Trending &amp; New Movies/Series)
                    </Check>
                    <span className="hint">Adds 4 browsable Stremio Discover rows powered by DebridCore (Trending Movies, Trending Series, New Movies, New Series).</span>
                  </div>
                  <div className="field-tight">
                    <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.4rem' }}>
                      <span className="label">Regional &amp; Streaming Catalogs (TMDB)</span>
                      <span className={`badge ${info.tmdbConfigured ? 'badge-ok' : ''}`}>
                        {info.tmdbConfigured ? 'TMDB Active' : 'Add free TMDB key in Admin'}
                      </span>
                    </div>
                    <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.2rem' }}>
                      <button
                        type="button"
                        className="chip"
                        onClick={() => setA('tmdbCatalogs')(TMDB_CATALOG_OPTIONS.map((o) => o.id))}
                      >
                        Select all
                      </button>
                      {adv.tmdbCatalogs.length > 0 && (
                        <button type="button" className="chip" onClick={() => setA('tmdbCatalogs')([])}>
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="grid-2">
                      {TMDB_CATALOG_OPTIONS.map((opt) => (
                        <Check
                          key={opt.id}
                          id={`tmdb_${opt.id}`}
                          checked={adv.tmdbCatalogs.includes(opt.id)}
                          onChange={(on) => {
                            const cur = Array.isArray(adv.tmdbCatalogs) ? adv.tmdbCatalogs : [];
                            setA('tmdbCatalogs')(on ? [...new Set([...cur, opt.id])] : cur.filter((x) => x !== opt.id));
                          }}
                        >
                          {opt.label}
                        </Check>
                      ))}
                    </div>
                    <span className="hint">
                      {info.tmdbConfigured
                        ? 'Selected rows appear in Stremio & DebridXtream Discover with IMDb IDs ready for instant playback.'
                        : 'Free feature: paste your TMDB API key in Admin (#admin) to activate these rows.'}
                    </span>
                  </div>
                  <div className="field-tight">
                    <label className="label" htmlFor="proxyType">Stream proxy (multi-IP protection)</label>
                    <div className="chips" style={{ marginBottom: '0.25rem' }}>
                      <button type="button" className={`chip${adv.proxyType === 'mediaflow' ? ' chip-on' : ''}`} onClick={() => setA('proxyType')('mediaflow')}>MediaFlow Preset</button>
                      <button type="button" className={`chip${adv.proxyType === 'stremthru' ? ' chip-on' : ''}`} onClick={() => setA('proxyType')('stremthru')}>StremThru Preset</button>
                      {adv.proxyType && (
                        <button type="button" className="chip" onClick={() => { setA('proxyType')(''); setA('proxyUrl')(''); setA('proxyPassword')(''); }}>Clear</button>
                      )}
                    </div>
                    <select id="proxyType" className="select" value={adv.proxyType} onChange={(e) => setA('proxyType')(e.target.value)}>
                      <option value="">None</option>
                      <option value="mediaflow">MediaFlow Proxy</option>
                      <option value="stremthru">StremThru Proxy</option>
                    </select>
                    <span className="hint">
                      {adv.proxyType === 'mediaflow'
                        ? 'Expected URL: https://mediaflow.example.com (wraps streams via /proxy/stream?d=...).'
                        : adv.proxyType === 'stremthru'
                          ? 'Expected URL: https://stremthru.example.com (wraps streams via /v0/proxy?url=...).'
                          : 'Use MediaFlow or StremThru Proxy when sharing one debrid account across multiple IPs/devices.'}
                    </span>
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

              <details className="adv-group" open={Boolean(addonsErr || backupErr || userNewznabErr) || undefined}>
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

                  {(provider === 'torbox' || extras.some((e) => e.provider === 'torbox')) && (
                    <div className="field-tight">
                      <div className="row-between" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
                        <span className="label">Your Usenet Indexers (BYO Newznab — TorBox Pro)</span>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ width: 'auto', height: '1.85rem', fontSize: '0.78rem' }}
                          disabled={userNewznab.length >= 5}
                          onClick={() => setUserNewznab((rows) => (rows.length >= 5 ? rows : [...rows, { name: '', url: '', apiKey: '' }]))}
                        >
                          + Add Newznab
                        </button>
                      </div>
                      <span className="hint">Optional personal Newznab indexers (e.g. NZBFinder, altHUB, NZBGeek). Encrypted on server, never exported in JSON, and searched only for your account.</span>
                      {userNewznab.map((row, idx) => (
                        <div key={`byo-nzb-${idx}`} className="row row-stack-sm" style={{ gap: '0.5rem', alignItems: 'end', marginTop: '0.4rem' }}>
                          <div className="field-tight" style={{ flex: '0 0 8rem' }}>
                            <label className="label" htmlFor={`user_nzb_name_${idx}`}>Name</label>
                            <input
                              id={`user_nzb_name_${idx}`}
                              className="input"
                              placeholder="NZBFinder"
                              value={row.name}
                              onChange={(e) => setUserNewznab((rows) => rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)))}
                            />
                          </div>
                          <div className="field-tight" style={{ flex: 2 }}>
                            <label className="label" htmlFor={`user_nzb_url_${idx}`}>HTTPS API URL</label>
                            <input
                              id={`user_nzb_url_${idx}`}
                              className="input"
                              type="url"
                              placeholder="https://nzbfinder.ws/api"
                              value={row.url}
                              onChange={(e) => setUserNewznab((rows) => rows.map((r, i) => (i === idx ? { ...r, url: e.target.value } : r)))}
                            />
                          </div>
                          <div className="field-tight" style={{ flex: 1 }}>
                            <label className="label" htmlFor={`user_nzb_key_${idx}`}>API Key</label>
                            <SecretInput
                              id={`user_nzb_key_${idx}`}
                              placeholder="Indexer API key"
                              value={row.apiKey}
                              onChange={(e) => setUserNewznab((rows) => rows.map((r, i) => (i === idx ? { ...r, apiKey: e.target.value } : r)))}
                            />
                          </div>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            style={{ width: 'auto' }}
                            onClick={() => setUserNewznab((rows) => rows.filter((_, i) => i !== idx))}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                      {userNewznabErr && <p id="user_newznab_err" className="err" role="alert">{userNewznabErr}</p>}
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

