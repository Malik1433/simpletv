(function () {
  var m = localStorage.getItem('mode-watcher-mode') || 'system';
  var dark = m === 'dark' || (m === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  if (dark) document.documentElement.classList.add('dark');
})();
