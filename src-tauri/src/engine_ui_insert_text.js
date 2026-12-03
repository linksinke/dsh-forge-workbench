(() => {
  const text = __FORGE_INSERT_TEXT__;
  const queue = window.__dshForgeSpeechInputQueue || [];
  window.__dshForgeSpeechInputQueue = queue;
  queue.push({ text, expiresAt: Date.now() + 10000 });

  const insertNext = () => {
    const item = queue[0];
    if (!item) return true;
    if (Date.now() > item.expiresAt) {
      queue.shift();
      return queue.length === 0;
    }
    const input = document.querySelector('[data-composer-input][contenteditable="true"]');
    if (!input) return false;
    input.focus();
    const selection = window.getSelection();
    if (selection && (!selection.anchorNode || !input.contains(selection.anchorNode))) {
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    if (!document.execCommand('insertText', false, item.text)) {
      const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
      if (!range) return false;
      range.deleteContents();
      range.insertNode(document.createTextNode(item.text));
      range.collapse(false);
      input.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: item.text,
      }));
    }
    queue.shift();
    return queue.length === 0;
  };

  if (insertNext()) return;
  if (window.__dshForgeSpeechInputTimer) return;
  window.__dshForgeSpeechInputTimer = window.setInterval(() => {
    if (insertNext()) {
      window.clearInterval(window.__dshForgeSpeechInputTimer);
      window.__dshForgeSpeechInputTimer = 0;
    }
  }, 200);
})();
