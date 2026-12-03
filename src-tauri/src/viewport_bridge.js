// Only UI intent and viewport coordinates cross this bridge; no page content or credentials.
(() => {
  const official = /^http:\/\/127\.0\.0\.1:\d+$/.test(location.origin);
  const bili = location.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*bilibili\.com$|^b23\.tv$/.test(location.hostname);
  const ai = location.protocol === 'https:' && /^(?:[a-z0-9-]+\.)*(?:deepseek\.com|qianwen\.com|aliyun\.com|alibaba\.com|taobao\.com|alipay\.com|doubao\.com|douyin\.com|bytedance\.com|feishu\.cn|kimi\.com|moonshot\.cn|chatglm\.cn|zhipuai\.cn|bigmodel\.cn)$/.test(location.hostname);
  if (!official && !bili && !ai) return;
  const send = (action, x = 0, y = 0) => {
    location.href = location.origin + '/_forge/viewport?action=' + action + '&x=' + Math.max(0, x) + '&y=' + Math.max(0, y);
  };
  addEventListener('contextmenu', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    send('menu', event.clientX, event.clientY);
  }, true);
  addEventListener('keydown', event => {
    if (!event.altKey && (event.key === 'F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      send('refresh');
    }
  }, true);
})();
