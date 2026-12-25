import { useEffect, useState } from 'react';

export function useTheme() {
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

