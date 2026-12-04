// External composer adapter. Only an explicit hold/release gesture may send.
(() => {
  const initialize = () => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin) || window.__forgeSpeech) return;
  const selector = '[data-composer-input][contenteditable="true"]';
  const session = () => { try { return JSON.parse(localStorage.getItem('dsh.sessions.current') || 'null')?.sessionId || ''; } catch { return ''; } };
  const request = action => { location.href = location.origin + '/_forge/speech?action=' + action + '&runId=' + run; };
  const style = document.createElement('style');
  style.textContent = `
    .forge-speech-tools{display:flex;align-items:center;gap:8px;min-width:0;margin:4px 0;font:12px system-ui;color:inherit;user-select:none}
    .forge-speech-tools button{display:flex;align-items:center;justify-content:center;flex:none;width:30px;height:30px;padding:0;border:0;border-radius:50%;background:transparent;color:inherit;cursor:pointer;touch-action:none;user-select:none}
    .forge-speech-tools button[data-active="true"]{color:#df706e}
    html[data-forge-engine-hide-header] header:has(> [data-conversation-header-leading]){display:none!important}
    html[data-forge-engine-compact] [data-sidebar-opener],
    html[data-forge-engine-compact] [data-sidebar-right-expand],
    html[data-forge-engine-compact] [data-forge-hero-chrome]{display:none!important}
    html[data-forge-engine-compact] [data-forge-sidebar-column],
    html[data-forge-engine-compact] [data-forge-shell-frame] > [data-sidebar-mask],
    html[data-forge-engine-compact] [data-forge-shell-frame] > [data-side="sidebar"]{display:none!important}
    html[data-forge-engine-compact] [data-forge-center-column]{grid-column:1 / 3!important}
    html[data-forge-engine-compact] .forge-speech-tools[data-toolbar]{position:relative;flex:none;margin:0;gap:0}
    html[data-forge-engine-compact] .forge-speech-tools[data-toolbar] button{width:32px;height:32px;border:0;color:var(--dsw-alias-label-primary,inherit)}
    html[data-forge-engine-compact] .forge-speech-tools[data-toolbar] button:hover{background:var(--dsw-alias-interactive-bg-hover,#8882)}
    html[data-forge-engine-compact] .forge-speech-tools[data-toolbar] button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,#769de5);outline-offset:2px}
    html[data-forge-engine-compact] .forge-speech-tools[data-toolbar] button[data-active="true"]{color:#df706e;background:#df706e18}
  `;
  document.head.appendChild(style);
  const tools = document.createElement('div'); tools.className = 'forge-speech-tools';
  const button = document.createElement('button'); button.type = 'button';
  tools.append(button);
  let input = null, run = '', selected = '', sequence = 0, active = false;
  let released = false, recognized = false, pointer = null, key = '', ended = false, inserting = false;
  let compact = window.__forgeEngineLayoutCompact === true;
  const showButton = () => {
    button.dataset.active = String(active);
    button.innerHTML = active
      ? '<svg viewBox="0 0 24 24" width="22" height="24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>'
      : '<svg viewBox="0 0 24 28" width="22" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="2" width="8" height="15" rx="4"/><path d="M3 12v2a9 9 0 0 0 18 0v-2M12 23v3"/></svg>';
    button.setAttribute('aria-label', active ? '松开发送语音' : '按住说话，松开发送');
    button.setAttribute('aria-pressed', String(active));
    button.disabled = Boolean(run) && !active;
  };
  const markHero = () => {
    // Fixed Harness version: the hero is the first sibling of its workspace row.
    // Scope to a composer seat: never match a transcript heading or user message.
    for (const seat of document.querySelectorAll('[data-composer-seat]')) {
      const card = seat.querySelector('[data-composer-card]');
      let branch = card;
      while (branch && branch !== seat) {
        const siblings = branch.parentElement?.children;
        if (siblings?.length && siblings[0] !== branch && siblings[0].querySelector('svg') && siblings[0].querySelectorAll('span').length >= 2 && !siblings[0].querySelector('button,input,[contenteditable]')) {
          siblings[0].setAttribute('data-forge-hero-chrome', '');
          break;
        }
        branch = branch.parentElement;
      }
    }
  };
  const syncSidebar = () => {
    // Fixed Harness AppFrame: sidebar | center | marked rightbar. Let the
    // center span the first two tracks; keep right-hand previews and state.
    for (const rightbar of document.querySelectorAll('[data-rightbar-col]')) {
      const frame = rightbar.parentElement, center = rightbar.previousElementSibling;
      const sidebar = center?.previousElementSibling;
      if (!frame || !sidebar?.querySelector('[data-sidebar-toggle]')) continue;
      frame.setAttribute('data-forge-shell-frame', '');
      sidebar.setAttribute('data-forge-sidebar-column', '');
      center.setAttribute('data-forge-center-column', '');
      const drawerOpen = frame.hasAttribute('data-sidebar-drawer') && !frame.hasAttribute('data-sidebar-collapsed');
      for (const column of [center, rightbar]) {
        if (compact && drawerOpen && column.hasAttribute('inert')) {
          column.setAttribute('data-forge-sidebar-inert', ''); column.removeAttribute('inert');
        } else if ((!compact || !drawerOpen) && column.hasAttribute('data-forge-sidebar-inert')) {
          if (drawerOpen) column.setAttribute('inert', 'inert');
          column.removeAttribute('data-forge-sidebar-inert');
        }
      }
    }
  };
  window.__forgeSpeechReset = () => { run = ''; active = false; pointer = null; key = ''; ended = false; showButton(); };
  const cancel = () => { if (run) request('cancel'); window.__forgeSpeechReset(); };
  const start = () => {
    mount();
    if (run || !input || document.hidden) return false;
    run = crypto.randomUUID(); selected = session(); sequence = 0;
    active = true; released = false; recognized = false; ended = false;
    showButton(); request('start'); return true;
  };
  const release = () => {
    if (!active) return;
    active = false; released = true; pointer = null; key = '';
    showButton(); request('stop');
  };
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    if (start()) { pointer = event.pointerId; button.setPointerCapture(pointer); }
  });
  button.addEventListener('pointerup', event => { if (pointer === event.pointerId) { event.preventDefault(); release(); } });
  button.addEventListener('pointercancel', event => { if (pointer === event.pointerId) cancel(); });
  button.addEventListener('lostpointercapture', event => { if (pointer === event.pointerId) cancel(); });
  button.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); cancel(); return; }
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault(); if (!event.repeat && start()) key = event.key;
  });
  button.addEventListener('keyup', event => { if (key && key === event.key) { event.preventDefault(); release(); } });
  button.addEventListener('blur', () => { if (key && !inserting) cancel(); });
  button.addEventListener('click', event => event.preventDefault());
  button.addEventListener('contextmenu', event => event.preventDefault());
  const mount = () => {
    const next = document.querySelector(selector);
    if (run && (document.hidden || selected !== session() || next !== input)) cancel();
    input = next;
    let toolbar = null;
    if (compact && input) {
      const card = input.closest('[data-composer-card]');
      // The official toolbar is the card child containing a direct file picker;
      // its first group holds attachment and permission controls, before model/send.
      toolbar = card?.querySelector('input[type="file"]')?.parentElement;
      if (!toolbar?.parentElement || toolbar.parentElement.parentElement !== card) toolbar = null;
    }
    tools.toggleAttribute('data-toolbar', Boolean(toolbar));
    if (toolbar) { if (tools.parentElement !== toolbar) toolbar.append(tools); }
    else if (input?.parentElement && tools.parentElement !== input.parentElement) input.after(tools);
    if (!input) tools.remove();
    if (compact) markHero();
    syncSidebar();
  };
  window.__forgeEngineLayout = (enabled, hideHeader = false) => {
    compact = enabled === true;
    window.__forgeEngineLayoutCompact = compact;
    document.documentElement.toggleAttribute('data-forge-engine-compact', compact);
    window.__forgeEngineHideHeader = hideHeader === true;
    document.documentElement.toggleAttribute('data-forge-engine-hide-header', window.__forgeEngineHideHeader);
    mount();
  };
  const insert = text => {
    if (!text?.trim()) return false;
    const selection = window.getSelection();
    if (!selection) return false;
    inserting = true;
    input.focus();
    const range = document.createRange(); range.selectNodeContents(input); range.collapse(false);
    selection.removeAllRanges(); selection.addRange(range);
    if (!document.execCommand('insertText', false, text)) {
      range.insertNode(document.createTextNode(text)); range.collapse(false);
      selection.removeAllRanges(); selection.addRange(range);
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
    if (key) button.focus();
    inserting = false;
    return true;
  };
  const sendReleased = () => {
    const id = run, editor = input, contents = input.textContent;
    let attempts = 0;
    const send = () => {
      mount();
      if (run !== id || input !== editor || editor.textContent !== contents) {
        if (run === id) window.__forgeSpeechReset();
        return;
      }
      const primary = editor.closest('[data-composer-card]')?.querySelector('button[aria-busy]');
      // Fixed official InputBar send arrow. Never click its stop/retry variant.
      const arrow = primary?.querySelector('path')?.getAttribute('d')?.startsWith('M8.3125 0.980183');
      if (primary && !primary.disabled && primary.getAttribute('aria-busy') !== 'true' && arrow) {
        window.__forgeSpeechReset(); primary.click();
      } else if (++attempts < 4) requestAnimationFrame(send);
      else window.__forgeSpeechReset(); // Keep the draft; never queue a surprise send.
    };
    requestAnimationFrame(send);
  };
  window.__forgeSpeech = frame => {
    mount();
    if (!run || ended || frame.runId !== run || frame.sequence <= sequence) return;
    sequence = frame.sequence;
    if (selected !== session() || !input?.isConnected) { cancel(); return; }
    if (frame.kind === 'final') recognized = insert(frame.text) || recognized;
    else if (frame.kind === 'done') {
      ended = true; active = false;
      if (released && recognized) sendReleased(); else window.__forgeSpeechReset();
    } else if (frame.kind === 'error') {
      window.__forgeSpeechReset();
    }
    showButton();
  };
  setInterval(mount, 400);
  addEventListener('pagehide', cancel);
  addEventListener('blur', cancel);
  addEventListener('keydown', event => { if (run && event.key === 'Escape') { event.preventDefault(); cancel(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });
  showButton(); window.__forgeEngineLayout(compact, window.__forgeEngineHideHeader);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', initialize, { once: true }); else initialize();
})();
