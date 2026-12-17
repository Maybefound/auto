/* 运行在斗鱼页面 MAIN world：同源请求桥 + 关注接口响应嗅探 */
(function () {
  var CH = '__DY_YGB_BRIDGE__';
  if (window[CH]) return;
  window[CH] = true;

  function emitFollow(text) {
    try { window.postMessage({ __dyCh: CH, kind: 'followData', text: text }, '*'); } catch (e) {}
  }

  // 嗅探页面自身发起的 /wgapi/livenc/liveweb/follow/list 请求
  var origFetch = window.fetch;
  window.fetch = function () {
    var p = origFetch.apply(this, arguments);
    try {
      var a = arguments[0];
      var u = typeof a === 'string' ? a : (a && a.url);
      if (u && /follow\/list/.test(u)) {
        p.then(function (r) { return r.clone().text().then(emitFollow); }).catch(function () {});
      }
    } catch (e) {}
    return p;
  };

  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__dyUrl = u;
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    var self = this;
    if (self.__dyUrl && /follow\/list/.test(String(self.__dyUrl))) {
      self.addEventListener('load', function () {
        try { emitFollow(self.responseText); } catch (e) {}
      });
    }
    return origSend.apply(this, arguments);
  };

  // 请求桥：由 content script 转发 background 的接口调用，保持页面同源 referer 与 cookie
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.__dyCh !== CH || d.kind !== 'request') return;
    if (d.payload && d.payload.kind === 'ping') {
      window.postMessage({ __dyCh: CH, kind: 'response', id: d.id, data: { ok: true, status: 0, text: 'pong' } }, '*');
      return;
    }
    var out;
    (function () {
      var p = d.payload || {};
      var opts = { method: p.method || 'GET', credentials: 'include' };
      // 斗鱼背包/送礼接口校验 Referer 为对应直播间页
      if (p.referrer) { opts.referrer = p.referrer; opts.referrerPolicy = 'no-referrer-when-downgrade'; }
      if (p.body) {
        opts.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
        opts.body = new URLSearchParams(p.body).toString();
      }
      return origFetch(p.path, opts).then(function (r) {
        return r.text().then(function (t) { return { ok: true, status: r.status, text: t }; });
      });
    })().then(function (res) { out = res; }, function (err) { out = { ok: false, error: String(err) }; })
      .then(function () {
        window.postMessage({ __dyCh: CH, kind: 'response', id: d.id, data: out }, '*');
      });
  });
})();
