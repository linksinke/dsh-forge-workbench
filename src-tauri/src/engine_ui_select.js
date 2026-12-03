(() => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin)) return;
  const id = __FORGE_TARGET_SELECTION__;
  if (!id) return;
  try {
    const key = 'dsh.sessions.current';
    const previous = JSON.parse(localStorage.getItem(key) || 'null');
    if (previous?.sessionId === id && !previous?.subagentAddress) return;
    localStorage.setItem(key, JSON.stringify({ sessionId: id }));
    location.reload();
  } catch (_) { /* Keep the current UI intact when storage cannot be written. */ }
})();
