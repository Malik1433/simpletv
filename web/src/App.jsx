import { useEffect, useMemo, useRef, useState } from 'react';
import { storedIdFromLocation, api } from './options.js';
import { useTheme } from './lib/useTheme.js';
import { Icon } from './lib/icons.jsx';
import { ConfigurePage } from './pages/Configure.jsx';
import { Guide } from './pages/Guide.jsx';
import { Faq } from './pages/Faq.jsx';
import { Pricing } from './pages/Pricing.jsx';
import { Account } from './pages/Account.jsx';
import { Admin } from './pages/Admin.jsx';

const PAGES = { pricing: Pricing, account: Account, configure: ConfigurePage, guide: Guide, faq: Faq, admin: Admin };

export default function App() {
  const { isDark, toggle } = useTheme();
  const initialStored = useMemo(() => Boolean(storedIdFromLocation()), []);
  const hasExplicitHash = Boolean(window.location.hash.slice(1) in PAGES);
  const [page, setPage] = useState(() => (hasExplicitHash ? window.location.hash.slice(1) : initialStored ? 'configure' : null));
  const [unlockedKey, setUnlockedKey] = useState('');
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
          {Page ? <Page toast={toast} unlockedKey={unlockedKey} onUnlockKey={setUnlockedKey} /> : (
            <div className="card card-narrow"><p className="hint" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: 0 }}><span className="spinner" aria-hidden="true" /> Loading DebridCore…</p></div>
          )}
        </main>
      </div>

      <div className={`toast ${toastOn ? 'show' : ''}`} role="status" aria-live="polite">{toastMsg}</div>
    </div>
  );
}
