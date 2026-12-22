// X-Engaga-Astrove — bridge (ISOLATED world)
// 扩展 API/密钥保留在扩展隔离世界；页面侧 MAIN world 只拿到不含密钥的配置。
(() => {
  const ext = typeof browser !== 'undefined' ? browser : chrome;
  function postToMain(data) {
    try { window.postMessage({ ...data, __xee: true }, '*'); } catch (_) {}
  }

  function safeSettings(settings) {
    const { aiApiKey = '', ...safe } = settings || {};
    return { ...safe, aiApiKeyConfigured: Boolean(aiApiKey) };
  }

  async function loadSettings() {
    try {
      const res = await ext.runtime.sendMessage({ type: 'XEE_GET_SETTINGS' });
      if (res?.ok) postToMain({ type: 'XEE_SETTINGS', settings: safeSettings(res.settings) });
    } catch (e) {
      console.warn('[XEE bridge] load settings failed', e);
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || !String(d.type || '').startsWith('XEE_')) return;

    if (d.type === 'XEE_REQUEST_SETTINGS') {
      loadSettings();
    } else if (d.type === 'XEE_PAGE_AUTOMATION_REQUEST') {
      ext.runtime.sendMessage({ type: 'XEE_GET_PAGE_AUTOMATION' })
        .then((res) => {
          if (res?.ok) postToMain({ type: 'XEE_PAGE_AUTOMATION_SYNC', status: res.status || {} });
        })
        .catch((e) => console.warn('[XEE bridge] load page automation failed', e));
    } else if (d.type === 'XEE_PAGE_AUTOMATION_STOP') {
      // 页面侧主动停止某个本页自动化（例如全自动回复达到「每次运行数量上限」）。
      ext.runtime.sendMessage({ type: 'XEE_STOP_PAGE_AUTOMATION', feature: String(d.feature || '') })
        .then((res) => {
          if (res?.ok) postToMain({ type: 'XEE_PAGE_AUTOMATION_SYNC', status: res.status || {} });
        })
        .catch((e) => console.warn('[XEE bridge] stop page automation failed', e));
    } else if (d.type === 'XEE_AI_GENERATE') {
      const requestId = d.requestId || `r${Date.now()}`;
      ext.runtime.sendMessage({ type: 'XEE_AI_GENERATE', payload: d.payload || {} })
        .then((res) => postToMain({ type: 'XEE_AI_RESULT', requestId, ok: !!res?.ok, text: res?.text || '', error: res?.error || '' }))
        .catch((e) => postToMain({ type: 'XEE_AI_RESULT', requestId, ok: false, text: '', error: e.message || String(e) }));
    } else if (d.type === 'XEE_FX_PROFILE') {
      const requestId = d.requestId || `fx-${Date.now()}`;
      ext.runtime.sendMessage({ type: 'XEE_FX_PROFILE', handle: String(d.handle || '') })
        .then((res) => postToMain({ type: 'XEE_FX_PROFILE_RESULT', requestId, ok: !!res?.ok, profile: res?.profile || null, error: res?.error || '' }))
        .catch((e) => postToMain({ type: 'XEE_FX_PROFILE_RESULT', requestId, ok: false, profile: null, error: e.message || String(e) }));
    } else if (d.type === 'XEE_FX_FOLLOWERS' || d.type === 'XEE_FX_FOLLOWING') {
      const isFollowing = d.type === 'XEE_FX_FOLLOWING';
      const requestId = d.requestId || `${isFollowing ? 'fxg' : 'fxf'}-${Date.now()}`;
      const resultType = isFollowing ? 'XEE_FX_FOLLOWING_RESULT' : 'XEE_FX_FOLLOWERS_RESULT';
      ext.runtime.sendMessage({ type: d.type, handle: String(d.handle || ''), count: Number(d.count) || 100, cursor: String(d.cursor || '') })
        .then((res) => postToMain({ type: resultType, requestId, ok: !!res?.ok, users: Array.isArray(res?.users) ? res.users : [], cursor: res?.cursor || null, error: res?.error || '' }))
        .catch((e) => postToMain({ type: resultType, requestId, ok: false, users: [], cursor: null, error: e.message || String(e) }));
    } else if (d.type === 'XEE_GET_STATUS') {
      ext.runtime.sendMessage({ type: 'XEE_GET_STATUS' })
        .then((res) => postToMain({ type: 'XEE_STATUS_RESULT', requestId: d.requestId, ok: !!res?.ok, status: res?.status || null }))
        .catch(() => {});
    } else if (d.type === 'XEE_FOLLOW_RATE_LIMIT') {
      ext.runtime.sendMessage({ type: 'XEE_FOLLOW_RATE_LIMIT', reason: String(d.reason || '').slice(0, 120), waitMs: Number(d.waitMs) || 0 })
        .then((res) => postToMain({ type: 'XEE_FOLLOW_COOLDOWN_RESULT', followCooldownUntil: res?.followCooldownUntil || 0 }))
        .catch(() => {});
    } else if (d.type === 'XEE_AI_TRACE') {
      ext.runtime.sendMessage({ type: 'XEE_AI_TRACE', stage: d.stage, name: d.name, text: d.text, request: d.request }).catch(() => {});
    } else if (d.type === 'XEE_LOG') {
      ext.runtime.sendMessage({ type: 'XEE_LOG', line: d.line || '' }).catch(() => {});
    } else if (d.type === 'XEE_BUMP_DAILY') {
      ext.runtime.sendMessage({ type: 'XEE_BUMP_DAILY', kind: d.kind, tweetId: d.tweetId, targetId: d.targetId })
        .then((res) => postToMain({ type: 'XEE_DAILY_RESULT', requestId: d.requestId, ok: !!res?.ok, daily: res?.daily }))
        .catch(() => {});
    } else if (d.type === 'XEE_MARK_DONE') {
      ext.runtime.sendMessage({ type: 'XEE_MARK_DONE', tweetId: d.tweetId, kind: d.kind })
        .then((res) => postToMain({ type: 'XEE_DONE_RESULT', requestId: d.requestId, ok: !!res?.ok, done: !!res?.ok }))
        .catch(() => postToMain({ type: 'XEE_DONE_RESULT', requestId: d.requestId, ok: false, done: false }));
    } else if (d.type === 'XEE_IS_DONE') {
      ext.runtime.sendMessage({ type: 'XEE_IS_DONE', tweetId: d.tweetId, kind: d.kind })
        .then((res) => postToMain({ type: 'XEE_DONE_RESULT', requestId: d.requestId, ok: !!res?.ok, done: !!res?.done }))
        .catch(() => {});
    }
  });

  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' || (area === 'local' && changes.aiApiKey)) loadSettings();
  });

  async function handleShortcut(command) {
    if (command === 'toggle-auto-like' || command === 'toggle-auto-reply') {
      const current = await ext.runtime.sendMessage({ type: 'XEE_GET_SETTINGS' });
      if (!current?.ok) return;
      const key = command === 'toggle-auto-like' ? 'autoLike' : 'autoReplyDraft';
      const value = !Boolean(current.settings?.[key]);
      const saved = await ext.runtime.sendMessage({ type: 'XEE_SAVE_SETTINGS', patch: { [key]: value } });
      if (saved?.ok) postToMain({ type: 'XEE_COMMAND_NOTICE', command, value });
      return;
    }
    if (command === 'run-active-post') postToMain({ type: 'XEE_COMMAND', command });
  }

  ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.type === 'XEE_PAGE_AUTOMATION_GET' || msg?.type === 'XEE_PAGE_AUTOMATION_TOGGLE') {
      const type = msg.type === 'XEE_PAGE_AUTOMATION_TOGGLE' ? 'XEE_TOGGLE_PAGE_AUTOMATION' : 'XEE_GET_PAGE_AUTOMATION';
      ext.runtime.sendMessage({ type, feature: String(msg.feature || '') })
        .then((res) => {
          if (res?.ok && type === 'XEE_TOGGLE_PAGE_AUTOMATION') {
            postToMain({ type: 'XEE_PAGE_AUTOMATION_SYNC', status: res.status || {} });
          }
          sendResponse(res || { ok: false, error: '无法读取当前页面的自动化状态' });
        })
        .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
      return true;
    }
    if (msg?.type === 'XEE_COMMAND') {
      handleShortcut(msg.command).catch((e) => console.warn('[XEE bridge] shortcut failed', e));
      return false;
    }
    if (msg?.type === 'XEE_POPUP_TEST_GROK') {
      const requestId = msg.requestId || `test-${Date.now()}`;
      let finished = false;
      const cleanup = () => {
        window.removeEventListener('message', onResult);
        clearTimeout(timer);
      };
      const onResult = (event) => {
        if (event.source !== window || event.data?.type !== 'XEE_GROK_CHECK_RESULT' || event.data?.requestId !== requestId) return;
        if (finished) return;
        finished = true;
        cleanup();
        sendResponse(event.data.result || { ok: false, error: 'Grok 检查失败' });
      };
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        cleanup();
        sendResponse({ ok: false, error: '等待 X 页面检查超时，请确认已登录并刷新 X' });
      }, 18000);
      window.addEventListener('message', onResult);
      postToMain({ type: 'XEE_GROK_CHECK_REQUEST', requestId });
      return true;
    }
    return false;
  });

  loadSettings();
})();
