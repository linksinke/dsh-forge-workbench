// Harness 0.2.3-alpha.3 selection Adapter. Not part of the official source tree.
(() => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin)) return;
  const initial = __FORGE_INITIAL_SELECTION__;
  const marker = 'forge.ui.boot.' + __FORGE_BOOT_MARKER__;
  const key = 'dsh.sessions.current';
  try {
    if (!sessionStorage.getItem(marker)) {
      if (initial) localStorage.setItem(key, JSON.stringify({ sessionId: initial }));
      sessionStorage.setItem(marker, '1');
    }
  } catch (_) { /* Official UI remains usable if browser storage is unavailable. */ }
  let last = '';
  const publish = () => {
    if (document.hidden) return;
    try {
      const selected = JSON.parse(localStorage.getItem(key) || 'null');
      const id = selected?.sessionId;
      if (typeof id !== 'string' || !id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id) || id === last) return;
      last = id;
      // The native navigation handler cancels this URL and emits only the id.
      location.href = location.origin + '/_forge/selection?id=' + encodeURIComponent(id);
    } catch (_) { /* No secrets, drafts or message content cross this bridge. */ }
  };
  setInterval(publish, 500);
  addEventListener('pageshow', publish);
  addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      location.href = location.origin + '/_forge/search';
    }
  });
})();
