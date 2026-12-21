// X-Engaga-Astrove — network hook (MAIN world)
// 拦截 X 前端的 fetch / XHR，捕获 GraphQL 响应中的推文指标与 Grok 签名。
// 逻辑参考 x-viral-monitor 的 x-net-hook.js（MIT），重命名为 __xeeNet。

(() => {
  if (window.__xeeNet) {
    window.__xeeNet._resetSubs();
    return;
  }

  const reqSubs = [];
  const resSubs = [];
  const patchSubs = [];
  let latestBearer = null;

  function notifyReq(url, init, headers, source) {
    if (!url) return;
    for (const sub of reqSubs) {
      if (!sub.matcher.test(url)) continue;
      try { sub.fn({ url, init, headers, source }); } catch (_) {}
    }
  }

  const RES_HISTORY = [];
  const RES_HISTORY_MAX = 50;
  const RES_HISTORY_TTL_MS = 10000;
  function pruneHistory(now) {
    while (RES_HISTORY[0] && (now - RES_HISTORY[0].ts) > RES_HISTORY_TTL_MS) RES_HISTORY.shift();
    while (RES_HISTORY.length > RES_HISTORY_MAX) RES_HISTORY.shift();
  }

  function notifyRes(url, response, source) {
    if (!url) return;
    const now = Date.now();
    const historyResponse = (source === 'fetch' && typeof response?.clone === 'function')
      ? (() => { try { return response.clone(); } catch (_) { return response; } })()
      : response;
    RES_HISTORY.push({ url, response: historyResponse, source, ts: now });
    pruneHistory(now);
    for (const sub of resSubs) {
      if (!sub.matcher.test(url)) continue;
      try { sub.fn({ url, response, source }); } catch (_) {}
    }
  }

  async function patchRes(url, response, source) {
    if (!url || source !== 'fetch' || !patchSubs.length) return response;
    let jsonRead = false;
    let json = null;
    let changed = false;
    for (const sub of patchSubs) {
      if (!sub.matcher.test(url)) continue;
      try {
        if (!jsonRead) {
          json = await response.clone().json();
          jsonRead = true;
        }
        const next = await sub.fn({ url, response, json, source });
        if (next !== undefined && next !== null) {
          json = next;
          changed = true;
        }
      } catch (_) {}
    }
    if (!changed) return response;
    try {
      const headers = new Headers(response.headers);
      headers.set('content-type', 'application/json; charset=utf-8');
      headers.delete('content-length');
      headers.delete('content-encoding');
      const patched = new Response(JSON.stringify(json), {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
      const originalUrl = response.url;
      if (originalUrl) {
        try {
          Object.defineProperty(patched, 'url', {
            configurable: true,
            enumerable: true,
            get: () => originalUrl,
          });
        } catch (_) {}
      }
      return patched;
    } catch (_) {
      return response;
    }
  }

  function patchXhrResponse(xhr, url) {
    if (!url || !patchSubs.length || xhr.__xeeNet?.patched) return;
    const responseType = xhr.responseType || '';
    if (responseType && responseType !== 'text') return;
    let json = null;
    let changed = false;
    try {
      json = JSON.parse(xhr.responseText);
    } catch (_) {
      return;
    }
    const syntheticResponse = {
      status: xhr.status,
      getHeader: (n) => xhr.getResponseHeader(n),
      text: () => xhr.responseText,
      json: () => JSON.parse(xhr.responseText),
    };
    for (const sub of patchSubs) {
      if (!sub.matcher.test(url)) continue;
      try {
        const next = sub.fn({ url, response: syntheticResponse, json, source: 'xhr' });
        if (next !== undefined && next !== null && typeof next.then !== 'function') {
          json = next;
          changed = true;
        }
      } catch (_) {}
    }
    if (!changed) return;
    const text = JSON.stringify(json);
    xhr.__xeeNet.patched = true;
    xhr.__xeeNet.patchedText = text;
    try {
      Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => text });
      Object.defineProperty(xhr, 'response', { configurable: true, get: () => text });
    } catch (_) {}
  }

  function trackBearer(headers) {
    const auth = headers?.authorization;
    if (auth) latestBearer = auth;
  }

  function extractUrl(input) {
    if (input instanceof Request) return input.url;
    if (input instanceof URL) return input.href;
    if (typeof input === 'string') return input;
    return null;
  }

  function normalize(headersLike) {
    const out = {};
    if (!headersLike) return out;
    try {
      if (headersLike instanceof Headers) {
        headersLike.forEach((v, k) => { out[k.toLowerCase()] = v; });
      } else if (typeof headersLike === 'object') {
        for (const k of Object.keys(headersLike)) {
          out[k.toLowerCase()] = headersLike[k];
        }
      }
    } catch (_) {}
    return out;
  }

  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const url = extractUrl(args[0]);
    const init = args[1] || {};
    const request = typeof Request === 'function' && args[0] instanceof Request ? args[0] : null;
    const requestInit = request && !init.method ? { ...init, method: request.method } : init;
    let raw = null;
    if (init.headers) raw = init.headers;
    else if (request) raw = request.headers;
    const headers = normalize(raw);
    trackBearer(headers);
    notifyReq(url, requestInit, headers, 'fetch');
    let response = await originalFetch.apply(this, args);
    response = await patchRes(url, response, 'fetch');
    notifyRes(url, response, 'fetch');
    return response;
  };

  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSetH = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const urlStr = url instanceof URL ? url.href : (typeof url === 'string' ? url : null);
    this.__xeeNet = { method, url: urlStr, headers: {} };
    if (urlStr) {
      this.addEventListener('readystatechange', function () {
        if (this.readyState === 4) patchXhrResponse(this, urlStr);
      });
      this.addEventListener('load', function () {
        const xhr = this;
        patchXhrResponse(xhr, urlStr);
        notifyReq(urlStr, { method: xhr.__xeeNet.method }, xhr.__xeeNet.headers, 'xhr');
        const responseText = () => xhr.__xeeNet?.patchedText
          || (xhr.responseType === 'json' ? JSON.stringify(xhr.response) : xhr.responseText);
        const responseJson = () => xhr.__xeeNet?.patchedText
          ? JSON.parse(xhr.__xeeNet.patchedText)
          : (xhr.responseType === 'json' ? xhr.response : JSON.parse(xhr.responseText));
        notifyRes(urlStr, {
          status: xhr.status,
          getHeader: (n) => xhr.getResponseHeader(n),
          text: responseText,
          json: responseJson,
        }, 'xhr');
      });
    }
    return xhrOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__xeeNet) {
      this.__xeeNet.headers[String(name).toLowerCase()] = value;
      if (/^authorization$/i.test(name) && value) latestBearer = value;
    }
    return xhrSetH.apply(this, arguments);
  };

  window.__xeeNet = {
    originalFetch,
    onRequest(matcher, fn) { reqSubs.push({ matcher, fn }); },
    onResponse(matcher, fn) {
      resSubs.push({ matcher, fn });
      pruneHistory(Date.now());
      for (const h of RES_HISTORY) {
        if (!matcher.test(h.url)) continue;
        try { fn({ url: h.url, response: h.response, source: h.source }); } catch (_) {}
      }
    },
    onResponsePatch(matcher, fn) { patchSubs.push({ matcher, fn }); },
    getBearer: () => latestBearer,
    _resetSubs() { reqSubs.length = 0; resSubs.length = 0; patchSubs.length = 0; },
  };
})();
