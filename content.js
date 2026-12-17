/* ISOLATED world：注入 MAIN world 桥，转发 background 请求与页面关注数据 */
(function () {
  if (window.__DY_YGB_CS__) return;
  window.__DY_YGB_CS__ = true;

  var CH = '__DY_YGB_BRIDGE__';
  var pending = Object.create(null);
  var seq = 0;
  var injected = false;

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__dyCh !== CH) return;
    if (d.kind === 'response' && pending[d.id]) {
      var cb = pending[d.id];
      delete pending[d.id];
      cb(d.data || { ok: false, error: 'empty response' });
    } else if (d.kind === 'followData' && typeof d.text === 'string') {
      chrome.runtime.sendMessage({ type: 'PAGE_FOLLOW_DATA', text: d.text }).catch(function () {});
    }
  });

  function pageCall(payload, timeout) {
    return new Promise(function (resolve) {
      var id = 'r' + (++seq) + '_' + Date.now();
      pending[id] = resolve;
      window.postMessage({ __dyCh: CH, kind: 'request', id: id, payload: payload }, '*');
      setTimeout(function () {
        if (pending[id]) { delete pending[id]; resolve({ ok: false, error: '页面请求超时' }); }
      }, timeout || 20000);
    });
  }

  // 注入页面脚本（外部扩展 URL）：页面 CSP 禁止内联脚本，但允许 chrome-extension:// 来源
  function injectBridge() {
    if (injected || window.__DY_YGB_BRIDGE__) return;
    var host = document.head || document.documentElement;
    if (!host) return; // DOM 未就绪，由 boot/ensureBridge 重试
    var s = document.createElement('script');
    s.src = chrome.runtime.getURL('page.js');
    s.onload = function () { s.remove(); };
    s.onerror = function () { injected = false; s.remove(); };
    host.appendChild(s);
    injected = true;
  }
  function boot() {
    if (!document.head && !document.documentElement) { setTimeout(boot, 50); return; }
    injectBridge();
  }

  // 确认 MAIN world 桥已就绪；失败则重新注入并重试
  function ensureBridge(tries) {
    tries = tries || 0;
    return pageCall({ kind: 'ping' }, 1200).then(function (res) {
      if (res && res.ok && res.status === 0) return true;
      injected = false;
      injectBridge();
      if (tries >= 3) return false;
      return new Promise(function (r) { setTimeout(r, 350); }).then(function () { return ensureBridge(tries + 1); });
    });
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.type === 'DY_PING') {
      ensureBridge(0).then(function (bridge) { sendResponse({ ok: true, bridge: bridge }); });
      return true;
    }
    if (msg && msg.type === 'DY_REQUEST') {
      ensureBridge(0).then(function (bridge) {
        if (!bridge) { sendResponse({ ok: false, error: '页面请求桥未就绪（可能被页面 CSP 拦截）' }); return; }
        pageCall(msg.payload).then(sendResponse);
      });
      return true;
    }
  });

  boot();
})();
